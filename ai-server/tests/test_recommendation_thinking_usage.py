"""Provider wire usage must retain thinking tokens and conservative reservations."""
import json

from google.genai import types
from pydantic import ValidationError
import pytest

import recommendation_model as model
import recommendation_scan as scan
from recommendation_budget import reserve, usage
from test_full_tracking_job import MemoryStore
from test_recommendation_contract import config
from test_recommendation_model import proposal
from test_recommendation_sdk import sdk_fixture
from tracking_worker import TrackingFailure


def thinking_sdk_fixture(monkeypatch, path, metadata, *, response_bytes=None):
    store, plan, pack, requests = sdk_fixture(
        monkeypatch, usage_metadata=metadata,
        response_payload={'events': []} if path == 'continuous' else None,
        response_bytes=response_bytes)
    plan['inputHash'] = 'a' * 64
    monkeypatch.setattr(scan, 'gemini_settings', model.gemini_settings)

    def generate():
        if path == 'continuous':
            result = scan.request(store, plan, pack, scan.ScanResponse, scan.SCAN_INSTRUCTION,
                                  {'scanRange': {'start': 0, 'end': 100}}, 4, lambda: None)
            assert result.events == []
        else:
            assert len(model.generate(store, plan, pack, 0, 100, lambda: None)) == 1
    return store, plan, requests, generate


def assert_reserved_operations(store, plan, requests, input_tokens, output_tokens, status):
    assert [path.rsplit(':', 1)[1] for path, _ in requests] == ['countTokens', 'generateContent']
    expected = {'calls': 2, 'inputTokens': input_tokens, 'outputTokens': output_tokens, 'reservedUsd': .0024}
    assert usage(store, plan['id']) == expected
    ledger, _ = store.read_json(f'recommendation-jobs/{plan["id"]}/budget.json')
    entries = list(ledger['reservations'].values())
    assert len(entries) == 2
    assert entries[0] == {'cost': .0012, 'status': 'unknown'}
    assert entries[1] == ({'cost': .0012, 'status': 'settled',
                           'inputTokens': input_tokens, 'outputTokens': output_tokens}
                          if status == 'settled' else {'cost': .0012, 'status': 'unknown'})
    daily_keys = [key for key in store.objects if key.startswith('recommendation-budgets/')]
    assert len(daily_keys) == 1
    daily, _ = store.read_json(daily_keys[0])
    assert daily == {'calls': 2, 'cost': .0024, 'owners': {'owner': {'calls': 2, 'cost': .0024}}}
    # Settling known usage does not refund an operation or release reserved cost.
    with pytest.raises(TrackingFailure) as error:
        reserve(store, plan['id'], 'owner', plan['configuration'])
    assert error.value.code == 'BUDGET_EXHAUSTED'
    assert usage(store, plan['id']) == expected
    assert len(requests) == 2


@pytest.mark.parametrize('path', ['legacy', 'continuous'])
@pytest.mark.parametrize('thoughts,output_tokens', [
    pytest.param({'thoughtsTokenCount': 7}, 10, id='thinking-plus-candidates'),
    pytest.param({'thoughtsTokenCount': None}, 3, id='null-thinking'),
    pytest.param({}, 3, id='omitted-thinking'),
])
def test_installed_sdk_settles_candidates_and_optional_thinking_tokens(monkeypatch, path, thoughts, output_tokens):
    store, plan, requests, generate = thinking_sdk_fixture(
        monkeypatch, path, {'promptTokenCount': 100, 'candidatesTokenCount': 3, **thoughts})
    generate()
    assert_reserved_operations(store, plan, requests, 100, output_tokens, 'settled')


