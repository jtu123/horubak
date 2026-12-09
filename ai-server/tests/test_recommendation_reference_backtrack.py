"""A reference wins only after its own final relation yields a candidate."""
import copy

import pytest

import recommendation_refinement as refinement
import recommendation_relations as relations
import recommendation_scan as scan
import recommendation_temporal as temporal
from test_recommendation_e4_integration import e4_setup, model, run
from test_recommendation_scan import observation_payload
from tracking_worker import TrackingFailure
from full_tracking_job import JobCancelled, LeaseLost, digest
from test_recommendation_rate_limit import provider_failure


def two_references(calls, *, first_target='non_match', first_relation='match', shared=False):
    references = [(70., 72.), (88., 90.)]
    targets = [(64., 66.)] if shared else [(64., 66.), (80., 82.)]
    base = model(calls, targets[0], references[0])

    def request(store, plan, pack, schema, instruction, extra, fps, guard, *, query=None):
        if schema in {scan.ScanResponse, refinement.LocalDiscoveryResponse}:
            calls.append({'schema': schema, 'extra': copy.deepcopy(extra), 'query': query, 'pack': copy.deepcopy(pack)})
            left, right = extra['scanRange'].values()
            intervals = [(interval, 'reveal') for interval in references]
            if schema is refinement.LocalDiscoveryResponse:
                intervals += [(interval, 'prepare') for interval in targets]
            events = []
            for interval, action in intervals:
                if left <= interval[0] < interval[1] <= right:
                    row = observation_payload(pack, *interval)
                    row['action'] = action
                    events.append(row)
            return (schema(events=events) if schema is scan.ScanResponse else
                    schema(status='observed', events=events, reason='Synthetic original observations'))
        if schema in {scan.MatchResponse, relations.ReferenceRankingResponse}:
            calls.append({'schema': schema, 'extra': copy.deepcopy(extra), 'query': query, 'pack': copy.deepcopy(pack)})
            return schema(matches=[{'eventId': row['eventId'], 'relevance':
                                    (100 if row['eventStartSeconds'] == 70. else 90) if query.role == 'reference'
                                    else (100 if row['eventStartSeconds'] == 80. else 90)}
                                   for row in extra['observations'] if schema is relations.ReferenceRankingResponse
                                   or row['action'] == ('reveal' if query.role == 'reference' else 'prepare')])
        response = base(store, plan, pack, schema, instruction, extra, fps, guard, query=query)
        if schema is refinement.ActionGateResponse and query.role == 'action' and extra['anchorRange']['start'] == 64.:
            if first_target != 'direct':
                return schema(status=first_target, reason='Synthetic target decision')
        if schema is relations.TemporalContextResponse and extra['reference']['start'] == 70. and first_relation != 'match':
            return schema(status=first_relation, reason='Synthetic relation decision',
                          referenceId=extra['reference']['id'], referenceEvidenceIds=extra['reference']['evidenceIds'],
                          evidenceIds=response.evidenceIds, sameSequence=False, causalLink=False)
        return response
    return request


def reference_checks(calls):
    return [row['extra']['anchorRange']['start'] for row in calls
            if row['schema'] is refinement.ActionGateResponse and row['query'].role == 'reference']


def test_empty_first_target_backtracks_to_second_complete_reference(monkeypatch):
    values = e4_setup(monkeypatch)
    calls = []
    result = run(values, two_references(calls))
    assert len(result['candidates']) == 1, f"candidates={len(result['candidates'])}; references={reference_checks(calls)}; errorCode={result['errorCode']}"
    assert reference_checks(calls) == [70., 88.]
    assert result['candidates'][0]['startSeconds'] <= 80. < 90. <= result['candidates'][0]['endSeconds']
    assert result['errorCode'] is None and result['evaluationMedia']


def test_negative_final_relation_rechecks_same_target_for_second_reference(monkeypatch):
    values = e4_setup(monkeypatch)
    calls = []
    result = run(values, two_references(calls, first_target='direct', first_relation='non_match', shared=True))
    assert len(result['candidates']) == 1, f"candidates={len(result['candidates'])}; references={reference_checks(calls)}; errorCode={result['errorCode']}"
    relations_seen = [row['extra'] for row in calls if row['schema'] is relations.TemporalContextResponse]
    assert [row['reference']['start'] for row in relations_seen] == [70., 88.]
    assert relations_seen[0]['actionId'] == relations_seen[1]['actionId']


