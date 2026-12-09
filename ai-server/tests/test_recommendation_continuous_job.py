"""Opt-in generation and durable v1 publication; no live provider calls."""
import uuid

import pytest

import recommendation_config as config
import recommendation_job as jobs
from test_full_tracking_job import MemoryStore, source
from tracking_worker import TrackingFailure


@pytest.fixture
def operator_env(monkeypatch):
    values = {
        'RECOMMENDATIONS_ENABLED': 'true', 'GEMINI_MODEL': 'unit-test-model',
        'RECOMMENDATION_PROFILE_VERSION': 'test-finite-v1',
        'RECOMMENDATION_CAPABILITIES': 'images,audio,video',
        'RECOMMENDATION_MAX_CALLS': '100', 'RECOMMENDATION_OWNER_DAILY_CALLS': '200',
        'RECOMMENDATION_SERVICE_DAILY_CALLS': '200',
        'RECOMMENDATION_MAX_INPUT_TOKENS': '35000', 'RECOMMENDATION_MAX_OUTPUT_TOKENS': '3000',
        'RECOMMENDATION_MAX_COST_USD': '2', 'RECOMMENDATION_OWNER_DAILY_COST_USD': '4',
        'RECOMMENDATION_SERVICE_DAILY_COST_USD': '4',
        'RECOMMENDATION_INPUT_USD_PER_MILLION': '.30', 'RECOMMENDATION_OUTPUT_USD_PER_MILLION': '2.50',
    }
    for name, value in values.items():
        monkeypatch.setenv(name, value)
    for name in ('RECOMMENDATION_CONTINUOUS_EVENTS_ENABLED', 'RECOMMENDATION_REFINEMENT_ENABLED',
                 'RECOMMENDATION_THINKING_LEVEL', 'RECOMMENDATION_ANALYSIS_RANGE_ENABLED'):
        monkeypatch.delenv(name, raising=False)
    return values


def test_legacy_video_configuration_stays_opt_in(operator_env, monkeypatch):
    old = config.configuration()
    assert old['promptVersion'] == 'purpose-evidence-v2'
    assert 'coverage' not in old and 'refinementPolicy' not in old
    monkeypatch.setenv('RECOMMENDATION_CONTINUOUS_EVENTS_ENABLED', 'true')
    new = config.configuration()
    assert new['coverage']['windowSeconds'] == 20
    assert new['coverage']['strideSeconds'] == 15
    assert new['promptVersion'] == 'neutral-source-events-v5'
    assert 'evaluation' not in new and 'refinementPolicy' not in new
    assert new['maxCostUsd'] == old['maxCostUsd']


def test_new_generation_requires_video_capability(operator_env, monkeypatch):
    monkeypatch.setenv('RECOMMENDATION_CONTINUOUS_EVENTS_ENABLED', 'true')
    monkeypatch.setenv('RECOMMENDATION_CAPABILITIES', 'images')
    with pytest.raises(TrackingFailure) as failure:
        config.configuration()
    assert failure.value.code == 'RECOMMENDATION_NOT_CONFIGURED'


def test_refinement_requires_continuous_policy(operator_env, monkeypatch):
    monkeypatch.setenv('RECOMMENDATION_REFINEMENT_ENABLED', 'true')
    with pytest.raises(TrackingFailure) as failure:
        config.configuration()
    assert failure.value.code == 'RECOMMENDATION_NOT_CONFIGURED'


@pytest.fixture
def continuous(operator_env, monkeypatch):
    monkeypatch.setenv('RECOMMENDATION_CONTINUOUS_EVENTS_ENABLED', 'true')
    monkeypatch.setenv('RECOMMENDATION_REFINEMENT_ENABLED', 'true')
    return config.configuration()


def test_policy_identity_is_frozen_in_new_plan(continuous):
    store = MemoryStore()
    identity = str(uuid.uuid4())
    jobs.create_job(store, identity, source(262.757007), {'purpose': '실제 경기의 득점', 'targetCount': 5})
    plan = jobs.plan_for(store, identity)
    assert plan['configuration']['coverage'] == continuous['coverage']
    assert plan['configuration']['refinementPolicy'] == continuous['refinementPolicy']
    assert 'evaluation' not in plan['configuration']


