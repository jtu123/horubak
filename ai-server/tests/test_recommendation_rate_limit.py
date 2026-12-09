"""Typed provider quota failures stop this run without hidden SDK retries."""
from types import SimpleNamespace

import httpx
import pytest
from google import genai
from google.genai import errors

import recommendation_model as model
import recommendation_scan as scan
from recommendation_budget import usage
from test_full_tracking_job import MemoryStore, source
from test_recommendation_contract import config as budget_config
from test_recommendation_scan import scan_fixture, observation_payload, matched_response, event_payload
from tracking_worker import TrackingFailure


def provider_failure(code=429):
    error = TrackingFailure('PROVIDER_RETRYABLE', '고정 공급자 오류')
    error.__cause__ = errors.APIError(code, {'error': {'code': code, 'message': 'offline fixture'}})
    return error


def test_only_typed_sdk_429_in_a_bounded_cause_chain_is_a_rate_limit():
    assert model.is_rate_limited(provider_failure())
    nested = RuntimeError('outer')
    nested.__cause__ = provider_failure()
    assert model.is_rate_limited(nested)
    for error in (provider_failure(503), provider_failure(400),
                  TrackingFailure('PROVIDER_RETRYABLE', '429 RESOURCE_EXHAUSTED'),
                  SimpleNamespace(code=429), RuntimeError('429')):
        assert not model.is_rate_limited(error)
    fake = RuntimeError('not SDK')
    fake.code = 429
    assert not model.is_rate_limited(fake)


def test_rate_limit_cause_walk_is_finite_on_cycles_and_long_chains():
    cycle = RuntimeError('cycle')
    cycle.__cause__ = cycle
    assert not model.is_rate_limited(cycle)
    root = errors.APIError(429, {})
    for _ in range(15):
        outer = RuntimeError('bounded wrapper')
        outer.__cause__ = root
        root = outer
    assert model.is_rate_limited(root)
    outer = RuntimeError('outside limit')
    outer.__cause__ = root
    assert not model.is_rate_limited(outer)


@pytest.mark.parametrize('stage', ['ScanResponse', 'MatchResponse'])
def test_first_rate_limit_stops_source_or_matching_without_another_request(monkeypatch, stage):
    _, store, plan, locks, acquire, release = scan_fixture(monkeypatch)
    failed = []
    def request(store, plan, pack, schema, instruction, extra, fps, guard):
        if schema.__name__ == stage:
            failed.append(True)
            raise provider_failure()
        if schema is scan.ScanResponse:
            left = extra['scanRange']['start']
            return schema(events=[observation_payload(pack, left + 1, left + 2)])
        if schema is scan.MatchResponse:
            return matched_response(scan, extra)
        return schema(matchesPurpose=False)
    with pytest.raises(TrackingFailure) as failure:
        scan.generate_chunk(store, plan, 'a' * 64, 0, 0, plan['source']['duration'],
                            lambda: None, acquire, release, request)
    assert failure.value.code == 'PROVIDER_RETRYABLE' and failed == [True]
    assert not locks['held']


def test_first_rate_limit_stops_fresh_local_discovery(monkeypatch):
    import recommendation_refinement as refinement
    from test_recommendation_refinement import setup, program
    store, plan, locks, acquire, release = setup(monkeypatch)
    base = program([], [(70., 72.), (130., 132.), (190., 192.)], [])
    failed = []
    def request(store, plan, pack, schema, instruction, extra, fps, guard):
        if schema is refinement.LocalDiscoveryResponse:
            failed.append(True)
            raise provider_failure()
        return base(store, plan, pack, schema, instruction, extra, fps, guard)
    with pytest.raises(TrackingFailure) as failure:
        scan.generate_chunk(store, plan, 'a' * 64, 0, 0, plan['source']['duration'],
                            lambda: None, acquire, release, request)
    assert failure.value.code == 'PROVIDER_RETRYABLE' and failed == [True]
    assert not locks['held']