def test_first_complete_reference_stops_before_second_verification_and_resumes_without_calls(monkeypatch):
    values = e4_setup(monkeypatch)
    calls = []
    request = two_references(calls, first_target='direct')
    result = run(values, request)
    assert len(result['candidates']) == 1 and result['errorCode'] is None
    assert reference_checks(calls) == [70.]
    snapshot = copy.deepcopy(values[0].objects)
    count = len(calls)
    assert run(values, request) == result and len(calls) == count
    assert values[0].objects == snapshot


def test_winning_pointer_proof_and_media_stay_together_after_resume(monkeypatch):
    values = e4_setup(monkeypatch)
    store = values[0]
    calls = []
    request = two_references(calls)
    preserve = temporal.preserve_media
    committed = []
    def preserve_before_commit(store, plan, source_sha, pack, candidates, guard):
        if any(row.get('id', '').startswith('candidate-') for row in candidates):
            assert not any('/temporal-reference-' in path for path in store.objects)
            committed.append(True)
        return preserve(store, plan, source_sha, pack, candidates, guard)
    with monkeypatch.context() as patch:
        patch.setattr(temporal, 'preserve_media', preserve_before_commit)
        result = run(values, request)
    assert len(result['candidates']) == 1 and committed == [True]
    pointer = next(store.read_json(path)[0]['value'] for path in store.objects if '/temporal-reference-' in path)
    assert pointer['anchor']['eventStartSeconds'] == 88.
    occurrences = [store.read_json(path)[0]['value'] for path in store.objects if '/temporal-occurrence-' in path]
    winner = next(row for row in occurrences if row['anchor'] == pointer['anchor'])
    proof = winner['proof']
    assert proof['eventStartSeconds'] == 88. and proof['role'] == 'reference'
    assert set(proof['directEvidenceIds']) <= {row['id'] for row in result['candidates'][0]['evidence']}
    assert set(proof['directEvidenceIds']) <= {row['id'] for row in result['evaluationMedia']}
    snapshot = copy.deepcopy(store.objects)
    count = len(calls)
    assert run(values, request) == result and len(calls) == count and store.objects == snapshot


def test_every_explicit_target_negative_is_an_empty_result_without_a_winner(monkeypatch):
    values = e4_setup(monkeypatch)
    calls = []
    result = run(values, two_references(calls, shared=True))
    assert result['candidates'] == [] and result['errorCode'] is None
    assert reference_checks(calls) == [70., 88.]
    local_ranges = [row['extra']['scanRange'] for row in calls if row['schema'] is refinement.LocalDiscoveryResponse]
    assert {'start': 40., 'end': 70.} in local_ranges and {'start': 58., 'end': 88.} in local_ranges
    assert not any('/temporal-reference-' in path for path in values[0].objects)


def test_interrupted_first_reference_does_not_pin_resume_to_that_empty_reference(monkeypatch):
    values = e4_setup(monkeypatch)
    calls = []
    first = run(values, two_references(calls, first_target='unknown'))
    assert first['errorCode'] == 'MODEL_RESPONSE_INVALID' and not first['candidates']
    result = run(values, two_references(calls))
    assert len(result['candidates']) == 1
    pointer = next(values[0].read_json(path)[0]['value'] for path in values[0].objects if '/temporal-reference-' in path)
    assert pointer['anchor']['eventStartSeconds'] == 88.


@pytest.mark.parametrize('first_target,first_relation', [('unknown', 'match'), ('direct', 'unknown')])
def test_unknown_is_incomplete_and_cannot_authorize_second_reference(monkeypatch, first_target, first_relation):
    values = e4_setup(monkeypatch)
    calls = []
    result = run(values, two_references(calls, first_target=first_target, first_relation=first_relation, shared=True))
    assert result['candidates'] == [] and result['errorCode'] == 'MODEL_RESPONSE_INVALID'
    assert reference_checks(calls) == [70.]


