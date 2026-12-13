import copy
import uuid

import pytest

import recommendation_dispatch as dispatch
import recommendation_job as jobs
from recommendation_config import compatible_configuration, configuration
from test_full_tracking_job import MemoryStore, source
from test_recommendation_job import collect, recommend
from tracking_worker import TrackingFailure


@pytest.fixture
def current(monkeypatch):
    values = {
        'RECOMMENDATIONS_ENABLED': 'true', 'GEMINI_MODEL': 'test-model',
        'RECOMMENDATION_PROFILE_VERSION': 'same-operator-profile', 'RECOMMENDATION_CAPABILITIES': 'images,video',
        'RECOMMENDATION_MAX_CALLS': '50', 'RECOMMENDATION_OWNER_DAILY_CALLS': '100',
        'RECOMMENDATION_SERVICE_DAILY_CALLS': '200', 'RECOMMENDATION_MAX_INPUT_TOKENS': '1000',
        'RECOMMENDATION_MAX_OUTPUT_TOKENS': '128', 'RECOMMENDATION_MAX_COST_USD': '1',
        'RECOMMENDATION_OWNER_DAILY_COST_USD': '2', 'RECOMMENDATION_SERVICE_DAILY_COST_USD': '3',
        'RECOMMENDATION_INPUT_USD_PER_MILLION': '1', 'RECOMMENDATION_OUTPUT_USD_PER_MILLION': '2',
        'RECOMMENDATION_CONTINUOUS_EVENTS_ENABLED': 'true',
        'RECOMMENDATION_REFINEMENT_ENABLED': 'true',
    }
    for name, value in values.items():
        monkeypatch.setenv(name, value)
    monkeypatch.delenv('RECOMMENDATION_EVALUATION_ENABLED', raising=False)
    monkeypatch.delenv('RECOMMENDATION_THINKING_LEVEL', raising=False)
    monkeypatch.delenv('RECOMMENDATION_QUEUE_NAMESPACE', raising=False)
    return configuration()


def legacy(current, bounded=False):
    saved = {name: value for name, value in current.items()
             if name not in {'coverage', 'thinkingLevel', 'evaluation', 'evidenceVersion', 'trackEvidenceLimit',
                             'verificationPolicyVersion', 'refinementPolicy'}}
    saved['promptVersion'] = 'purpose-evidence-v2'
    if bounded:
        saved.update(evidenceVersion='bounded-tracks-v1', trackEvidenceLimit=24)
    return saved


@pytest.mark.parametrize('bounded', [False, True])
def test_known_legacy_profiles_keep_their_original_snapshot(current, bounded):
    saved = legacy(current, bounded)
    original = copy.deepcopy(saved)
    assert compatible_configuration(saved, current)
    assert saved == original
    assert compatible_configuration(current, current)


@pytest.mark.parametrize('name,value', [
    ('model', 'changed-model'), ('profileVersion', 'changed-profile'), ('maxCalls', 51),
    ('maxCalls', True), ('maxCostUsd', float('inf')), ('ownerDailyCostUsd', 0),
    ('inputUsdPerMillion', 2), ('chunkSeconds', 600), ('promptVersion', 'unsupported'),
    ('trackEvidenceLimit', 25), ('unexpected', True),
])
def test_legacy_compatibility_does_not_bypass_current_policy(current, name, value):
    saved = legacy(current, True)
    saved[name] = value
    assert not compatible_configuration(saved, current)


def test_numeric_booleans_are_not_an_exact_configuration(current):
    current['maxCalls'] = 1
    saved = {**current, 'maxCalls': True}
    assert not compatible_configuration(saved, current)