@pytest.mark.parametrize('gateway', ['scan', 'legacy', 'evaluation'])
@pytest.mark.parametrize('failure_phase', ['countTokens', 'generateContent'])
def test_installed_sdk_quota_error_has_one_http_attempt_per_reserved_request(monkeypatch, gateway, failure_phase):
    import recommendation_evaluation as evaluation
    from test_recommendation_evaluation import candidate, plan as evaluation_plan
    paths = []
    def respond(request):
        paths.append(request.url.path)
        if failure_phase == 'generateContent' and request.url.path.endswith(':countTokens'):
            return httpx.Response(200, json={'totalTokens': 100})
        return httpx.Response(429, json={'error': {'code': 429, 'status': 'RESOURCE_EXHAUSTED', 'message': 'offline fixture'}})
    real_client = genai.Client
    def client(*, api_key, http_options):
        assert http_options.retry_options.attempts == 1 and http_options.api_version == 'v1'
        return real_client(api_key=api_key, vertexai=False, http_options=http_options.model_copy(update={
            'httpx_client': httpx.Client(transport=httpx.MockTransport(respond))}))
    monkeypatch.setattr(genai, 'Client', client)
    for module in (scan, model, evaluation):
        monkeypatch.setattr(module, 'gemini_settings', lambda: ('unit-key-only', 'unit-only'))
    store = MemoryStore()
    plan = {'id': 'unit-job', 'source': source(100), 'input': {'purpose': '관측한 사건', 'signals': ['visual']},
            'configuration': {**budget_config(), 'model': 'unit-only', 'maxCalls': 30}}
    pack = {'parts': [], 'evidence': [], 'observations': []}
    with pytest.raises(TrackingFailure) as failure:
        if gateway == 'scan':
            scan.request(store, plan, pack, scan.ScanResponse, 'original', {'scanRange': {'start': 0., 'end': 20.}}, 4, lambda: None)
        elif gateway == 'legacy':
            model.generate(store, plan, pack, 0, 100, lambda: None)
        else:
            plan['configuration']['evaluation'] = evaluation_plan()['configuration']['evaluation']
            evaluation.request_evaluation(store, plan, [candidate()], [], lambda: None)
    assert failure.value.code == ('EVALUATION_UNAVAILABLE' if gateway == 'evaluation' else 'PROVIDER_RETRYABLE')
    assert isinstance(failure.value.__cause__, errors.APIError) and failure.value.__cause__.code == 429
    expected = ['countTokens'] if failure_phase == 'countTokens' else ['countTokens', 'generateContent']
    assert [path.rsplit(':', 1)[1] for path in paths] == expected
    assert usage(store, plan['id'])['calls'] == len(expected)


def test_verification_rate_limit_retains_verified_candidate_and_stops(monkeypatch):
    _, store, plan, locks, acquire, release = scan_fixture(monkeypatch)
    attempts = []
    def request(store, plan, pack, schema, instruction, extra, fps, guard):
        if schema is scan.ScanResponse:
            left = extra['scanRange']['start']
            return schema(events=[observation_payload(pack, left + 1, left + 2)])
        if schema is scan.MatchResponse:
            return matched_response(scan, extra)
        attempts.append(True)
        if len(attempts) >= 2:
            raise provider_failure()
        return schema(matchesPurpose=True, event=event_payload(pack, *extra['eventRange'].values()))
    result = scan.generate_chunk(store, plan, 'a' * 64, 0, 0, plan['source']['duration'],
                                 lambda: None, acquire, release, request)
    assert result['rateLimited'] is True and result['stopReason'] == 'PROVIDER_RETRYABLE'
    assert len(result['candidates']) == 1 and attempts == [True, True]
    assert not locks['held']


def test_temporal_rate_limit_retains_verified_candidate_and_media(monkeypatch):
    import recommendation_refinement as refinement
    import recommendation_relations as relations
    from test_recommendation_e4_integration import e4_setup, model as temporal_model, run
    values = e4_setup(monkeypatch)
    base = temporal_model([])
    attempts = []
    def request(store, plan, pack, schema, instruction, extra, fps, guard, *, query=None):
        if schema is relations.TemporalContextResponse:
            attempts.append(True)
            if len(attempts) >= 2:
                raise provider_failure()
        response = base(store, plan, pack, schema, instruction, extra, fps, guard, query=query)
        if schema is refinement.LocalDiscoveryResponse:
            row = observation_payload(pack, 66., 68.)
            row['action'] = 'prepare'
            response.events.append(refinement.LocalObservation.model_validate(row))
        return response
    result = run(values, request)
    assert result['rateLimited'] is True and result['stopReason'] == 'PROVIDER_RETRYABLE'
    assert len(result['candidates']) == 1 and result['evaluationMedia'] and attempts == [True, True]


@pytest.mark.parametrize('stage', ['TemporalIntentResponse', 'ReferenceRankingResponse', 'LocalDiscoveryResponse',
                                  'ActionGateResponse', 'ContextResponse', 'TemporalContextResponse'])
def test_temporal_first_rate_limit_stops_all_later_stage_requests(monkeypatch, stage):
    from test_recommendation_e4_integration import e4_setup, model as temporal_model, run
    values = e4_setup(monkeypatch)
    base = temporal_model([])
    failed = []
    def request(store, plan, pack, schema, instruction, extra, fps, guard, *, query=None):
        assert not failed, 'A later provider request followed the first quota error'
        if schema.__name__ == stage:
            failed.append(schema.__name__)
            raise provider_failure()
        return base(store, plan, pack, schema, instruction, extra, fps, guard, query=query)
    result = run(values, request)
    assert failed == [stage] and result['rateLimited'] is True
    assert result['errorCode'] == 'PROVIDER_RETRYABLE' and result['candidates'] == []