@pytest.mark.parametrize('returned', [False, True])
@pytest.mark.parametrize('failure', ['cancel', 'lease', 'quota', 'budget', 'invalid', 'provider'])
@pytest.mark.parametrize('helper', ['match', 'fresh'])
def test_helper_errors_and_exceptions_stop_before_second_reference(monkeypatch, returned, failure, helper):
    values = e4_setup(monkeypatch)
    calls, stopped_at = [], []
    errors = {'cancel': JobCancelled('offline'), 'lease': LeaseLost('offline'), 'quota': provider_failure(),
              'budget': TrackingFailure('GENERATION_BUDGET_EXHAUSTED', 'offline'),
              'invalid': TrackingFailure('MODEL_RESPONSE_INVALID', 'offline'),
              'provider': TrackingFailure('PROVIDER_RETRYABLE', 'offline')}
    error = errors[failure]
    match, fresh = scan._match_events, scan._fresh_anchors
    def fail():
        stopped_at.append(len(calls))
        if returned:
            return [], [error]
        raise error
    def failing_match(*args, **kwargs):
        events = args[3]
        if helper == 'match' and events and all(row['action'] == 'prepare' for row in events):
            return fail()
        return match(*args, **kwargs)
    def failing_fresh(*args, **kwargs):
        if helper == 'fresh' and args[4][0]['eventId'].startswith('derived-'):
            return fail()
        return fresh(*args, **kwargs)
    monkeypatch.setattr(scan, '_match_events', failing_match)
    monkeypatch.setattr(scan, '_fresh_anchors', failing_fresh)
    if failure in {'cancel', 'lease'}:
        with pytest.raises(type(error)):
            run(values, two_references(calls))
    else:
        result = run(values, two_references(calls))
        assert not result['candidates'] and result['errorCode'] == error.code
        if failure in {'quota', 'budget'}:
            assert result['stopReason'] == error.code
        assert bool(result.get('rateLimited')) == (failure == 'quota')
    assert stopped_at and len(calls) == stopped_at[0]
    assert reference_checks(calls) == [70.]
    assert not any('/temporal-reference-' in path for path in values[0].objects)


def test_global_verification_eight_blocks_second_reference_and_keeps_one_window_budget(monkeypatch):
    values = e4_setup(monkeypatch)
    calls, verified, budgets = [], [], []
    match, fresh, verify = scan._match_events, scan._fresh_anchors, temporal._verified_occurrence
    def seven_targets(*args, **kwargs):
        events = args[3]
        if events and all(row['action'] == 'prepare' for row in events):
            return [{'eventId': f'synthetic-target-{i}', 'eventStartSeconds': float(i + 40),
                     'eventEndSeconds': float(i + 41), 'presentation': 'continuous'} for i in range(7)], []
        return match(*args, **kwargs)
    def counted_verify(*args, **kwargs):
        verified.append((args[-1], args[5]['eventId']))
        return None if args[-1] == 'target' else verify(*args, **kwargs)
    def counted_fresh(*args, **kwargs):
        budgets.append(kwargs['window_budget'])
        return fresh(*args, **kwargs)
    monkeypatch.setattr(scan, '_match_events', seven_targets)
    monkeypatch.setattr(scan, '_fresh_anchors', counted_fresh)
    monkeypatch.setattr(temporal, '_verified_occurrence', counted_verify)
    result = run(values, two_references(calls))
    assert result['candidates'] == [] and result['errorCode'] == 'MODEL_RESPONSE_INVALID'
    assert len(verified) == 8 and sum(role == 'reference' for role, _ in verified) == 1
    assert reference_checks(calls) == [70.] and len({id(budget) for budget in budgets}) == 1


@pytest.mark.parametrize('code', ['MODEL_RESPONSE_INVALID', 'PROVIDER_RETRYABLE', 'GENERATION_BUDGET_EXHAUSTED'])
def test_helper_error_codes_are_not_completed_negative_results(monkeypatch, code):
    values = e4_setup(monkeypatch)
    calls = []
    fresh = scan._fresh_anchors
    def failed_window(*args, **kwargs):
        if args[4][0]['eventId'].startswith('derived-'):
            return [], [code]
        return fresh(*args, **kwargs)
    monkeypatch.setattr(scan, '_fresh_anchors', failed_window)
    result = run(values, two_references(calls))
    assert not result['candidates'] and result['errorCode'] == code and reference_checks(calls) == [70.]
    assert result['stopReason'] == (code if code == 'GENERATION_BUDGET_EXHAUSTED' else None)