@pytest.mark.parametrize('error_code', [None, 'MODEL_RESPONSE_INVALID', 'BUDGET_EXHAUSTED'])
def test_continuous_job_publishes_v1_and_preserves_incomplete_ranges(continuous, monkeypatch, error_code):
    store = MemoryStore()
    identity = str(uuid.uuid4())
    jobs.create_job(store, identity, source(262.757007), {'purpose': '주요 사건', 'targetCount': 5})
    calls = []

    def generate(store, plan, checksum, index, start, end, guard, acquire, release):
        calls.append((start, end))
        guard()
        return {'candidates': [], 'observations': [], 'errorCode': error_code,
                'stopReason': error_code if error_code == 'BUDGET_EXHAUSTED' else None}

    monkeypatch.setattr(jobs, 'generate_chunk', generate, raising=False)
    result = jobs.run_job(store, identity,
                          collect=lambda *args: pytest.fail('Central sampling must not handle continuous policy'),
                          recommend=lambda *args: pytest.fail('Legacy generator must not handle continuous policy'))
    assert calls == [(0, 262.757007)]
    assert result['state'] == ('completed' if error_code is None else 'partial')
    assert result['completedChunks'] == (1 if error_code is None else 0)
    assert result['analyzedRanges'] == ([{'start': 0, 'end': 262.757007}] if error_code is None else [])
    content = jobs.read_result(store, identity)
    # The original public result is implicit v1; only SFR-008 adds a version tag.
    assert 'schemaVersion' not in content
    assert 'evaluation' not in content


def test_disabling_new_policy_refuses_execution_before_model_call(continuous, monkeypatch):
    store = MemoryStore()
    identity = str(uuid.uuid4())
    jobs.create_job(store, identity, source(262.757007), {'purpose': '주요 사건'})
    monkeypatch.delenv('RECOMMENDATION_CONTINUOUS_EVENTS_ENABLED')
    monkeypatch.delenv('RECOMMENDATION_REFINEMENT_ENABLED')
    status = jobs.run_job(store, identity, collect=lambda *args: pytest.fail('Unsupported policy reached media'))
    assert status['state'] == 'failed' and status['error']['code'] == 'CONFIG_CHANGED'
    assert not status['resumeAllowed']
    assert jobs.job_status(store, identity)['usage']['calls'] == 0


def test_published_legacy_result_remains_immutable_when_continuous_is_enabled(operator_env, monkeypatch):
    from test_recommendation_job import collect, recommend

    store = MemoryStore()
    identity = str(uuid.uuid4())
    jobs.create_job(store, identity, source(100), {'purpose': '기존 결과'})
    jobs.run_job(store, identity, collect=collect, recommend=recommend)
    before = jobs.read_result(store, identity, 1)
    original_plan = jobs.plan_for(store, identity)
    monkeypatch.setenv('RECOMMENDATION_CONTINUOUS_EVENTS_ENABLED', 'true')
    monkeypatch.setenv('RECOMMENDATION_REFINEMENT_ENABLED', 'true')
    assert jobs.read_result(store, identity, 1) == before
    assert jobs.plan_for(store, identity) == original_plan
    assert 'coverage' not in original_plan['configuration']


@pytest.mark.parametrize('selected', [None, {'startSeconds': 150, 'endSeconds': 200}])
@pytest.mark.parametrize('budget_code', ['BUDGET_EXHAUSTED', 'INPUT_TOKEN_LIMIT'])
def test_late_budget_stop_retains_verified_candidate_as_partial(continuous, monkeypatch, selected, budget_code):
    monkeypatch.setenv('RECOMMENDATION_ANALYSIS_RANGE_ENABLED', 'true')
    store = MemoryStore()
    identity = str(uuid.uuid4())
    request = {'purpose': '실제 검증된 사건'}
    if selected is not None:
        request['analysisRange'] = selected
    jobs.create_job(store, identity, source(262.757007), request)
    candidate = {'id': 'candidate-' + 'a' * 64, 'startSeconds': 150, 'endSeconds': 180,
                 'title': '고정 응답 검증 후보', 'summary': '시험용 원본 근거', 'reason': '시험용 원본 근거',
                 'evidence': [{'id': 'video-test', 'kind': 'scene', 'start': 150, 'end': 180,
                               'description': '고정된 검증 응답 근거'}], 'warnings': []}

    def generate(*args):
        return {'candidates': [candidate], 'observations': [],
                'errorCode': budget_code, 'stopReason': budget_code}

    monkeypatch.setattr(jobs, 'generate_chunk', generate)
    result = jobs.run_job(store, identity)
    assert result['state'] == 'partial'
    assert result['candidateCount'] == result['resultVersion'] == 1
    assert result['completedChunks'] == 0 and result['analyzedRanges'] == []
    assert result['failedRanges'][0]['code'] == budget_code
    assert jobs.read_result(store, identity)['candidates'][0]['id'] == candidate['id']
