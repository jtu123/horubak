import pytest
from pydantic import ValidationError

from recommendation_contract import RecommendationInput
from recommendation_config import configuration
from recommendation_budget import reserve, settle, usage
from test_full_tracking_job import MemoryStore
from tracking_worker import TrackingFailure


def config():
    return {'maxCalls': 2, 'ownerDailyCalls': 3, 'serviceDailyCalls': 4,
            'maxInputTokens': 1000, 'maxOutputTokens': 100, 'maxCostUsd': 1,
            'ownerDailyCostUsd': 2, 'serviceDailyCostUsd': 3,
            'inputUsdPerMillion': 1, 'outputUsdPerMillion': 2}


def test_configuration_snapshots_prompt_and_evidence_policy(monkeypatch):
    environment = {
        'RECOMMENDATIONS_ENABLED': 'true', 'GEMINI_MODEL': 'test-only-model',
        'RECOMMENDATION_PROFILE_VERSION': 'test-profile', 'RECOMMENDATION_CAPABILITIES': 'images',
        'RECOMMENDATION_MAX_CALLS': '2', 'RECOMMENDATION_OWNER_DAILY_CALLS': '3',
        'RECOMMENDATION_SERVICE_DAILY_CALLS': '4', 'RECOMMENDATION_MAX_INPUT_TOKENS': '1000',
        'RECOMMENDATION_MAX_OUTPUT_TOKENS': '128', 'RECOMMENDATION_MAX_COST_USD': '1',
        'RECOMMENDATION_OWNER_DAILY_COST_USD': '2', 'RECOMMENDATION_SERVICE_DAILY_COST_USD': '3',
        'RECOMMENDATION_INPUT_USD_PER_MILLION': '1', 'RECOMMENDATION_OUTPUT_USD_PER_MILLION': '2',
    }
    for name, value in environment.items():
        monkeypatch.setenv(name, value)
    snapshot = configuration()
    assert snapshot['promptVersion'] == 'purpose-evidence-v2'
    assert snapshot['evidenceVersion'] == 'bounded-tracks-v1'
    assert snapshot['trackEvidenceLimit'] == 24


def test_purpose_and_visual_are_required():
    assert RecommendationInput(purpose='  핵심 장면  ', signals=[]).signals == ['speech', 'visual']
    assert RecommendationInput(purpose='핵심').targetCount == 5
    for kwargs in ({'purpose': ' '}, {'purpose': '장면', 'signals': ['speech']}, {'purpose': '장면', 'targetCount': 11}):
        with pytest.raises(ValidationError):
            RecommendationInput(**kwargs)


def test_unknown_request_is_spent_and_settle_is_idempotent():
    store = MemoryStore()
    identity = reserve(store, 'job', 'owner', config(), '2026-12-03')
    reserve(store, 'job', 'owner', config(), '2026-12-03')
    with pytest.raises(TrackingFailure, match='상한'):
        reserve(store, 'job', 'owner', config(), '2026-12-04')
    settle(store, 'job', identity, 500, 30)
    settle(store, 'job', identity, 500, 30)
    assert usage(store, 'job') == {'calls': 2, 'inputTokens': 500, 'outputTokens': 30, 'reservedUsd': .0024}


def test_daily_limits_survive_explicit_regeneration():
    store = MemoryStore()
    profile = {**config(), 'ownerDailyCalls': 1}
    reserve(store, 'one', 'owner', profile, '2026-12-03')
    with pytest.raises(TrackingFailure) as error:
        reserve(store, 'two', 'owner', profile, '2026-12-03')
    assert error.value.code == 'DAILY_BUDGET_EXHAUSTED'
    assert usage(store, 'two')['calls'] == 1