@pytest.mark.parametrize('path', ['legacy', 'continuous'])
@pytest.mark.parametrize('metadata', [
    pytest.param({'promptTokenCount': 100, 'candidatesTokenCount': 3, 'thoughtsTokenCount': -1}, id='negative-thinking'),
    pytest.param({'promptTokenCount': 100, 'thoughtsTokenCount': 7}, id='missing-candidates'),
    pytest.param({'candidatesTokenCount': 3, 'thoughtsTokenCount': 7}, id='missing-prompt'),
    pytest.param({}, id='missing-usage-counts'),
])
def test_incomplete_or_negative_sdk_usage_retains_unknown_reservation(monkeypatch, path, metadata):
    store, plan, requests, generate = thinking_sdk_fixture(monkeypatch, path, metadata)
    generate()
    assert_reserved_operations(store, plan, requests, 0, 0, 'unknown')


@pytest.mark.parametrize('path', ['legacy', 'continuous'])
@pytest.mark.parametrize('thoughts,error_type', [
    pytest.param(1.5, 'int_from_float', id='fractional'),
    pytest.param(float('inf'), 'finite_number', id='overflow'),
])
def test_sdk_rejected_noninteger_usage_keeps_both_operations_reserved(monkeypatch, path, thoughts, error_type):
    payload = {'events': []} if path == 'continuous' else {'candidates': [proposal()]}
    wire = json.dumps({
        'candidates': [{'content': {'role': 'model', 'parts': [{'text': json.dumps(payload)}]}, 'finishReason': 'STOP'}],
        'usageMetadata': {'promptTokenCount': 100, 'candidatesTokenCount': 3, 'thoughtsTokenCount': thoughts},
    }).replace('Infinity', '1e309').encode()
    # 1e309 is valid JSON syntax; the SDK rejects its nonfinite parsed value.
    store, plan, requests, generate = thinking_sdk_fixture(monkeypatch, path, None, response_bytes=wire)
    with pytest.raises(TrackingFailure) as error:
        generate()
    assert error.value.code == 'MODEL_RESPONSE_INVALID'
    cause = error.value.__cause__
    assert isinstance(cause, ValidationError)
    assert [(item['loc'], item['type']) for item in cause.errors()] == [
        (('usage_metadata', 'thoughtsTokenCount'), error_type)]
    assert_reserved_operations(store, plan, requests, 0, 0, 'unknown')


@pytest.mark.parametrize('path', ['legacy', 'continuous'])
@pytest.mark.parametrize('thoughts,output_tokens', [
    pytest.param(True, 4, id='bool-normalized-to-one'),
    pytest.param(7.0, 10, id='integral-float-normalized'),
    pytest.param(10 ** 400, 10 ** 400 + 3, id='large-integer-remains-exact'),
])
def test_sdk_normalized_usage_is_counted_without_releasing_reservations(monkeypatch, path, thoughts, output_tokens):
    # The installed SDK coerces bool/integral-float to int before app settlement.
    # Python's large integers do not overflow; no finite reservation is refunded.
    store, plan, requests, generate = thinking_sdk_fixture(
        monkeypatch, path, {'promptTokenCount': 100, 'candidatesTokenCount': 3, 'thoughtsTokenCount': thoughts})
    generate()
    assert_reserved_operations(store, plan, requests, 100, output_tokens, 'settled')


@pytest.mark.parametrize('thoughts', [-1, True, 1.5, float('inf')], ids=['negative', 'bool', 'fractional', 'infinity'])
def test_unvalidated_sdk_object_cannot_settle_invalid_thinking_usage(thoughts):
    # model_construct deliberately bypasses SDK validation. This is a defensive
    # object-boundary check, not a claim that normal wire decoding yields bool.
    metadata = types.GenerateContentResponseUsageMetadata.model_construct(
        prompt_token_count=100, candidates_token_count=3, thoughts_token_count=thoughts)
    assert type(metadata.thoughts_token_count) is type(thoughts)
    store = MemoryStore()
    reservation = reserve(store, 'job', 'owner', config())
    model._settle_usage(store, 'job', reservation, metadata)
    assert usage(store, 'job') == {'calls': 1, 'inputTokens': 0, 'outputTokens': 0, 'reservedUsd': .0012}
    ledger, _ = store.read_json('recommendation-jobs/job/budget.json')
    assert ledger['reservations'][reservation] == {'cost': .0012, 'status': 'unknown'}
