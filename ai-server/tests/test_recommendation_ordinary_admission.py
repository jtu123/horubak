"""Text matching schedules checks; only unchanged actual AV gates can accept them."""
import copy
import json

import pytest

import recommendation_scan as scan
import recommendation_refinement as refinement
from full_tracking_job import digest
from test_recommendation_scan import observation_payload
from test_recommendation_rate_limit import provider_failure
from test_recommendation_refinement import gated_setup, program, run
from tracking_worker import TrackingFailure


def ordinary_setup(monkeypatch):
    values = gated_setup(monkeypatch, duration=160)
    values[1]['configuration']['refinementPolicy'].update(
        version=scan.E4_POLICY_VERSION, ordinaryAdmissionVersion='bounded-child-av-v1',
        citationRepairVersion='same-av-once-v1', relationVersion='structured-bound-v1')
    return values


def empty_child_model(calls, *, direct='direct', context='match'):
    base = program(calls, [(82., 84.)], [(82.5, 86.)])
    def request(store, plan, pack, schema, instruction, extra, fps, guard):
        guard()
        response = base(store, plan, pack, schema, instruction, extra, fps, guard)
        if schema is scan.MatchResponse and any(row['eventId'].startswith('anchor-') for row in extra['observations']):
            return schema(matches=[])
        if schema is refinement.ActionGateResponse and direct != 'direct':
            return schema(status=direct, action=None, reason='실제 행동의 거부 또는 불명확')
        if schema is refinement.ContextResponse and context != 'match':
            return schema(status=context, title=None, reason='같은 행동의 문맥 불일치 또는 불명확', evidenceIds=[])
        return response
    return request


def test_empty_child_subset_schedules_original_child_only_for_actual_av_under_opt_in(monkeypatch):
    store, plan, locks, acquire, release = ordinary_setup(monkeypatch)
    original = copy.deepcopy(plan)
    calls = []
    result = run(store, plan, acquire, release, empty_child_model(calls), end=160)
    direct = [row for row in calls if row['schema'] is refinement.ActionGateResponse]
    assert len(direct) == 1
    assert direct[0]['extra']['anchorRange'] == {'start': 82.5, 'end': 86.}
    assert result['errorCode'] is None and len(result['candidates']) == 1
    assert plan == original and not locks['held']
    assert result['candidates'][0]['startSeconds'] <= 82.5 < 86. <= result['candidates'][0]['endSeconds']


@pytest.mark.parametrize('stage,status', [('direct', 'non_match'), ('direct', 'unknown'),
                                        ('context', 'non_match'), ('context', 'unknown')])
def test_admission_never_overrides_actual_direct_or_context_negatives(monkeypatch, stage, status):
    store, plan, _, acquire, release = ordinary_setup(monkeypatch)
    calls = []
    result = run(store, plan, acquire, release, empty_child_model(calls, **{stage: status}), end=160)
    assert not result['candidates']
    assert any(row['schema'] is refinement.ActionGateResponse for row in calls)
    assert (result['errorCode'] == 'MODEL_RESPONSE_INVALID') == (status == 'unknown')
    if stage == 'direct':
        assert not any(row['schema'] is refinement.ContextResponse for row in calls)


@pytest.mark.parametrize('legacy', ['refinement_only', 'missing_field'])
def test_legacy_or_missing_admission_field_keeps_subset_behavior(monkeypatch, legacy):
    store, plan, _, acquire, release = ordinary_setup(monkeypatch)
    if legacy == 'refinement_only':
        plan['configuration']['refinementPolicy']['version'] = scan.REFINEMENT_POLICY_VERSION
    else:
        plan['configuration']['refinementPolicy'].pop('ordinaryAdmissionVersion')
    calls = []
    result = run(store, plan, acquire, release, empty_child_model(calls), end=160)
    assert result['errorCode'] is None and not result['candidates']
    assert not any(row['schema'] is refinement.ActionGateResponse for row in calls)


def scheduling_fixture(monkeypatch, parents=((20., 24.), (60., 64.))):
    values = ordinary_setup(monkeypatch)
    plan = values[1]
    seeds, children = [], []
    for left, right in parents:
        seed = {'eventId': 'parent-' + str(left), **observation_payload({'evidence': [{'id': 'video-coarse'}]}, left, right)}
        seeds.append(seed)
        children.append(bound_child(plan, seed, left + .5, right + 1))
    return plan, seeds, children