@pytest.mark.parametrize('previous', ['video-v4', 'evaluation-without-provider-version', 'verification-without-policy-version', 'without-refinement-policy', 'refinement-v1'])
def test_compact_provider_policy_rejects_old_queued_execution_before_any_collection(current, monkeypatch, previous):
    monkeypatch.setenv('RECOMMENDATION_EVALUATION_ENABLED', 'true')
    monkeypatch.setenv('RECOMMENDATION_EVALUATION_MAX_CALLS', '4')
    current = configuration()
    assert current['promptVersion'] == 'neutral-source-events-v5'
    assert current['evaluation']['providerSchemaVersion'] == 'compact-rules-v1'
    assert current['evaluation']['mediaProjectionVersion'] == 'continuous-cover-v1'
    saved = copy.deepcopy(current)
    if previous == 'video-v4':
        saved['promptVersion'] = 'neutral-source-events-v4'
    elif previous == 'evaluation-without-provider-version':
        saved['evaluation'].pop('providerSchemaVersion')
    elif previous == 'verification-without-policy-version':
        saved.pop('verificationPolicyVersion')
    elif previous == 'without-refinement-policy':
        saved.pop('refinementPolicy')
    else:
        saved['refinementPolicy']['version'] = 'fresh-local-v1'
        saved['refinementPolicy'].pop('actionGateVersion')
    store, identity = MemoryStore(), str(uuid.uuid4())
    monkeypatch.setattr(jobs, 'configuration', lambda: saved)
    jobs.create_job(store, identity, source(60), {'purpose': '관측', 'signals': ['visual']})
    original = jobs.plan_for(store, identity)
    monkeypatch.setattr(jobs, 'configuration', lambda: current)
    def forbidden(*args, **kwargs):
        raise AssertionError('Changed provider grammar reached collection or model execution')
    monkeypatch.setattr(jobs, 'generate_chunk', forbidden)
    result = jobs.run_job(store, identity, collect=forbidden, recommend=forbidden)
    assert result['state'] == 'failed' and result['error']['code'] == 'CONFIG_CHANGED'
    assert not result['resumeAllowed']
    assert jobs.plan_for(store, identity) == original
    assert not any(key.endswith('/budget.json') for key in store.objects)


def test_new_provider_policy_separates_source_cache_but_keeps_old_published_result_bytes(current, monkeypatch):
    from full_tracking_job import digest
    from recommendation_scan import source_fingerprint
    saved = {**current, 'promptVersion': 'neutral-source-events-v4'}
    store, identity = MemoryStore(), str(uuid.uuid4())
    monkeypatch.setattr(jobs, 'configuration', lambda: saved)
    jobs.create_job(store, identity, source(60), {'purpose': '관측', 'signals': ['visual']})
    original_plan = jobs.plan_for(store, identity)
    old_fingerprint = source_fingerprint(original_plan, 'a' * 64)
    def generated(store, plan, source_sha, index, start, end, guard, acquire, release):
        pack = collect(store, plan['source'], start, end, plan['configuration'], guard)
        return {'candidates': recommend(store, plan, pack, start, end, guard), 'observations': pack['observations'],
                'evaluationMedia': [], 'errorCode': None, 'stopReason': None}
    monkeypatch.setattr(jobs, 'generate_chunk', generated)
    assert jobs.run_job(store, identity)['state'] == 'completed'
    snapshot = jobs.read_result(store, identity, 1)
    envelope, version = store.read_json(jobs.key(identity, 'results/1.json'))
    adoption_snapshot_hash = digest(snapshot['candidates'][0])
    monkeypatch.setattr(jobs, 'configuration', lambda: current)
    new_plan = {**original_plan, 'configuration': current}
    assert source_fingerprint(new_plan, 'a' * 64) != old_fingerprint
    assert source_fingerprint(original_plan, 'a' * 64) == old_fingerprint
    assert jobs.read_result(store, identity, 1) == snapshot
    assert store.read_json(jobs.key(identity, 'results/1.json')) == (envelope, version)
    assert digest(jobs.read_result(store, identity, 1)['candidates'][0]) == adoption_snapshot_hash


@pytest.mark.parametrize('bounded', [False, True])
def test_queued_legacy_job_executes_legacy_path_without_rewriting_plan(current, monkeypatch, bounded):
    store = MemoryStore()
    saved = legacy(current, bounded)
    monkeypatch.setattr(jobs, 'configuration', lambda: saved)
    identity = str(uuid.uuid4())
    jobs.create_job(store, identity, source(60), {'purpose': '관측', 'signals': ['visual']})
    original = jobs.plan_for(store, identity)
    monkeypatch.setattr(jobs, 'configuration', lambda: current)
    result = jobs.run_job(store, identity, collect=collect, recommend=recommend)
    assert result['state'] == 'completed'
    assert result['resultVersion'] == 1
    assert jobs.plan_for(store, identity) == original
    assert jobs.read_result(store, identity)['inputHash'] == original['inputHash']