def test_invalid_relation_geometry_cannot_authorize_the_second_reference(monkeypatch):
    values = e4_setup(monkeypatch)
    calls = []
    relation_bounds = temporal.relation_bounds
    def invalid_first(target, reference, scope):
        return None if reference.eventStartSeconds == 70. else relation_bounds(target, reference, scope)
    monkeypatch.setattr(temporal, 'relation_bounds', invalid_first)
    result = run(values, two_references(calls, first_target='direct'))
    assert not result['candidates'] and result['errorCode'] == 'MODEL_RESPONSE_INVALID'
    assert reference_checks(calls) == [70.]


def test_private_search_version_isolates_old_winner_and_target_without_relabelling_neutral_cache(monkeypatch):
    values = e4_setup(monkeypatch)
    store = values[0]
    calls = []
    assert len(run(values, two_references(calls, first_target='direct'))['candidates']) == 1
    original = copy.deepcopy(store.objects)
    neutral = {path: value for path, value in original.items()
               if path.startswith(('source-events/', 'local-source-events/'))}
    before = len(calls)
    monkeypatch.setattr(temporal, 'REFERENCE_SEARCH_POLICY_VERSION', temporal.REFERENCE_SEARCH_POLICY_VERSION + '-revision')
    result = run(values, two_references(calls))
    assert len(result['candidates']) == 1 and reference_checks(calls[before:]) == [70., 88.]
    assert len([path for path in store.objects if '/temporal-reference-' in path]) == 2
    assert all(store.objects[path] == value for path, value in neutral.items())
    assert all(store.objects[path] == value for path, value in original.items())
    assert not any(row['schema'] is scan.ScanResponse for row in calls[before:])
    assert [row['extra']['scanRange'] for row in calls[before:]
            if row['schema'] is refinement.LocalDiscoveryResponse] == [{'start': 40., 'end': 70.}]


def test_candidate_media_failure_never_commits_a_winner_or_exposes_incomplete_candidate(monkeypatch):
    values = e4_setup(monkeypatch)
    preserve = temporal.preserve_media
    def failed_media(store, plan, source_sha, pack, candidates, guard):
        if any(row.get('id', '').startswith('candidate-') for row in candidates):
            raise TrackingFailure('GENERATION_BUDGET_EXHAUSTED', 'Synthetic media preservation stop')
        return preserve(store, plan, source_sha, pack, candidates, guard)
    monkeypatch.setattr(temporal, 'preserve_media', failed_media)
    result = run(values, two_references([], first_target='direct'))
    assert result['candidates'] == result['evaluationMedia'] == []
    assert result['stopReason'] == 'GENERATION_BUDGET_EXHAUSTED'
    assert not any('/temporal-reference-' in path for path in values[0].objects)


def test_cas_different_winner_cannot_expose_this_reference_candidate_or_media(monkeypatch):
    values = e4_setup(monkeypatch)
    store = values[0]
    save = scan._save_source
    def concurrent_winner(store, path, fingerprint, value, guard):
        if '/temporal-reference-' in path:
            other = copy.deepcopy(value)
            other['anchor']['eventStartSeconds'] = 123.
            other['referenceProofDigest'] = '0' * 64
            store.write_json(path, {'fingerprint': fingerprint, 'sha256': digest(other), 'value': other}, expected='0')
        return save(store, path, fingerprint, value, guard)
    monkeypatch.setattr(scan, '_save_source', concurrent_winner)
    result = run(values, two_references([], first_target='direct'))
    assert result['candidates'] == result['evaluationMedia'] == []
    assert result['errorCode'] == 'MODEL_RESPONSE_INVALID'
    pointer = next(store.read_json(path)[0]['value'] for path in store.objects if '/temporal-reference-' in path)
    assert pointer['anchor']['eventStartSeconds'] == 123.