def bound_child(plan, seed, left, right):
    observation = observation_payload({'evidence': [{'id': 'video-local'}]}, left, right)
    return {'eventId': refinement.anchor_id(plan['source'], 'a' * 64, observation),
            **{name: observation[name] for name in refinement.NEUTRAL_FIELDS}, 'observations': [observation],
            '_lineage': [{'parentId': seed['eventId'],
                          'parentRange': [seed['eventStartSeconds'], seed['eventEndSeconds']],
                          'range': list(scan.candidate_bounds(seed['eventStartSeconds'], seed['eventEndSeconds'], plan['source']['duration'])),
                          'depth': 1, 'outer': 0, 'observation': observation}]}


def admit(plan, seeds, children, matched=(), *, allow=True, source_sha='a' * 64):
    return scan._ordinary_admission(plan, source_sha, 0, seeds, children, list(matched), allow_fallback=allow)


def test_matched_prefix_is_preserved_and_one_original_child_per_unrepresented_parent_is_appended(monkeypatch):
    plan, seeds, children = scheduling_fixture(monkeypatch)
    duplicate_window = copy.deepcopy(seeds[0]); duplicate_window['eventId'] = 'same-window-second-parent'
    children[0]['_lineage'].append({**children[0]['_lineage'][0], 'parentId': duplicate_window['eventId']})
    seeds.insert(1, duplicate_window)
    snapshot = copy.deepcopy((plan, seeds, children))
    result = admit(plan, seeds, children, [children[1]])
    assert result == [children[1], children[0]]
    assert result[0] is children[1] and result[1] is children[0]
    assert (plan, seeds, children) == snapshot
    assert admit(plan, seeds, children, [children[1]], allow=False) == [children[1]]


@pytest.mark.parametrize('kind', ['repeat', 'nonoverlap'])
def test_a_valid_existing_match_represents_its_parent_even_if_it_is_not_a_fallback_candidate(monkeypatch, kind):
    plan, seeds, children = scheduling_fixture(monkeypatch, ((20., 24.),))
    matched = bound_child(plan, seeds[0], 26., 27.)
    if kind == 'repeat':
        matched = bound_child(plan, seeds[0], 21., 23.)
        matched['observations'][0]['presentation'] = 'repeat'
        matched['presentation'] = 'repeat'
        matched['eventId'] = refinement.anchor_id(plan['source'], 'a' * 64, matched)
    assert admit(plan, seeds, [*children, matched], [matched]) == [matched]


@pytest.mark.parametrize('limit', [1, 3, 8])
def test_matches_and_fallback_share_existing_unique_verification_cap(monkeypatch, limit):
    plan, seeds, children = scheduling_fixture(monkeypatch, tuple((10. + 16 * index, 12. + 16 * index) for index in range(9)))
    plan['configuration']['coverage']['maxVerificationEvents'] = limit
    selected = [children[7]]
    result = admit(plan, seeds, children, selected)
    assert result[0] is selected[0] and len(result) == limit
    assert len({row['eventId'] for row in result}) == limit
    assert children[8] not in result
    assert admit(plan, seeds, children, result) == result


def test_eight_existing_matches_from_one_parent_leave_no_slot_for_a_different_parent(monkeypatch):
    plan, seeds, children = scheduling_fixture(monkeypatch)
    matched = [bound_child(plan, seeds[0], 20. + index / 10, 22. + index / 10) for index in range(8)]
    assert len({row['eventId'] for row in matched}) == 8
    assert admit(plan, seeds, [*matched, children[1]], matched) == matched


def test_geometry_uses_overlap_then_distance_and_does_not_depend_on_child_list_order(monkeypatch):
    plan, seeds, _ = scheduling_fixture(monkeypatch, ((20., 24.),))
    short = bound_child(plan, seeds[0], 20., 21.)
    distant = bound_child(plan, seeds[0], 18., 24.)
    closest = bound_child(plan, seeds[0], 19., 25.)
    assert admit(plan, seeds, [short, distant, closest]) == [closest]
    assert admit(plan, seeds, [closest, distant, short]) == [closest]


@pytest.mark.parametrize('damage', ['parent', 'parent_range', 'window', 'depth', 'outer', 'observation',
                                  'source', 'sha', 'id', 'times', 'scope', 'repeat', 'uncertain', 'nonoverlap'])
