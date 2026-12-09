"""Fresh neutral children retain lineage and must be proven by actual target AV."""
import copy
import hashlib
import json
from types import SimpleNamespace
import uuid

import pytest

import recommendation_scan as scan
import recommendation_refinement as refinement
from full_tracking_job import digest
from recommendation_config import REFINEMENT_POLICY_VERSION
from recommendation_evaluation_media import load_media
from test_full_tracking_job import MemoryStore, source
from test_recommendation_scan import event_payload, matched_response, observation_payload
from tracking_worker import TrackingFailure
from test_recommendation_compat import current as operator_configuration


def policy():
    return {'version': 'fresh-local-v1', 'maxSeeds': 8, 'maxProposalsPerSeed': 4,
            'maxDepth': 1, 'maxVerificationEvents': 8, 'targetPaddingSeconds': 1}


def setup(monkeypatch, duration=600, selected=None):
    store = MemoryStore()
    plan = {'id': str(uuid.uuid4()), 'inputHash': 'b' * 64, 'source': source(duration),
            'input': {'purpose': 'PURPOSE-MUST-NOT-PRIME-DISCOVERY', 'focus': 'FOCUS-MUST-NOT-PRIME-DISCOVERY',
                      'signals': ['visual'], 'targetCount': 2}, 'transcript': None, 'tracking': None,
            'configuration': {'capabilities': ['video'], 'coverage': {'version': 'continuous-facts-v2',
                              'maxVerificationEvents': 8}, 'refinementPolicy': policy(), 'maxCalls': 300}}
    if selected is not None:
        plan['input']['analysisRange'] = selected
    locks = {'held': False, 'collections': []}
    def acquire():
        assert not locks['held']
        locks['held'] = True
    def release():
        assert locks['held']
        locks['held'] = False
    def collect(store, original, ranges, config, guard):
        assert locks['held']
        locks['collections'].append(ranges)
        refs, parts = [], []
        for left, right in ranges:
            payload = json.dumps([left, right]).encode()
            identity = 'video-' + digest({'source': original, 'start': left, 'end': right,
                                         'sha256': hashlib.sha256(payload).hexdigest()})[:24]
            refs.append({'id': identity, 'kind': 'scene', 'start': left, 'end': right, 'description': '실제 시험 AV'})
            parts.append({'id': identity, 'mimeType': 'video/mp4', 'data': payload})
        return {'parts': parts, 'evidence': refs, 'observations': copy.deepcopy(refs)}
    monkeypatch.setattr(scan, 'collect_event_media', collect)
    return store, plan, locks, acquire, release


def program(calls, parents, children, decide=None):
    def request(store, plan, pack, schema, instruction, extra, fps, guard):
        calls.append({'schema': schema, 'pack': pack, 'extra': copy.deepcopy(extra), 'instruction': instruction})
        if schema is scan.ScanResponse:
            left, right = extra['scanRange'].values()
            rows = [observation_payload(pack, start, end) for start, end in parents if left <= start < end <= right]
            for row in rows:
                row['action'] = 'COARSE-SEED-WORDS'
            return schema(events=rows)
        if schema is scan.MatchResponse:
            return matched_response(scan, extra)
        if schema is refinement.LocalDiscoveryResponse:
            assert set(extra) == {'scanRange'}
            assert 'COARSE-SEED-WORDS' not in json.dumps(extra)
            left, right = extra['scanRange'].values()
            selected = children(left, right) if callable(children) else children
            rows = [observation_payload(pack, start, end) for start, end in selected if left <= start < end <= right]
            for row in rows:
                row['action'] = 'FRESH-OBSERVATION-WORDS'
            return schema(status='observed', events=rows, reason='실제 원본 관측')
        if schema is refinement.ActionGateResponse:
            assert set(extra) == {'anchorRange', 'sourceRange'}
            assert {ref['id'] for ref in pack['evidence']} == {part['id'] for part in pack['parts']}
            return schema(status='direct', action={'eventStartSeconds': extra['anchorRange']['start'],
                'eventEndSeconds': extra['anchorRange']['end'], 'observation': '실제로 관측한 직접 행동',
                'evidenceIds': [ref['id'] for ref in pack['evidence'] if ref['id'].startswith('video-')]}, reason='실제 행동 확인')
        if schema is refinement.ContextResponse:
            assert set(extra) == {'candidateRange', 'actionId', 'actionRange', 'evidenceRoles'}
            assert 'FRESH-OBSERVATION-WORDS' not in json.dumps(extra)
            if decide:
                return decide(pack, extra)
            return schema(status='match', title='문맥으로 확인한 같은 행동', reason='실제 문맥으로 조건 확인',
                          evidenceIds=[identity for identity in pack['evidenceRoles']['target'] if identity.startswith('video-')])
        assert schema is refinement.TargetVerificationResponse
        assert 'COARSE-SEED-WORDS' not in json.dumps(extra)
        assert 'FRESH-OBSERVATION-WORDS' not in json.dumps(extra)
        if decide:
            return decide(pack, extra)
        event = event_payload(pack, extra['anchorRange']['start'], extra['anchorRange']['end'])
        event['evidenceIds'] = [identity for identity in pack['evidenceRoles']['target'] if identity.startswith('video-')]
        return schema(status='match', event=event, reason='실제 타깃 관측')
    return request


def run(store, plan, acquire, release, request, index=0, start=0, end=300):
    return scan.generate_chunk(store, plan, 'a' * 64, index, start, end, lambda: None, acquire, release, request)


def test_new_nonoverlapping_child_has_parent_lineage_and_full_candidate_evaluation_media(monkeypatch):
    store, plan, locks, acquire, release = setup(monkeypatch)
    plan['configuration']['evaluation'] = {'enabled': True}
    calls = []
    result = run(store, plan, acquire, release, program(calls, [(180, 184), (181, 183)], [(174, 177)]))
    assert result['errorCode'] is None and len(result['candidates']) == 1
    assert sum(row['schema'] is refinement.LocalDiscoveryResponse for row in calls) == 1
    assert sum(row['schema'] is refinement.TargetVerificationResponse for row in calls) == 1
    target = next(row for row in calls if row['schema'] is refinement.TargetVerificationResponse)
    assert target['extra']['anchorRange'] == {'start': 174, 'end': 177}
    saved = [value[0]['value'] for key, value in store.objects.items() if '/target-verified-' in key][0]
    assert len(saved['lineage']) >= 2 and all(row['depth'] == 1 for row in saved['lineage'])
    assert all(row['parentRange'][0] >= 180 for row in saved['lineage'])
    assert saved['targetRange'] == [173, 178]
    context_video = {ref['id'] for ref in saved['evidence'] if ref['id'].startswith('video-')
                     and ref['id'] in saved['evidenceRoles']['context']}
    assert context_video <= {row['id'] for row in result['evaluationMedia']}
    assert context_video <= {row['id'] for row in result['candidates'][0]['evidence']}
    for descriptor in result['evaluationMedia']:
        assert load_media(store, plan, 'a' * 64, descriptor, lambda: None)
    assert not locks['held']