@pytest.mark.parametrize('first_state', ['queued', 'cancelling'])
@pytest.mark.parametrize('previous_policy', ['unknown', 'video-v5-without-verification-policy'])
def test_unsupported_current_is_terminal_and_does_not_poison_following_job(current, monkeypatch, first_state, previous_policy):
    store = MemoryStore()
    unsupported = ({**legacy(current), 'promptVersion': 'unsupported'} if previous_policy == 'unknown'
                   else {name: value for name, value in current.items() if name != 'verificationPolicyVersion'})
    monkeypatch.setattr(jobs, 'configuration', lambda: unsupported)
    first = str(uuid.uuid4())
    jobs.create_job(store, first, source(60), {'purpose': '이전 작업', 'signals': ['visual']})
    runner = dispatch.enqueue(store, first)
    if first_state == 'cancelling':
        assert dispatch.next_job(store, runner) == first
        jobs.update_state(store, first, {'state': 'running'})
        assert jobs.cancel_job(store, first)['state'] == 'cancelling'
    monkeypatch.setattr(jobs, 'configuration', lambda: legacy(current))
    second = str(uuid.uuid4())
    jobs.create_job(store, second, source(60), {'purpose': '다음 작업', 'signals': ['visual']})
    dispatch.enqueue(store, second)
    monkeypatch.setattr(jobs, 'configuration', lambda: current)
    called = []
    requested = []
    def analyze(store, identity, external_guard):
        def observed_collect(*args):
            called.append(identity)
            return collect(*args)
        def observed_recommend(*args):
            requested.append(identity)
            return recommend(*args)
        return jobs.run_job(store, identity, external_guard=external_guard,
                            collect=observed_collect, recommend=observed_recommend)
    dispatch.run_pending(store, runner, analyze=analyze)
    failed = jobs.job_status(store, first)
    assert failed['state'] == ('cancelled' if first_state == 'cancelling' else 'failed')
    if first_state == 'cancelling':
        assert failed['error'] is None
    else:
        assert failed['error']['code'] == 'CONFIG_CHANGED'
    assert not failed['resumeAllowed']
    assert jobs.job_status(store, second)['state'] == 'completed'
    assert called == [second]
    assert requested == [second]
    queue, _ = store.read_json(dispatch.QUEUE_KEY)
    assert queue['current'] is None and queue['pending'] == []


def test_resume_status_matches_legacy_runtime_compatibility(current, monkeypatch):
    store = MemoryStore()
    monkeypatch.setattr(jobs, 'configuration', lambda: legacy(current))
    identity = str(uuid.uuid4())
    jobs.create_job(store, identity, source(60), {'purpose': '관측', 'signals': ['visual']})
    jobs.cancel_job(store, identity)
    monkeypatch.setattr(jobs, 'configuration', lambda: current)
    assert jobs.job_status(store, identity)['resumeAllowed']
    assert jobs.resume_job(store, identity)['state'] == 'queued'
    jobs.cancel_job(store, identity)
    monkeypatch.setattr(jobs, 'configuration', lambda: {**current, 'model': 'changed-model'})
    assert not jobs.job_status(store, identity)['resumeAllowed']
    with pytest.raises(ValueError):
        jobs.resume_job(store, identity)
    monkeypatch.setattr(jobs, 'configuration', lambda: (_ for _ in ()).throw(TrackingFailure('RECOMMENDATION_DISABLED', 'off')))
    assert not jobs.job_status(store, identity)['resumeAllowed']


@pytest.mark.parametrize('failures, expected', [(1, 'completed'), (2, 'partial')])
def test_invalid_model_output_is_retried_once_with_the_same_evidence(current, monkeypatch, failures, expected):
    store = MemoryStore()
    saved = legacy(current)
    monkeypatch.setattr(jobs, 'configuration', lambda: saved)
    identity = str(uuid.uuid4())
    jobs.create_job(store, identity, source(60), {'purpose': '관측', 'signals': ['visual']})
    calls = []

    def flaky(*args):
        calls.append(args)
        if len(calls) <= failures:
            raise TrackingFailure('MODEL_RESPONSE_INVALID', '규칙을 어긴 후보')
        return recommend(*args)

    result = jobs.run_job(store, identity, collect=collect, recommend=flaky)
    assert len(calls) == 2, '같은 구간은 최대 한 번만 다시 묻는다'
    assert result['state'] == expected