def test_only_exact_source_bound_original_continuous_overlapping_child_can_be_admitted(monkeypatch, damage):
    plan, seeds, children = scheduling_fixture(monkeypatch, ((20., 24.),))
    child, lineage = children[0], children[0]['_lineage'][0]
    sha = 'a' * 64
    if damage == 'parent': lineage['parentId'] = 'another-parent'
    elif damage == 'parent_range': lineage['parentRange'][0] += .25
    elif damage == 'window': lineage['range'][1] -= .25
    elif damage == 'depth': lineage['depth'] = 0
    elif damage == 'outer': lineage['outer'] = 1
    elif damage == 'observation': lineage['observation'] = {**lineage['observation'], 'outcome': 'changed'}
    elif damage == 'source': plan['source']['generation'] = 'replacement'
    elif damage == 'sha': sha = 'b' * 64
    elif damage == 'id': child['eventId'] = 'invented-child'
    elif damage == 'times': child['eventStartSeconds'] += .25
    elif damage == 'scope': plan['input']['analysisRange'] = {'startSeconds': 0., 'endSeconds': 30.}
    elif damage in {'repeat', 'uncertain'}: child['presentation'] = damage
    else: children[0] = bound_child(plan, seeds[0], 26., 27.)
    assert admit(plan, seeds, children, source_sha=sha) == []


@pytest.mark.parametrize('phase', ['source', 'coarse', 'local', 'child'])
def test_any_discovery_or_matching_failure_blocks_fallback(monkeypatch, phase):
    store, plan, _, acquire, release = ordinary_setup(monkeypatch)
    calls = []
    base = empty_child_model(calls)
    fired = False
    def request(*args):
        nonlocal fired
        schema, extra = args[3], args[5]
        is_child = schema is scan.MatchResponse and any(row['eventId'].startswith('anchor-') for row in extra['observations'])
        fail = ((phase == 'source' and schema is scan.ScanResponse and extra['scanRange']['start'] == 0)
                or phase == 'local' and schema is refinement.LocalDiscoveryResponse
                or phase == 'coarse' and schema is scan.MatchResponse and not is_child
                or phase == 'child' and is_child)
        if fail and not fired:
            fired = True
            raise TrackingFailure('PROVIDER_RETRYABLE', 'synthetic upstream failure')
        return base(*args)
    result = run(store, plan, acquire, release, request, end=160)
    assert fired and result['errorCode'] == 'PROVIDER_RETRYABLE' and not result['candidates']
    assert not any(row['schema'] is refinement.ActionGateResponse for row in calls)


@pytest.mark.parametrize('failure', ['budget', 'quota'])
def test_fallback_actual_request_stops_on_the_existing_budget_or_typed_quota_guard(monkeypatch, failure):
    store, plan, _, acquire, release = ordinary_setup(monkeypatch)
    calls, attempts = [], []
    base = empty_child_model(calls)
    def request(*args):
        if args[3] is refinement.ActionGateResponse:
            attempts.append(True)
            raise (provider_failure() if failure == 'quota' else TrackingFailure('BUDGET_EXHAUSTED', 'synthetic budget'))
        return base(*args)
    result = run(store, plan, acquire, release, request, end=160)
    assert attempts == [True] and not result['candidates']
    assert result['stopReason'] == ('PROVIDER_RETRYABLE' if failure == 'quota' else 'BUDGET_EXHAUSTED')
    assert result.get('rateLimited', False) == (failure == 'quota')


@pytest.mark.parametrize('reason', ['cancelled', 'lease_lost', 'deadline'])
def test_guard_failure_after_child_matching_cannot_reach_fallback_actual_request(monkeypatch, reason):
    store, plan, _, acquire, release = ordinary_setup(monkeypatch)
    calls, stopped = [], False
    base = empty_child_model(calls)
    def guard():
        if stopped:
            raise RuntimeError(reason)
    def request(*args):
        nonlocal stopped
        response = base(*args)
        if args[3] is scan.MatchResponse and any(row['eventId'].startswith('anchor-') for row in args[5]['observations']):
            stopped = True
        return response
    with pytest.raises(RuntimeError, match=reason):
        scan.generate_chunk(store, plan, 'a' * 64, 0, 0, 160, guard, acquire, release, request)
    assert not any(row['schema'] is refinement.ActionGateResponse for row in calls)


def test_resume_reuses_verified_fallback_without_any_new_model_call_or_store_rewrite(monkeypatch):
    store, plan, _, acquire, release = ordinary_setup(monkeypatch)
    result = run(store, plan, acquire, release, empty_child_model([]), end=160)
    assert result['candidates']
    original = copy.deepcopy(store.objects)
    def forbidden(*args): raise AssertionError('Warm fallback resume invoked model')
    assert run(store, plan, acquire, release, forbidden, end=160) == result
    assert store.objects == original


