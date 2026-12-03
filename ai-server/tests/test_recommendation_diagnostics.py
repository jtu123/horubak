import json
import hashlib

import pytest
from pydantic import BaseModel, ValidationError

from full_tracking_job import digest
from recommendation_diagnostics import MAX_RAW_BYTES, record_failure
from test_full_tracking_job import MemoryStore, source
from tracking_worker import TrackingFailure


def snapshot():
    return {'id': 'private-job', 'inputHash': 'a' * 64, 'source': source(60),
            'configuration': {'maxCalls': 3, 'model': 'offline-model'}}


def test_private_failure_diagnostic_is_scoped_hashed_and_bounded_by_call_slots(monkeypatch):
    store, plan = MemoryStore(), snapshot()
    for call in range(1, 8):
        store.write_json(f'recommendation-jobs/{plan["id"]}/budget.json', {'calls': call})
        record_failure(store, plan, 'discovery.schema', ValueError('invalid event'), raw_response='{"events":[]}')
    paths = [key for key in store.objects if '/diagnostics/' in key]
    assert len(paths) == plan['configuration']['maxCalls']
    for path in paths:
        record, _ = store.read_json(path)
        assert record['sha256'] == digest(record['diagnostic'])
        assert record['diagnostic']['jobId'] == plan['id'] and record['diagnostic']['inputHash'] == plan['inputHash']
        assert 'completed' not in record['diagnostic']
        assert record['diagnostic']['rawResponse'] == '{"events": []}'


def test_failure_chain_and_raw_json_redact_credentials_headers_urls_and_media(monkeypatch):
    store, plan = MemoryStore(), snapshot()
    key, token = 'private-api-key-fixture-12345', 'private-oauth-token-fixture-98765'
    monkeypatch.setenv('GEMINI_API_KEY', key)
    monkeypatch.setenv('T10_GCS_ACCESS_TOKEN', token)
    cause = ValueError('Invalid event ' + key + ' https://example.invalid/private Bearer ' + token)
    error = TrackingFailure('MODEL_RESPONSE_INVALID', '제공자 응답 확인 실패')
    error.__cause__ = cause
    raw = json.dumps({'events': [], 'apiKey': key, 'authorization': token,
                      'inlineData': {'data': 'A' * 5000}, 'note': 'B' * 5000})
    path = record_failure(store, plan, 'verification.schema', error, raw_response=raw)
    record, _ = store.read_json(path)
    encoded = json.dumps(record, ensure_ascii=False)
    assert key not in encoded and token not in encoded
    assert 'https://example.invalid' not in encoded and 'A' * 256 not in encoded and 'B' * 256 not in encoded
    assert [row['type'] for row in record['diagnostic']['errors']] == ['TrackingFailure', 'ValueError']


def test_raw_model_text_is_utf8_bounded_and_storage_failure_preserves_original_error():
    store, plan = MemoryStore(), snapshot()
    path = record_failure(store, plan, 'discovery.schema', ValueError('bad JSON'), raw_response='가' * (MAX_RAW_BYTES + 1))
    value, _ = store.read_json(path)
    assert len(value['diagnostic']['rawResponse'].encode('utf-8')) <= MAX_RAW_BYTES
    assert value['diagnostic']['rawResponseTruncated']
    class BrokenStore:
        def read_json(self, *_):
            raise RuntimeError('storage unavailable')
    assert record_failure(BrokenStore(), plan, 'evaluation.batch', ValueError('original')) is None


@pytest.mark.parametrize('raw', [
    '{"token":"inert-fixture-credential",',
    '{"nested":{"password":"inert-fixture-credential"},',
    r'{"nested":{"to\u006ben":"inert-fixture-credential"},',
    '{"headers":{"Authorization":"inert-fixture-credential"},',
    '{"inlineData":{"data":"inert-fixture-credential"},',
])
def test_malformed_json_keeps_hash_and_parse_location_without_payload_preview(raw):
    store, plan = MemoryStore(), snapshot()
    path = record_failure(store, plan, 'evaluation.parse', ValueError('bad JSON'), raw_response=raw)
    record, _ = store.read_json(path)
    diagnostic = record['diagnostic']
    assert 'inert-fixture-credential' not in json.dumps(record)
    assert diagnostic['rawResponse'] == '[invalid JSON omitted]'
    assert diagnostic['rawResponseSha256'] == hashlib.sha256(raw.encode()).hexdigest()
    assert diagnostic['rawResponseParseError']['type'] == 'JSONDecodeError'
    assert diagnostic['rawResponseParseError']['position'] > 0
    assert record['sha256'] == digest(diagnostic)