def test_continuous_quota_stop_checkpoints_candidate_before_next_chunk_or_evaluation(monkeypatch):
    import recommendation_job as jobs
    from test_recommendation_evaluation import candidate, plan as evaluation_plan
    import uuid
    config = {**evaluation_plan()['configuration'], 'maxCalls': 100, 'maxCostUsd': 1,
              'deadlineSeconds': 100, 'coverage': {'version': 'continuous-facts-v3'}}
    monkeypatch.setattr(jobs, 'configuration', lambda: config)
    store, identity = MemoryStore(), str(uuid.uuid4())
    jobs.create_job(store, identity, source(600), {'purpose': '실제 검증한 사건', 'signals': ['visual']})
    expected = candidate('candidate-' + 'b' * 64, 160)
    calls = []
    def generate(*_):
        calls.append(True)
        return {'candidates': [expected], 'observations': [], 'evaluationMedia': [],
                'errorCode': 'PROVIDER_RETRYABLE', 'stopReason': 'PROVIDER_RETRYABLE', 'rateLimited': True}
    monkeypatch.setattr(jobs, 'generate_chunk', generate)
    monkeypatch.setattr(jobs, 'run_evaluation', lambda *_args, **_kwargs: pytest.fail('Quota stop reached evaluation'))
    status = jobs.run_job(store, identity)
    assert status['state'] == 'partial' and status['error']['code'] == 'PROVIDER_RETRYABLE' and status['resumeAllowed']
    checkpoint, _ = jobs.checkpoint_for(store, jobs.plan_for(store, identity))
    assert calls == [True] and len(checkpoint['manifest']) == 1
    public = jobs.read_result(store, identity)
    assert public['candidates'] == [expected] and public['evaluation']['state'] == 'unevaluated'
    assert all('rateLimited' not in entry for entry in checkpoint['manifest'])
    assert jobs.run_job(store, identity) == status and calls == [True]
    jobs.resume_job(store, identity)
    jobs.cancel_job(store, identity)
    assert jobs.run_job(store, identity)['state'] == 'cancelled' and calls == [True]


@pytest.mark.parametrize('cancel', [False, True])
def test_legacy_quota_stops_next_chunk_and_evaluation_with_cancel_priority(monkeypatch, cancel):
    import recommendation_job as jobs
    from test_recommendation_job import collect, recommend, initialize
    from test_recommendation_evaluation import plan as evaluation_plan
    config = {**evaluation_plan()['configuration'], 'maxCalls': 100, 'maxCostUsd': 1, 'deadlineSeconds': 100}
    monkeypatch.setattr(jobs, 'configuration', lambda: config)
    store = MemoryStore()
    identity = initialize(store, 625)
    starts = []
    def generate(store, plan, pack, start, end, guard):
        starts.append(start)
        if start:
            if cancel:
                jobs.cancel_job(store, identity)
            raise provider_failure()
        return recommend(store, plan, pack, start, end, guard)
    monkeypatch.setattr(jobs, 'run_evaluation', lambda *_args, **_kwargs: pytest.fail('Quota stop reached evaluation'))
    status = jobs.run_job(store, identity, collect=collect, recommend=generate)
    assert starts == [0, 300]
    if cancel:
        assert status['state'] == 'cancelled'
        assert jobs.run_job(store, identity) == status and starts == [0, 300]
    else:
        assert status['state'] == 'partial' and status['error']['code'] == 'PROVIDER_RETRYABLE' and status['resumeAllowed']
        checkpoint, _ = jobs.checkpoint_for(store, jobs.plan_for(store, identity))
        assert len(checkpoint['manifest']) == 2
        assert len(jobs.read_result(store, identity)['candidates']) == 1


def test_evaluation_quota_stops_batches_and_retains_previous_completed_ledger():
    import copy
    import recommendation_evaluation as evaluation
    from test_recommendation_evaluation import candidate, plan as evaluation_plan, response
    store, plan = MemoryStore(), evaluation_plan(target=12)
    plan['source'] = source(1000)
    items = [candidate(str(index), index * 60, 'unique_term_' + str(index)) for index in range(12)]
    calls, committed = [], []
    def request(store, plan, batch, pairs, guard):
        calls.append([item['id'] for item in batch])
        assert not pairs
        if len(calls) == 1:
            return evaluation.validate_response(response(batch, []), batch, [])
        identity = evaluation.evaluation_input(plan, 'a' * 64, items)[0]
        committed.append(copy.deepcopy(store.read_json(evaluation._path(plan, identity))))
        failure = provider_failure()
        failure.code = 'EVALUATION_UNAVAILABLE'
        raise failure
    evaluation.run_evaluation(store, plan, 'a' * 64, items, lambda: None, request)
    ordered = sorted(item['id'] for item in items)
    assert calls == [ordered[:5], ordered[5:10]]
    identity = evaluation.evaluation_input(plan, 'a' * 64, items)[0]
    assert store.read_json(evaluation._path(plan, identity)) == committed[0]
    _, public = evaluation.evaluated_result(store, plan, 'a' * 64, items)
    assert public['state'] == 'partial' and public['coverage']['evaluated'] == 5