def test_corrupt_local_proof_cannot_be_repaired_through_admission(monkeypatch):
    store, plan, _, acquire, release = ordinary_setup(monkeypatch)
    assert run(store, plan, acquire, release, empty_child_model([]), end=160)['candidates']
    key = next(key for key in store.objects if key.startswith('local-source-events/'))
    record, version = store.read_json(key)
    record = copy.deepcopy(record)
    record['value']['proof'][0]['sha256'] = '0' * 64
    record['sha256'] = digest(record['value'])
    store.write_json(key, record, expected=version)
    snapshot = copy.deepcopy(store.objects)
    def forbidden(*args): raise AssertionError('Corrupt cached proof invoked model')
    with pytest.raises(ValueError): run(store, plan, acquire, release, forbidden, end=160)
    assert store.objects == snapshot


def test_new_private_admission_caches_do_not_change_neutral_source_or_local_cache_identity(monkeypatch):
    store, plan, _, acquire, release = ordinary_setup(monkeypatch)
    policy = plan['configuration']['refinementPolicy']
    policy.pop('ordinaryAdmissionVersion')
    old_plan = copy.deepcopy(plan)
    old_plan['configuration']['refinementPolicy']['version'] = 'fresh-local-v9'
    neutral = scan.source_fingerprint(plan, 'a' * 64)
    assert scan.source_fingerprint(old_plan, 'a' * 64) == neutral
    assert not run(store, plan, acquire, release, empty_child_model([]), end=160)['candidates']
    neutral_before = {key: copy.deepcopy(value) for key, value in store.objects.items()
                      if key.startswith(('source-events/', 'local-source-events/'))}
    matched_before = {key for key in store.objects if '/matched-' in key}
    policy['ordinaryAdmissionVersion'] = 'bounded-child-av-v1'
    calls = []
    assert scan.source_fingerprint(plan, 'a' * 64) == neutral
    assert run(store, plan, acquire, release, empty_child_model(calls), end=160)['candidates']
    assert not any(row['schema'] in {scan.ScanResponse, refinement.LocalDiscoveryResponse} for row in calls)
    assert {key: value for key, value in store.objects.items() if key.startswith(('source-events/', 'local-source-events/'))} == neutral_before
    assert {key for key in store.objects if '/matched-' in key} > matched_before


@pytest.mark.parametrize('stage', ['source', 'local'])
def test_old_and_new_admission_policy_produce_byte_identical_neutral_sdk_inputs(monkeypatch, stage):
    import httpx
    from google import genai
    from test_recommendation_contract import config as budget_config
    store, plan, _, acquire, release = ordinary_setup(monkeypatch)
    plan['configuration'].update(budget_config(), model='offline-admission-model', maxCalls=4, ownerDailyCalls=4)
    requests = []
    def respond(request):
        requests.append(request.content)
        if request.url.path.endswith(':countTokens'):
            return httpx.Response(200, json={'totalTokens': 100})
        value = {'events': []} if stage == 'source' else {'status': 'observed', 'events': [], 'reason': '관측 완료'}
        return httpx.Response(200, json={'candidates': [{'content': {'role': 'model', 'parts': [{'text': json.dumps(value)}]},
                                                         'finishReason': 'STOP'}],
                                       'usageMetadata': {'promptTokenCount': 100, 'candidatesTokenCount': 10}})
    real_client = genai.Client
    monkeypatch.setattr(scan.genai, 'Client', lambda *, api_key, http_options: real_client(api_key=api_key, vertexai=False,
        http_options=http_options.model_copy(update={'httpx_client': httpx.Client(transport=httpx.MockTransport(respond))})))
    monkeypatch.setattr(scan, 'gemini_settings', lambda: ('offline-test-key', 'offline-admission-model'))
    ranges = [(70., 90.)] if stage == 'source' else [(70., 85.), (85., 100.)]
    pack = scan._collect(store, plan, ranges, lambda: None, acquire, release)
    schema = scan.ScanResponse if stage == 'source' else refinement.LocalDiscoveryResponse
    instruction = scan.SCAN_INSTRUCTION if stage == 'source' else refinement.LOCAL_INSTRUCTION
    policy = plan['configuration']['refinementPolicy']
    for version in ['fresh-local-v9', scan.E4_POLICY_VERSION]:
        policy['version'] = version
        if version == 'fresh-local-v9': policy.pop('ordinaryAdmissionVersion', None)
        else: policy['ordinaryAdmissionVersion'] = 'bounded-child-av-v1'
        scan.request(store, plan, pack, schema, instruction,
                     {'scanRange': {'start': ranges[0][0], 'end': ranges[-1][1]}}, 4, lambda: None)
    assert len(requests) == 4 and requests[:2] == requests[2:]
    assert all(b'ordinaryAdmissionVersion' not in body and b'fresh-local-v10' not in body for body in requests)