@pytest.mark.parametrize('parent,child,index,start,end', [
    ((298, 299), (302, 303), 0, 0, 300),
    ((302, 303), (297, 298), 1, 300, 600),
])
@pytest.mark.parametrize('gated', [False, True])
def test_fresh_children_cross_outer_boundaries_both_directions_without_disappearing(monkeypatch, parent, child, index, start, end, gated):
    store, plan, _, acquire, release = (gated_setup if gated else setup)(monkeypatch)
    result = run(store, plan, acquire, release, program([], [parent], [child]), index, start, end)
    assert result['errorCode'] is None and len(result['candidates']) == 1
    assert result['candidates'][0]['startSeconds'] <= child[0] < child[1] <= result['candidates'][0]['endSeconds']
    saved = [value[0]['value'] for key, value in store.objects.items() if '/target-verified-' in key][0]
    assert all(row['outer'] == index for row in saved['lineage'])


@pytest.mark.parametrize('selected,parent,child', [
    ({'startSeconds': 150, 'endSeconds': 200}, (183, 187), (178, 180)),
    ({'startSeconds': 299.99999999999994, 'endSeconds': 330.00000000000006}, (302, 303), (300, 300.01)),
    ({'startSeconds': 14.0010000000004, 'endSeconds': 44.0010000000004}, (20, 21), (14.0010000000004, 14.002)),
])
@pytest.mark.parametrize('gated', [False, True])
def test_fresh_flag_path_keeps_selected_fractional_boundaries(monkeypatch, selected, parent, child, gated):
    store, plan, locks, acquire, release = (gated_setup if gated else setup)(monkeypatch, selected=selected)
    left, right = selected.values()
    index = int(parent[0] // 300)
    start, end = max(left, index * 300), min(right, (index + 1) * 300)
    result = run(store, plan, acquire, release, program([], [parent], [child]), index, start, end)
    assert result['errorCode'] is None and result['candidates']
    assert all(left <= first < last <= right for ranges in locks['collections'] for first, last in ranges)


def test_canonical_child_identity_ignores_parent_and_evidence_ids_but_keeps_repeated_times():
    original = source(100)
    observation = observation_payload({'evidence': [{'id': 'video-first'}]}, 10, 12)
    different_evidence = {**observation, 'evidenceIds': ['video-another-parent']}
    first = refinement.anchor_id(original, 'a' * 64, observation)
    assert refinement.anchor_id(original, 'a' * 64, different_evidence) == first
    assert refinement.anchor_id(original, 'a' * 64, {**observation, 'uncertainty': '추가 문맥 불명확', 'outcomeObserved': False}) == first
    assert refinement.anchor_id(original, 'a' * 64, {**observation, 'eventStartSeconds': 20, 'eventEndSeconds': 22}) != first
    assert refinement.anchor_id(original, 'a' * 64, {**observation, 'subject': '다른 대상'}) != first
    assert refinement.anchor_id(original, 'a' * 64, {**observation, 'action': '다른 행동'}) != first


@pytest.mark.parametrize('phase', ['local', 'target'])
def test_unknown_is_partial_and_has_no_completed_stage_cache(monkeypatch, phase):
    store, plan, _, acquire, release = setup(monkeypatch)
    base = program([], [(180, 184)], [(174, 177)])
    def request(*args):
        schema = args[3]
        if phase == 'local' and schema is refinement.LocalDiscoveryResponse:
            return schema(status='unknown', events=[], reason='관측을 확정하지 못함')
        if phase == 'target' and schema is refinement.TargetVerificationResponse:
            return schema(status='unknown', event=None, reason='문맥과 타깃 연결 불확실')
        return base(*args)
    result = run(store, plan, acquire, release, request)
    assert result['errorCode'] == 'MODEL_RESPONSE_INVALID' and not result['candidates']
    assert not any('/target-verified-' in key for key in store.objects)
    if phase == 'local':
        assert not any(key.startswith('local-source-events/') for key in store.objects)


def test_target_failure_resume_reuses_neutral_discovery_and_requires_target_not_context_video(monkeypatch):
    store, plan, _, acquire, release = setup(monkeypatch)
    calls, attempts = [], 0
    def decide(pack, extra):
        nonlocal attempts
        attempts += 1
        event = event_payload(pack, extra['anchorRange']['start'], extra['anchorRange']['end'])
        role = 'context' if attempts == 1 else 'target'
        event['evidenceIds'] = [identity for identity in pack['evidenceRoles'][role] if identity.startswith('video-')]
        return refinement.TargetVerificationResponse(status='match', event=event, reason='실제 관측')
    request = program(calls, [(180, 184)], [(174, 177)], decide)
    first = run(store, plan, acquire, release, request)
    assert first['errorCode'] == 'MODEL_RESPONSE_INVALID' and not first['candidates']
    before = len(calls)
    second = run(store, plan, acquire, release, request)
    assert second['errorCode'] is None and second['candidates']
    assert [row['schema'] for row in calls[before:]] == [refinement.TargetVerificationResponse]


def test_each_outer_has_seed_and_final_limits_and_fresh_discovery_has_one_depth(monkeypatch):
    store, plan, _, acquire, release = setup(monkeypatch)
    calls = []
    children = lambda left, right: [(left + offset, left + offset + 1) for offset in (1, 4, 7, 10)]
    parents = [(10 + index * 25 + outer * 300, 12 + index * 25 + outer * 300) for outer in range(2) for index in range(11)]
    request = program(calls, parents, children)
    result = run(store, plan, acquire, release, request)
    assert result['errorCode'] is None and len(result['candidates']) == 5
    assert sum(row['schema'] is refinement.LocalDiscoveryResponse for row in calls) <= 8
    assert sum(row['schema'] is refinement.TargetVerificationResponse for row in calls) == 8
    before = len(calls)
    other = run(store, plan, acquire, release, request, 1, 300, 600)
    assert other['errorCode'] is None and len(other['candidates']) == 5
    assert sum(row['schema'] is refinement.LocalDiscoveryResponse for row in calls[before:]) <= 8
    assert sum(row['schema'] is refinement.TargetVerificationResponse for row in calls[before:]) == 8
    lineage = [value[0]['value']['lineage'] for key, value in store.objects.items() if '/lineage-' in key]
    assert lineage and all(row['depth'] == 1 for row in lineage)


@pytest.mark.parametrize('code', ['GENERATION_BUDGET_EXHAUSTED', 'BUDGET_EXHAUSTED', 'DAILY_BUDGET_EXHAUSTED', 'INPUT_TOKEN_LIMIT'])
def test_fresh_final_budget_stop_preserves_already_verified_candidates(monkeypatch, code):
    store, plan, _, acquire, release = setup(monkeypatch)
    calls, attempts = [], 0
    def decide(pack, extra):
        nonlocal attempts
        attempts += 1
        if attempts == 2:
            raise TrackingFailure(code, '유한 예산 종료')
        event = event_payload(pack, extra['anchorRange']['start'], extra['anchorRange']['end'])
        event['evidenceIds'] = [identity for identity in pack['evidenceRoles']['target'] if identity.startswith('video-')]
        return refinement.TargetVerificationResponse(status='match', event=event, reason='실제 타깃')
    result = run(store, plan, acquire, release, program(calls, [(180, 184)], [(174, 177), (184, 186)], decide))
    assert result['stopReason'] == code and result['errorCode'] == code
    assert attempts == 2 and len(result['candidates']) == 1


def test_target_context_combined_bytes_and_conflicting_roles_are_rejected(monkeypatch):
    store, plan, _, acquire, release = setup(monkeypatch)
    target = scan._collect(store, plan, [(10, 12)], lambda: None, acquire, release)
    context = scan._collect(store, plan, [(0, 15), (15, 30)], lambda: None, acquire, release)
    broken = copy.deepcopy(context)
    broken['parts'][0]['data'] = b'x' * refinement.MAX_PACK_BYTES
    with pytest.raises(TrackingFailure) as caught:
        refinement.combine_packs(plan['source'], target, broken, (10, 12), (0, 30))
    assert caught.value.code == 'RESULT_LIMIT'
    same = copy.deepcopy(target)
    same['parts'][0]['data'] += b'changed'
    with pytest.raises(ValueError):
        refinement.combine_packs(plan['source'], target, same, (10, 12), (10, 12))


@pytest.mark.parametrize('stage', ['neutral', 'target'])
@pytest.mark.parametrize('container_clock', [False, True])
def test_actual_sdk_neutral_discovery_and_target_have_separate_roles_without_generated_answers(monkeypatch, stage, container_clock):
    import httpx
    from google import genai
    from test_recommendation_contract import config as budget_config
    store, plan, _, acquire, release = setup(monkeypatch)
    plan['configuration'].update(budget_config(), model='offline-refinement-model')
    if container_clock:
        plan['configuration']['coverage']['mediaClockVersion'] = scan.SELECTED_MEDIA_VERSION
    requests = []
    def respond(request):
        body = json.loads(request.content)
        requests.append(body)
        if request.url.path.endswith(':countTokens'):
            return httpx.Response(200, json={'totalTokens': 100})
        response = ({'status': 'observed', 'events': [], 'reason': '실제 관측'} if stage == 'neutral'
                    else {'status': 'non_match', 'event': None, 'reason': '실제 타깃 불일치'})
        return httpx.Response(200, json={'candidates': [{'content': {'role': 'model', 'parts': [
            {'text': json.dumps(response)}]}, 'finishReason': 'STOP'}],
            'usageMetadata': {'promptTokenCount': 100, 'candidatesTokenCount': 10}})
    real = genai.Client
    monkeypatch.setattr(scan.genai, 'Client', lambda *, api_key, http_options: real(api_key=api_key, vertexai=False,
        http_options=http_options.model_copy(update={'httpx_client': httpx.Client(transport=httpx.MockTransport(respond))})))
    monkeypatch.setattr(scan, 'gemini_settings', lambda: ('offline-test-key', 'offline-refinement-model'))
    pack = scan._collect(store, plan, [(0, 15), (15, 30)], lambda: None, acquire, release)
    schema, instruction = refinement.LocalDiscoveryResponse, refinement.LOCAL_INSTRUCTION
    extra = {'scanRange': {'start': 0, 'end': 30}}
    if stage == 'target':
        target = scan._collect(store, plan, [(10, 12)], lambda: None, acquire, release)
        pack = refinement.combine_packs(plan['source'], target, pack, (10, 12), (0, 30))
        schema, instruction = refinement.TargetVerificationResponse, refinement.TARGET_INSTRUCTION
        extra = {'candidateRange': {'start': 0, 'end': 30}, 'anchorRange': {'start': 10, 'end': 12},
                 'targetRange': {'start': 10, 'end': 12}, 'evidenceRoles': pack['evidenceRoles']}
    response = scan.request(store, plan, pack, schema, instruction, extra, 4, lambda: None)
    assert response.status == ('observed' if stage == 'neutral' else 'non_match')
    counted, generated = requests
    payload = json.loads(generated['contents'][0]['parts'][0]['text'])
    assert set(payload) == {'sourceDuration', 'evidence', *extra, *(['purpose', 'focus'] if stage == 'target' else [])}
    encoded = json.dumps(requests, ensure_ascii=False)
    if stage == 'neutral':
        assert plan['input']['purpose'] not in encoded and plan['input']['focus'] not in encoded
    else:
        assert payload['purpose'] == plan['input']['purpose'] and payload['evidenceRoles'] == pack['evidenceRoles']
        assert {'eventRange', 'observations', 'proposedObservation', 'title', 'action', 'outcome'}.isdisjoint(payload)
    assert json.loads(counted['contents'][0]['parts'][1]['text']) == generated['generationConfig']['responseJsonSchema']


def test_operator_opt_in_is_a_deployment_boundary_and_does_not_change_neutral_fingerprint(operator_configuration, monkeypatch):
    from recommendation_config import configuration
    assert operator_configuration['refinementPolicy'] == {**policy(), 'version': REFINEMENT_POLICY_VERSION, 'actionGateVersion': 'direct-action-v1'}
    monkeypatch.delenv('RECOMMENDATION_REFINEMENT_ENABLED')
    original = configuration()
    assert 'refinementPolicy' not in original
    plan = {'source': source(600), 'input': {'signals': ['visual']}, 'transcript': None, 'tracking': None,
            'configuration': original}
    before = scan.source_fingerprint(plan, 'a' * 64)
    plan['configuration'] = operator_configuration
    assert scan.source_fingerprint(plan, 'a' * 64) == before


def test_actual_context_identity_evidence_can_supplement_target_without_replacing_its_video(monkeypatch):
    store, plan, _, acquire, release = setup(monkeypatch)
    collect = scan.collect_event_media
    def with_speech(store, original, ranges, config, guard):
        pack = collect(store, original, ranges, config, guard)
        if ranges[0][0] <= 161 < 162 <= ranges[-1][1]:
            pack['evidence'].append({'id': 'speech-name', 'kind': 'speech', 'start': 161, 'end': 162,
                                     'description': '문맥에만 있는 실제 대상 이름'})
        return pack
    monkeypatch.setattr(scan, 'collect_event_media', with_speech)
    def decide(pack, extra):
        assert 'speech-name' in pack['evidenceRoles']['context'] and 'speech-name' not in pack['evidenceRoles']['target']
        event = event_payload(pack, 174, 177)
        event['evidenceIds'] = ['speech-name', *[identity for identity in pack['evidenceRoles']['target'] if identity.startswith('video-')]]
        return refinement.TargetVerificationResponse(status='match', event=event, reason='문맥으로 신원 연결, 타깃으로 행동 확인')
    result = run(store, plan, acquire, release, program([], [(180, 184)], [(174, 177)], decide))
    assert result['errorCode'] is None and result['candidates']
    assert 'speech-name' in {ref['id'] for ref in result['candidates'][0]['evidence']}


@pytest.mark.parametrize('failure', ['invalid_id', 'outside_target', 'shifted_anchor'])
def test_final_target_invalid_evidence_or_time_remains_error_not_false(monkeypatch, failure):
    store, plan, _, acquire, release = setup(monkeypatch)
    def decide(pack, extra):
        event = event_payload(pack, 174, 177)
        event['evidenceIds'] = [identity for identity in pack['evidenceRoles']['target'] if identity.startswith('video-')]
        if failure == 'invalid_id':
            event['evidenceIds'] = ['video-invented']
        elif failure == 'outside_target':
            event['eventEndSeconds'] = 179  # Still overlaps anchor, but target ends at178.
        else:
            event.update(eventStartSeconds=181, eventEndSeconds=183)  # Context-only other event.
        return refinement.TargetVerificationResponse(status='match', event=event, reason='거부되어야 하는 응답')
    result = run(store, plan, acquire, release, program([], [(180, 184)], [(174, 177)], decide))
    assert result['errorCode'] == 'MODEL_RESPONSE_INVALID' and not result['candidates']
    assert not any('/target-verified-' in key for key in store.objects)


def test_normal_non_match_is_cached_and_bad_cached_roles_are_rejected(monkeypatch):
    store, plan, _, acquire, release = setup(monkeypatch)
    calls = []
    request = program(calls, [(180, 184)], [(174, 177)], lambda *_: refinement.TargetVerificationResponse(
        status='non_match', event=None, reason='실제 타깃의 불일치를 확인'))
    assert run(store, plan, acquire, release, request)['errorCode'] is None
    before = len(calls)
    assert run(store, plan, acquire, release, request)['errorCode'] is None and len(calls) == before
    key = next(key for key in store.objects if '/target-verified-' in key)
    row, version = store.read_json(key)
    row['value']['decision'] = 'unknown'
    row['sha256'] = digest(row['value'])
    store.write_json(key, row, expected=version)
    with pytest.raises(ValueError, match='Unknown target decision'):
        run(store, plan, acquire, release, request)


@pytest.mark.parametrize('failure', ['cancel', 'lease'])
def test_refinement_does_not_swallow_cancellation_or_lease_loss(monkeypatch, failure):
    from full_tracking_job import JobCancelled, LeaseLost
    store, plan, locks, acquire, release = setup(monkeypatch)
    base = program([], [(180, 184)], [(174, 177)])
    error_type = JobCancelled if failure == 'cancel' else LeaseLost
    def request(*args):
        if args[3] is refinement.LocalDiscoveryResponse:
            raise error_type('작업 제어 중단')
        return base(*args)
    with pytest.raises(error_type):
        run(store, plan, acquire, release, request)
    assert not locks['held'] and not any(key.startswith('local-source-events/') for key in store.objects)


def test_native_fresh_path_keeps_selected_microtime_and_excludes_outside_audio(monkeypatch, tmp_path, operator_configuration):
    import recommendation_media as media
    from test_recommendation_audio_clock import mixed_source, pcm
    store, original = mixed_source(tmp_path, tone=30.06)
    selected = {'startSeconds': .00005, 'endSeconds': 30.00005}
    plan = {'id': str(uuid.uuid4()), 'inputHash': 'b' * 64, 'source': original,
            'input': {'purpose': '실제 화면', 'signals': ['music', 'visual'], 'analysisRange': selected},
            'transcript': None, 'tracking': None,
            'configuration': {**operator_configuration, 'capabilities': ['images', 'audio', 'video']}}
    calls = []
    held = False
    def acquire():
        nonlocal held
        assert not held
        held = True
    def release():
        nonlocal held
        assert held
        held = False
    real_collect = media.collect_event_media
    def collect(*args):
        assert held
        pack = real_collect(*args)
        assert all(selected['startSeconds'] <= ref['start'] < ref['end'] <= selected['endSeconds'] for ref in pack['evidence'])
        for part in [part for part in pack['parts'] if part['mimeType'] == 'audio/wav']:
            single = {**pack, 'parts': [part]}
            assert pcm(single)[0] < 20
        return pack
    monkeypatch.setattr(scan, 'collect_event_media', collect)
    result = scan.generate_chunk(store, plan, 'a' * 64, 0, selected['startSeconds'], selected['endSeconds'],
                                  lambda: None, acquire, release, program(calls, [(20, 21)], [(10, 11)]))
    assert result['errorCode'] is None and result['candidates'] and not held
    assert any(row['schema'] is refinement.LocalDiscoveryResponse for row in calls)
    assert any(row['schema'] is refinement.ActionGateResponse for row in calls)
    assert any(row['schema'] is refinement.ContextResponse for row in calls)


def test_target_tracking_uses_real_clipped_dependency_refs_without_conflicting_with_context(monkeypatch):
    from test_recommendation_dependencies import dependency
    windows = [{'tracks': []} for _ in range(10)]
    windows[2]['tracks'] = [{'id': 'long-lived', 'label': '피사체',
                           'observations': [{'time': stamp} for stamp in (172, 173.2, 176, 179.5)]}]
    _, original, reference = dependency(monkeypatch, windows, duration=600)
    store, plan, _, acquire, release = setup(monkeypatch, selected={'startSeconds': 150, 'endSeconds': 200})
    plan.update(source=original, tracking=reference)
    calls = []
    result = run(store, plan, acquire, release, program(calls, [(180, 184)], [(174, 177)]), 0, 150, 200)
    assert result['errorCode'] is None and result['candidates']
    verified = next(row for row in calls if row['schema'] is refinement.TargetVerificationResponse)
    track_refs = [ref for ref in verified['pack']['evidence'] if ref['kind'] == 'track']
    assert track_refs and all(ref['id'].startswith('track-' + reference['jobId']) for ref in track_refs)
    assert all(ref['id'] in verified['pack']['evidenceRoles']['context'] for ref in track_refs)
    assert all(ref['id'] not in verified['pack']['evidenceRoles']['target'] for ref in track_refs)
    assert all(150 <= ref['start'] < ref['end'] <= 200 for ref in track_refs)
    assert all('신원/사건 인식이 아닙니다' in ref['description'] for ref in track_refs)


def test_shared_local_discovery_cas_reuses_a_different_valid_concurrent_winner(monkeypatch):
    from full_tracking_store import Conflict
    store, plan, _, acquire, release = setup(monkeypatch)
    write = store.write_json
    def racing_write(key, value, expected=None):
        if key.startswith('local-source-events/') and key not in store.objects:
            winner = copy.deepcopy(value)
            winner['value']['events'][0]['subject'] = '동시 실행의 유효한 관찰'
            winner['sha256'] = digest(winner['value'])
            write(key, winner, expected)
            raise Conflict('Concurrent valid first winner')
        return write(key, value, expected)
    monkeypatch.setattr(store, 'write_json', racing_write)
    calls = []
    result = run(store, plan, acquire, release, program(calls, [(180, 184)], [(174, 177)]))
    assert result['errorCode'] is None and result['candidates']
    assert sum(row['schema'] is refinement.LocalDiscoveryResponse for row in calls) == 1
    fresh_match = [row for row in calls if row['schema'] is scan.MatchResponse][-1]
    assert fresh_match['extra']['observations'][0]['subject'] == '동시 실행의 유효한 관찰'


@pytest.mark.parametrize('mutation', ['proof', 'event'])
def test_shared_local_discovery_revalidates_a_concurrent_winner(monkeypatch, mutation):
    from full_tracking_store import Conflict
    store, plan, _, acquire, release = setup(monkeypatch)
    write = store.write_json
    def racing_write(key, value, expected=None):
        if key.startswith('local-source-events/') and key not in store.objects:
            winner = copy.deepcopy(value)
            if mutation == 'proof':
                winner['value']['proof'] = []
            else:
                winner['value']['events'][0]['eventEndSeconds'] = 210
            winner['sha256'] = digest(winner['value'])
            write(key, winner, expected)
            raise Conflict('Invalid competing record must not be reused')
        return write(key, value, expected)
    monkeypatch.setattr(store, 'write_json', racing_write)
    result = run(store, plan, acquire, release, program([], [(171, 174)], [(174, 177)]))
    assert result['errorCode'] == 'MODEL_RESPONSE_INVALID' and not result['candidates']
    assert not any('/target-verified-' in key for key in store.objects)


@pytest.mark.parametrize('mutation', ['empty', 'missing_target', 'missing_context'])
def test_cached_target_requires_actual_media_proof_for_each_role(monkeypatch, mutation):
    store, plan, _, acquire, release = setup(monkeypatch)
    calls = []
    request = program(calls, [(180, 184)], [(174, 177)])
    assert run(store, plan, acquire, release, request)['errorCode'] is None
    key = next(key for key in store.objects if '/target-verified-' in key)
    row, version = store.read_json(key)
    if mutation == 'empty':
        row['value']['proof'] = []
    else:
        role = 'target' if mutation == 'missing_target' else 'context'
        missing = next(identity for identity in row['value']['evidenceRoles'][role] if identity.startswith('video-'))
        row['value']['proof'] = [proof for proof in row['value']['proof'] if proof['id'] != missing]
    row['sha256'] = digest(row['value'])
    store.write_json(key, row, expected=version)
    before = len(calls)
    with pytest.raises(ValueError):
        run(store, plan, acquire, release, request)
    assert len(calls) == before


def test_live_missing_target_proof_is_not_checkpointed_and_normal_retry_reuses_discovery(monkeypatch):
    store, plan, _, acquire, release = setup(monkeypatch)
    real_combine = scan.combine_packs
    attempts = 0
    def combine(*args):
        nonlocal attempts
        attempts += 1
        pack = real_combine(*args)
        if attempts == 1:
            pack['mediaProof'] = []
        return pack
    monkeypatch.setattr(scan, 'combine_packs', combine)
    calls = []
    request = program(calls, [(180, 184)], [(174, 177)])
    failed = run(store, plan, acquire, release, request)
    assert failed['errorCode'] == 'MODEL_RESPONSE_INVALID' and not failed['candidates']
    assert not any('/target-verified-' in key for key in store.objects)
    before = len(calls)
    restored = run(store, plan, acquire, release, request)
    assert restored['errorCode'] is None and restored['candidates']
    assert [row['schema'] for row in calls[before:]] == [refinement.TargetVerificationResponse]


def test_local_discovery_checks_full_media_coverage_before_shared_publication(monkeypatch):
    store, plan, _, acquire, release = setup(monkeypatch)
    collect = scan.collect_event_media
    def incomplete(*args):
        pack = collect(*args)
        if len(args[2]) == 2:
            removed = pack['parts'].pop()
            pack['evidence'] = [ref for ref in pack['evidence'] if ref['id'] != removed['id']]
        return pack
    monkeypatch.setattr(scan, 'collect_event_media', incomplete)
    request = program([], [(180, 184)], [])
    result = run(store, plan, acquire, release, request)
    assert result['errorCode'] == 'MODEL_RESPONSE_INVALID' and not result['candidates']
    assert not any(key.startswith('local-source-events/') for key in store.objects)


def test_same_child_uncertainty_variants_deduplicate_before_quota_and_keep_both_observations(monkeypatch):
    store, plan, _, acquire, release = setup(monkeypatch)
    calls = []
    base = program(calls, [(180, 184), (188, 192)], [(179, 181)])
    def request(*args):
        response = base(*args)
        if args[3] is refinement.LocalDiscoveryResponse:
            for observation in response.events:
                observation.uncertainty = '문맥 ' + str(args[5]['scanRange']['start'])
        return response
    result = run(store, plan, acquire, release, request)
    assert result['errorCode'] is None and len(result['candidates']) == 1
    assert sum(row['schema'] is refinement.LocalDiscoveryResponse for row in calls) == 2
    assert sum(row['schema'] is refinement.TargetVerificationResponse for row in calls) == 1
    saved = next(value[0]['value'] for key, value in store.objects.items() if '/target-verified-' in key)
    assert {tuple(row['parentRange']) for row in saved['lineage']} == {(180, 184), (188, 192)}
    assert len({row['observation']['uncertainty'] for row in saved['lineage']}) == 2
    assert len({tuple(row['observation']['evidenceIds']) for row in saved['lineage']}) == 2


@pytest.mark.parametrize('observed_order', [(False, True), (True, False)])
def test_canonical_child_uses_an_original_observed_variant_in_either_parent_order(monkeypatch, observed_order):
    store, plan, _, acquire, release = setup(monkeypatch)
    calls, matcher_saw = [], []
    base = program(calls, [(180, 184), (188, 192)], [(179, 181)])
    originals = []
    def request(*args):
        if args[3] is scan.MatchResponse and any(row['eventId'].startswith('anchor-') for row in args[5]['observations']):
            rows = args[5]['observations']
            matcher_saw.extend(copy.deepcopy(rows))
            return scan.MatchResponse(matches=[{'eventId': row['eventId'], 'relevance': 100}
                                              for row in rows if any(item['outcomeObserved'] for item in row['observations'])])
        response = base(*args)
        if args[3] is refinement.LocalDiscoveryResponse:
            index = 0 if args[5]['scanRange']['start'] == 167 else 1
            for observation in response.events:
                observation.outcomeObserved = observed_order[index]
                observation.uncertainty = '원 관측 ' + str(index)
                originals.append(observation.model_dump())
        return response
    result = run(store, plan, acquire, release, request)
    assert result['errorCode'] is None and len(result['candidates']) == 1
    assert len(matcher_saw) == 1
    assert not {'outcomeObserved', 'uncertainty', 'evidenceIds'}.intersection(matcher_saw[0])
    assert sorted(matcher_saw[0]['observations'], key=digest) == sorted(originals, key=digest)
    assert any(row['outcomeObserved'] for row in matcher_saw[0]['observations'])
    assert sum(row['schema'] is refinement.TargetVerificationResponse for row in calls) == 1
    saved = next(value[0]['value'] for key, value in store.objects.items() if '/target-verified-' in key)
    assert {row['observation']['outcomeObserved'] for row in saved['lineage']} == {False, True}
    assert {digest(row['observation']) for row in saved['lineage']} == {digest(row) for row in originals}


def gated_setup(monkeypatch, **kwargs):
    values = setup(monkeypatch, **kwargs)
    values[1]['configuration']['refinementPolicy'] = {**policy(), 'version': REFINEMENT_POLICY_VERSION, 'actionGateVersion': 'direct-action-v1'}
    return values


def contextual_refs(monkeypatch):
    collect = scan.collect_event_media
    def enriched(*args):
        pack = collect(*args)
        left, right = args[2][0][0], args[2][-1][1]
        pack['evidence'].extend([
            {'id': 'speech-original-name', 'kind': 'speech', 'start': left + .1, 'end': left + .2,
             'description': '원본 발화에만 있는 참가자 이름'},
            {'id': 'track-original', 'kind': 'track', 'start': left, 'end': right,
             'description': '표본 추적이며 신원/사건 인식이 아닙니다.'},
        ])
        return pack
    monkeypatch.setattr(scan, 'collect_event_media', enriched)


@pytest.mark.parametrize('purpose,target_kind,direct', [
    ('버튼을 눌러 장치가 켜지는 시연', 'demonstration', True),
    ('버튼을 눌러 장치가 켜지는 시연', 'applause', False),
    ('버튼을 눌러 장치가 켜지는 시연', 'report', False),
    ('박수로 반응하는 장면', 'applause', True),
    ('원리를 설명하는 발화', 'report', True),
])
def test_direct_gate_uses_target_only_and_rejects_aftermath_or_mentions_of_another_requested_action(monkeypatch, purpose, target_kind, direct):
    store, plan, _, acquire, release = gated_setup(monkeypatch)
    plan['input']['purpose'] = purpose
    contextual_refs(monkeypatch)
    calls = []
    base = program(calls, [(180, 184)], [(174, 177)])
    saw_context = []
    def request(*args):
        if args[3] is refinement.ActionGateResponse:
            pack, extra = args[2], args[5]
            assert set(extra) == {'anchorRange', 'sourceRange'} and extra['sourceRange'] == {'start': 173, 'end': 178}
            assert all(ref['kind'] in {'scene', 'sound'} for ref in pack['evidence'])
            assert all(173 <= ref['start'] < ref['end'] <= 178 for ref in pack['evidence'])
            assert 'speech-original-name' not in json.dumps(pack['evidence']) and 'track-original' not in json.dumps(pack['evidence'])
            if not direct:
                calls.append({'schema': args[3], 'targetKind': target_kind})
                return refinement.ActionGateResponse(status='non_match', action=None, reason='실제 타깃은 요청 행동의 사후 반응 또는 언급뿐')
        if args[3] is refinement.ContextResponse:
            saw_context.append(args[5])
            assert 'speech-original-name' in args[5]['evidenceRoles']['context']
        return base(*args)
    result = run(store, plan, acquire, release, request)
    assert result['errorCode'] is None and bool(result['candidates']) is direct
    assert bool(saw_context) is direct
    before = len(calls)
    assert run(store, plan, acquire, release, request)['errorCode'] is None and len(calls) == before
    saved = next(value[0]['value'] for key, value in store.objects.items() if '/action-verified-' in key)
    assert saved['decision'] == ('direct' if direct else 'non_match')


def test_context_cannot_retime_the_direct_action_and_retry_reuses_its_actual_bytes(monkeypatch):
    store, plan, locks, acquire, release = gated_setup(monkeypatch)
    contextual_refs(monkeypatch)
    calls, attempts = [], 0
    base = program(calls, [(180, 184)], [(174, 177)])
    def request(*args):
        nonlocal attempts
        if args[3] is refinement.ActionGateResponse:
            response = base(*args)
            response.action.eventStartSeconds = 174.25
            response.action.eventEndSeconds = 176.5
            response.action.observation = '직접 확인한 버튼 누름과 점등'
            return response
        if args[3] is refinement.ContextResponse:
            attempts += 1
            calls.append({'schema': args[3]})
            pack, extra = args[2], args[5]
            assert extra['actionRange'] == {'start': 174.25, 'end': 176.5}
            assert set(extra) == {'candidateRange', 'actionId', 'actionRange', 'evidenceRoles'}
            assert '직접 확인한 버튼 누름과 점등' not in json.dumps(extra)
            ids = [identity for identity in pack['evidenceRoles']['target'] if identity.startswith('video-')]
            value = {'status': 'match', 'title': '원본 이름과 같은 시연자', 'reason': '실제 발화와 타깃 인물의 연결 확인',
                     'evidenceIds': [*ids, 'speech-original-name']}
            if attempts == 1:
                value['eventStartSeconds'] = 169  # A context model is forbidden to return new geometry.
            return refinement.ContextResponse.model_validate(value)
        return base(*args)
    first = run(store, plan, acquire, release, request)
    assert first['errorCode'] == 'MODEL_RESPONSE_INVALID' and not first['candidates']
    assert any('/action-verified-' in key for key in store.objects) and not any('/target-verified-' in key for key in store.objects)
    before, collections = len(calls), len(locks['collections'])
    second = run(store, plan, acquire, release, request)
    assert second['errorCode'] is None and second['candidates']
    assert [row['schema'] for row in calls[before:]] == [refinement.ContextResponse]
    assert len(locks['collections']) == collections + 1  # Only context is decoded; direct AV is loaded by its byte hash.
    saved = next(value[0]['value'] for key, value in store.objects.items() if '/target-verified-' in key)
    assert saved['verifiedEvent']['eventStartSeconds'] == 174.25 and saved['verifiedEvent']['eventEndSeconds'] == 176.5
    assert saved['verifiedEvent']['observation'] == '직접 확인한 버튼 누름과 점등'
    assert 'speech-original-name' in saved['verifiedEvent']['evidenceIds']


@pytest.mark.parametrize('phase', ['action', 'context'])
def test_gated_unknown_is_partial_and_never_completes_that_stage(monkeypatch, phase):
    store, plan, _, acquire, release = gated_setup(monkeypatch)
    base = program([], [(180, 184)], [(174, 177)])
    def request(*args):
        if phase == 'action' and args[3] is refinement.ActionGateResponse:
            return refinement.ActionGateResponse(status='unknown', action=None, reason='행동이 직접 보이는지 불확실')
        if phase == 'context' and args[3] is refinement.ContextResponse:
            return refinement.ContextResponse(status='unknown', title=None, reason='문맥에서 신원 연결 불확실')
        return base(*args)
    result = run(store, plan, acquire, release, request)
    assert result['errorCode'] == 'MODEL_RESPONSE_INVALID' and not result['candidates']
    assert not any('/target-verified-' in key for key in store.objects)
    assert any('/action-verified-' in key for key in store.objects) is (phase == 'context')


@pytest.mark.parametrize('mutation', ['action_proof', 'action_bytes', 'context_geometry'])
def test_gated_cached_context_requires_unchanged_direct_proof_and_geometry(monkeypatch, mutation):
    store, plan, _, acquire, release = gated_setup(monkeypatch)
    calls = []
    request = program(calls, [(180, 184)], [(174, 177)])
    assert run(store, plan, acquire, release, request)['errorCode'] is None
    prefix = '/target-verified-' if mutation == 'context_geometry' else '/action-verified-'
    key = next(key for key in store.objects if prefix in key)
    row, version = store.read_json(key)
    if mutation == 'action_proof':
        row['value']['proof'] = []
    elif mutation == 'action_bytes':
        row['value']['media'][0]['payloadSha256'] = '0' * 64
    else:
        row['value']['verifiedEvent']['eventStartSeconds'] = 173.5
    row['sha256'] = digest(row['value'])
    store.write_json(key, row, expected=version)
    before = len(calls)
    with pytest.raises(ValueError):
        run(store, plan, acquire, release, request)
    assert len(calls) == before


@pytest.mark.parametrize('phase', ['action', 'context'])
@pytest.mark.parametrize('control', ['cancel', 'lease'])
def test_gated_stages_propagate_control_changes_with_released_cpu(monkeypatch, phase, control):
    from full_tracking_job import JobCancelled, LeaseLost
    store, plan, locks, acquire, release = gated_setup(monkeypatch)
    base = program([], [(180, 184)], [(174, 177)])
    error_type = JobCancelled if control == 'cancel' else LeaseLost
    def request(*args):
        if args[3] is (refinement.ActionGateResponse if phase == 'action' else refinement.ContextResponse):
            raise error_type('원래 작업 제어 중단')
        return base(*args)
    with pytest.raises(error_type):
        run(store, plan, acquire, release, request)
    assert not locks['held'] and not any('/target-verified-' in key for key in store.objects)


def test_new_action_policy_reuses_unchanged_neutral_local_facts_without_rewriting_legacy_cache(monkeypatch):
    store, legacy, _, acquire, release = setup(monkeypatch)
    calls = []
    request = program(calls, [(180, 184)], [(174, 177)])
    assert run(store, legacy, acquire, release, request)['candidates']
    old_records = {key: copy.deepcopy(value) for key, value in store.objects.items()}
    new = copy.deepcopy(legacy)
    new.update(id=str(uuid.uuid4()), inputHash='c' * 64)
    new['configuration']['refinementPolicy'] = {**policy(), 'version': REFINEMENT_POLICY_VERSION, 'actionGateVersion': 'direct-action-v1'}
    before = len(calls)
    assert run(store, new, acquire, release, request)['candidates']
    assert all(row['schema'] not in {scan.ScanResponse, refinement.LocalDiscoveryResponse} for row in calls[before:])
    assert any(row['schema'] is refinement.ActionGateResponse for row in calls[before:])
    assert any(row['schema'] is refinement.ContextResponse for row in calls[before:])
    assert all(store.objects[key] == value for key, value in old_records.items())


def test_action_and_context_limits_remain_eight_anchors_per_outer(monkeypatch):
    store, plan, _, acquire, release = gated_setup(monkeypatch)
    calls = []
    children = lambda left, right: [(left + offset, left + offset + 1) for offset in (1, 4, 7, 10)]
    parents = [(10 + index * 25 + outer * 300, 12 + index * 25 + outer * 300) for outer in range(2) for index in range(11)]
    request = program(calls, parents, children)
    for outer in range(2):
        before = len(calls)
        result = run(store, plan, acquire, release, request, outer, outer * 300, (outer + 1) * 300)
        assert result['errorCode'] is None and len(result['candidates']) == 5
        assert sum(row['schema'] is refinement.ActionGateResponse for row in calls[before:]) == 8
        assert sum(row['schema'] is refinement.ContextResponse for row in calls[before:]) == 8


@pytest.mark.parametrize('stage', ['action', 'context'])
def test_installed_sdk_direct_media_and_timeless_context_wire_are_separate_and_counted_exactly(monkeypatch, stage):
    import httpx
    from google import genai
    from test_recommendation_contract import config as budget_config
    store, plan, _, acquire, release = gated_setup(monkeypatch)
    plan['configuration'].update(budget_config(), model='offline-action-model')
    contextual_refs(monkeypatch)
    requests = []
    def respond(request):
        body = json.loads(request.content)
        requests.append(body)
        if request.url.path.endswith(':countTokens'):
            return httpx.Response(200, json={'totalTokens': 100})
        response = {'status': 'non_match', 'reason': '직접 자료의 판정', **({'action': None} if stage == 'action' else {'title': None, 'evidenceIds': []})}
        return httpx.Response(200, json={'candidates': [{'content': {'role': 'model', 'parts': [{'text': json.dumps(response)}]}, 'finishReason': 'STOP'}],
            'usageMetadata': {'promptTokenCount': 100, 'candidatesTokenCount': 20}})
    real = genai.Client
    monkeypatch.setattr(scan.genai, 'Client', lambda *, api_key, http_options: real(api_key=api_key, vertexai=False,
        http_options=http_options.model_copy(update={'httpx_client': httpx.Client(transport=httpx.MockTransport(respond))})))
    monkeypatch.setattr(scan, 'gemini_settings', lambda: ('offline-test-key', 'offline-action-model'))
    target = refinement.media_only(scan._collect(store, plan, [(10, 12)], lambda: None, acquire, release))
    if stage == 'action':
        pack, schema, instruction = target, refinement.ActionGateResponse, refinement.ACTION_GATE_INSTRUCTION
        extra = {'anchorRange': {'start': 10, 'end': 12}, 'sourceRange': {'start': 10, 'end': 12}}
    else:
        context = scan._collect(store, plan, [(0, 15), (15, 30)], lambda: None, acquire, release)
        pack = refinement.combine_packs(plan['source'], target, context, (10, 12), (0, 30))
        schema, instruction = refinement.ContextResponse, refinement.CONTEXT_INSTRUCTION
        extra = {'candidateRange': {'start': 0, 'end': 30}, 'actionId': 'action-' + 'f' * 64,
                 'actionRange': {'start': 10.25, 'end': 11.75}, 'evidenceRoles': pack['evidenceRoles']}
    assert scan.request(store, plan, pack, schema, instruction, extra, 3, lambda: None).status == 'non_match'
    counted, generated = requests
    payload = json.loads(generated['contents'][0]['parts'][0]['text'])
    assert json.loads(counted['contents'][0]['parts'][1]['text']) == generated['generationConfig']['responseJsonSchema']
    assert set(payload) == {'sourceDuration', 'evidence', 'purpose', *extra, *(['focus'] if stage == 'context' else [])}
    if stage == 'action':
        assert all(ref['kind'] in {'scene', 'sound'} for ref in payload['evidence'])
        assert 'speech-original-name' not in json.dumps(requests) and 'track-original' not in json.dumps(requests)
    else:
        assert 'actionRange' in payload and 'speech-original-name' in json.dumps(requests)
        assert set(refinement.ContextResponse.model_json_schema()['properties']) == {'status', 'title', 'reason', 'evidenceIds'}


def test_direct_request_rejects_contextual_input_before_sdk_or_budget(monkeypatch):
    store, plan, _, acquire, release = gated_setup(monkeypatch)
    contextual_refs(monkeypatch)
    contaminated = scan._collect(store, plan, [(10, 12)], lambda: None, acquire, release)
    monkeypatch.setattr(scan, 'gemini_settings', lambda: pytest.fail('Direct role violation reached provider configuration'))
    with pytest.raises(ValueError, match='contextual evidence'):
        scan.request(store, plan, contaminated, refinement.ActionGateResponse, refinement.ACTION_GATE_INSTRUCTION,
                     {'anchorRange': {'start': 10, 'end': 12}, 'sourceRange': {'start': 10, 'end': 12}}, 3, lambda: None)
    assert not any(key.endswith('/budget.json') for key in store.objects)


@pytest.mark.parametrize('phase', ['action', 'context'])
@pytest.mark.parametrize('code', ['GENERATION_BUDGET_EXHAUSTED', 'BUDGET_EXHAUSTED', 'DAILY_BUDGET_EXHAUSTED', 'INPUT_TOKEN_LIMIT'])
def test_gated_budget_stops_keep_prior_direct_and_context_verified_candidate(monkeypatch, phase, code):
    store, plan, _, acquire, release = gated_setup(monkeypatch)
    calls, attempts = [], 0
    base = program(calls, [(180, 184)], [(174, 177), (184, 186)])
    def request(*args):
        nonlocal attempts
        if args[3] is (refinement.ActionGateResponse if phase == 'action' else refinement.ContextResponse):
            attempts += 1
            if attempts == 2:
                raise TrackingFailure(code, '유한 예산으로 다음 행동 검증을 중단')
        return base(*args)
    result = run(store, plan, acquire, release, request)
    assert result['stopReason'] == code and result['errorCode'] == code
    assert len(result['candidates']) == 1 and attempts == 2


def test_repeated_person_actions_keep_separate_times_and_context_cannot_cite_the_other_action(monkeypatch):
    store, plan, _, acquire, release = gated_setup(monkeypatch)
    calls, previous_ids, failed = [], [], False
    base = program(calls, [(180, 184)], [(174, 177), (184, 186)])
    def request(*args):
        nonlocal failed
        if args[3] is refinement.ContextResponse:
            ids = [identity for identity in args[2]['evidenceRoles']['target'] if identity.startswith('video-')]
            if previous_ids and not failed:
                failed = True
                calls.append({'schema': args[3]})
                return refinement.ContextResponse(status='match', title='같은 사람의 반복 동작', reason='다른 시각 근거는 거부돼야 함',
                                                    evidenceIds=previous_ids)
            previous_ids[:] = ids
        return base(*args)
    first = run(store, plan, acquire, release, request)
    assert first['errorCode'] == 'MODEL_RESPONSE_INVALID' and len(first['candidates']) == 1
    before = len(calls)
    second = run(store, plan, acquire, release, request)
    assert second['errorCode'] is None and len(second['candidates']) == 2
    assert [row['schema'] for row in calls[before:]] == [refinement.ContextResponse]
    events = [value[0]['value']['verifiedEvent'] for key, value in store.objects.items() if '/target-verified-' in key]
    assert {(row['eventStartSeconds'], row['eventEndSeconds']) for row in events} == {(174, 177), (184, 186)}


@pytest.mark.parametrize('mutation', ['replaced_target', 'extra_target', 'missing_action_audio'])
def test_cached_context_is_bound_to_the_exact_gate_media_and_keeps_every_action_citation(monkeypatch, mutation):
    store, plan, _, acquire, release = gated_setup(monkeypatch)
    if mutation == 'missing_action_audio':
        collect = scan.collect_event_media
        def audio_pack(store, original, ranges, config, guard):
            pack = collect(store, original, ranges, config, guard)
            for left, right in ranges:
                payload = b'original-action-audio-' + json.dumps([left, right]).encode()
                identity = 'audio-' + digest({'source': original, 'start': left, 'end': right,
                                              'sha256': hashlib.sha256(payload).hexdigest()})[:24]
                ref = {'id': identity, 'kind': 'sound', 'start': left, 'end': right, 'description': '원래 타깃의 오디오 근거'}
                pack['evidence'].append(ref)
                pack['observations'].append(copy.deepcopy(ref))
                pack['parts'].append({'id': identity, 'mimeType': 'audio/wav', 'data': payload})
            return pack
        monkeypatch.setattr(scan, 'collect_event_media', audio_pack)
    calls = []
    base = program(calls, [(180, 184)], [(174, 177)])
    def request(*args):
        response = base(*args)
        if mutation == 'missing_action_audio' and args[3] is refinement.ActionGateResponse:
            response.action.evidenceIds.extend(ref['id'] for ref in args[2]['evidence'] if ref['id'].startswith('audio-'))
        return response
    assert run(store, plan, acquire, release, request)['candidates']
    gate_key = next(key for key in store.objects if '/action-verified-' in key)
    gate_snapshot = copy.deepcopy(store.objects[gate_key])
    gate = gate_snapshot[0]['value']
    block_snapshots = {row['key']: copy.deepcopy(store.objects[row['key']]) for media in gate['media'] for row in media['blocks']}
    key = next(key for key in store.objects if '/target-verified-' in key)
    row, version = store.read_json(key)
    saved = row['value']
    if mutation == 'missing_action_audio':
        omitted = next(identity for identity in gate['action']['evidenceIds'] if identity.startswith('audio-'))
        saved['verifiedEvent']['evidenceIds'].remove(omitted)
        saved['candidate']['evidence'] = [ref for ref in saved['candidate']['evidence'] if ref['id'] != omitted]
    else:
        old = next(proof for proof in saved['proof'] if proof['id'] in saved['evidenceRoles']['target'] and proof['id'].startswith('video-'))
        payload = b'a different payload with the same claimed original range'
        replacement = {**old, 'sha256': hashlib.sha256(payload).hexdigest(), 'bytes': len(payload)}
        replacement['id'] = 'video-' + digest({'source': plan['source'], 'start': old['start'], 'end': old['end'],
                                               'sha256': replacement['sha256']})[:24]
        new_ref = {**next(ref for ref in saved['evidence'] if ref['id'] == old['id']), 'id': replacement['id']}
        if mutation == 'replaced_target':
            saved['proof'] = [proof for proof in saved['proof'] if proof['id'] != old['id']]
            saved['evidence'] = [ref for ref in saved['evidence'] if ref['id'] != old['id']]
            saved['candidate']['evidence'] = [ref for ref in saved['candidate']['evidence'] if ref['id'] != old['id']]
            saved['evidenceRoles']['target'].remove(old['id'])
            saved['verifiedEvent']['evidenceIds'].remove(old['id'])
        saved['proof'].append(replacement)
        saved['evidence'].append(new_ref)
        saved['candidate']['evidence'].append(copy.deepcopy(new_ref))
        saved['evidenceRoles']['target'].append(replacement['id'])
        saved['verifiedEvent']['evidenceIds'].append(replacement['id'])
    row['sha256'] = digest(saved)
    store.write_json(key, row, expected=version)
    before = len(calls)
    with pytest.raises(ValueError):
        run(store, plan, acquire, release, request)
    assert len(calls) == before
    assert store.objects[gate_key] == gate_snapshot
    assert all(store.objects[key] == snapshot for key, snapshot in block_snapshots.items())


def test_new_nonoverlapping_child_has_parent_lineage_and_complete_candidate_media_proof(monkeypatch):
    store, plan, locks, acquire, release = setup(monkeypatch)
    calls = []
    result = run(store, plan, acquire, release, program(calls, [(180, 184), (181, 183)], [(174, 177)]))
    assert result['errorCode'] is None and len(result['candidates']) == 1
    assert sum(row['schema'] is refinement.LocalDiscoveryResponse for row in calls) == 1
    assert sum(row['schema'] is refinement.TargetVerificationResponse for row in calls) == 1
    target = next(row for row in calls if row['schema'] is refinement.TargetVerificationResponse)
    assert target['extra']['anchorRange'] == {'start': 174, 'end': 177}
    saved = [value[0]['value'] for key, value in store.objects.items() if '/target-verified-' in key][0]
    assert len(saved['lineage']) >= 2 and all(row['depth'] == 1 for row in saved['lineage'])
    assert all(row['parentRange'][0] >= 180 for row in saved['lineage'])
    assert saved['targetRange'] == [173, 178]
    context_video = {ref['id'] for ref in saved['evidence'] if ref['id'].startswith('video-')
                     and ref['id'] in saved['evidenceRoles']['context']}
    proof_ids = refinement.validate_media_proof(plan['source'], saved['evidence'], saved['proof'], *saved['candidateRange'])
    assert context_video <= proof_ids
    assert not result.get('evaluationMedia')
    assert context_video <= {row['id'] for row in result['candidates'][0]['evidence']}
    refinement.require_video_coverage(*saved['targetRange'], saved['evidence'], set(saved['evidenceRoles']['target']) & proof_ids)
    refinement.require_video_coverage(*saved['candidateRange'], saved['evidence'], context_video & proof_ids)
    assert not locks['held']