@pytest.mark.parametrize('fragment', [
    '{"token":"inert-fixture-credential",',
    r'{"to\u006ben":"inert-fixture-credential",',
    "'PASSWORD' = 'inert-fixture-credential'",
    'headers: inert-fixture-credential',
    'credentials = inert-fixture-credential',
])
def test_exception_text_cannot_retain_sensitive_field_fragments(fragment):
    store, plan = MemoryStore(), snapshot()
    path = record_failure(store, plan, 'evaluation.parse', ValueError('invalid response ' + fragment),
                          raw_response='{"candidateId":"candidate-safe","evidenceIds":["video-safe"]}')
    record, _ = store.read_json(path)
    assert 'inert-fixture-credential' not in json.dumps(record)
    parsed = json.loads(record['diagnostic']['rawResponse'])
    assert parsed == {'candidateId': 'candidate-safe', 'evidenceIds': ['video-safe']}


def test_structured_validation_error_keeps_type_without_echoing_unlabelled_input():
    class Response(BaseModel):
        count: int
    with pytest.raises(ValidationError) as failure:
        Response.model_validate({'count': 'inert-fixture-credential'})
    store, plan = MemoryStore(), snapshot()
    path = record_failure(store, plan, 'evaluation.schema', failure.value)
    record, _ = store.read_json(path)
    assert 'inert-fixture-credential' not in json.dumps(record)
    assert record['diagnostic']['errors'][0]['type'] == 'ValidationError'
    assert 'int_parsing' in record['diagnostic']['errors'][0]['message']


def test_valid_json_retains_evidence_identifiers_while_redacting_nested_sensitive_values():
    store, plan = MemoryStore(), snapshot()
    raw = ('{"candidateId":"candidate-safe","evidenceIds":["video-safe"],'
           '"nested":{"credentials":"inert-fixture-credential",'
           '"\\u0074oken":"inert-fixture-credential"},'
           '"note":"token = inert-fixture-credential"}')
    path = record_failure(store, plan, 'evaluation.schema', ValueError('invalid references'), raw_response=raw)
    record, _ = store.read_json(path)
    assert 'inert-fixture-credential' not in json.dumps(record)
    parsed = json.loads(record['diagnostic']['rawResponse'])
    assert parsed['candidateId'] == 'candidate-safe' and parsed['evidenceIds'] == ['video-safe']
    assert parsed['nested'] == {'credentials': '[redacted]', 'token': '[redacted]'}


@pytest.mark.parametrize('raw', ['"inert-fixture-credential"', '["inert-fixture-credential"]'])
def test_non_object_json_retains_only_response_type_and_hash(raw):
    store, plan = MemoryStore(), snapshot()
    path = record_failure(store, plan, 'evaluation.schema', ValueError('response object required'), raw_response=raw)
    record, _ = store.read_json(path)
    assert 'inert-fixture-credential' not in json.dumps(record)
    assert record['diagnostic']['rawResponse'] == '[non-object JSON omitted]'
    assert record['diagnostic']['rawResponseJsonType'] in {'str', 'list'}


def test_oversized_json_retains_hash_without_parsing_or_previewing_payload():
    store, plan = MemoryStore(), snapshot()
    raw = json.dumps({'candidateId': 'candidate-safe', 'note': 'inert-fixture-credential ' * MAX_RAW_BYTES})
    path = record_failure(store, plan, 'evaluation.schema', ValueError('oversized response'), raw_response=raw)
    record, _ = store.read_json(path)
    assert 'inert-fixture-credential' not in json.dumps(record)
    assert record['diagnostic']['rawResponse'] == '[oversized response omitted]'
    assert record['diagnostic']['rawResponseSha256'] == hashlib.sha256(raw.encode()).hexdigest()
    assert record['diagnostic']['rawResponseTruncated']
