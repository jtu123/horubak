"""Exercise the installed SDK request conversion; the transport never leaves this process."""
import json
from types import SimpleNamespace

from google import genai
import httpx
import pytest

import recommendation_model as model
from recommendation_budget import reserve, usage
from test_full_tracking_job import MemoryStore
from test_recommendation_contract import config
from test_recommendation_model import evidence, proposal
from tracking_worker import TrackingFailure


def sdk_fixture(monkeypatch, *, total_tokens=100, patch=None, continuation=False, thoughts_tokens=None,
                usage_metadata=None, response_payload=None, response_bytes=None):
    requests = []
    response_candidate = proposal(**(patch or {}))
    response_text = json.dumps(response_payload if response_payload is not None else {'candidates': [response_candidate]})

    def respond(request):
        body = json.loads(request.content)
        requests.append((request.url.path, body))
        if request.url.path.endswith(':countTokens'):
            return httpx.Response(200, json={'totalTokens': total_tokens})
        assert request.url.path.endswith(':generateContent')
        candidate = {'content': {'role': 'model', 'parts': [{'text': response_text}]}, 'finishReason': 'STOP'}
        if continuation:
            generation = sum(path.endswith(':generateContent') for path, _ in requests)
            assert generation <= 2
            split = len(response_text) // 2
            candidate['content']['parts'][0]['text'] = response_text[:split] if generation == 1 else response_text[split:]
            if generation == 1:
                candidate.update(finishReason='CONTINUATION', continuationToken='dGVzdC1vbmx5')
        metadata = {'promptTokenCount': 100, 'candidatesTokenCount': 30, 'totalTokenCount': 130}
        if thoughts_tokens is not None:
            metadata.update(thoughtsTokenCount=thoughts_tokens, totalTokenCount=130 + thoughts_tokens)
        if response_bytes is not None:
            return httpx.Response(200, content=response_bytes, headers={'content-type': 'application/json'})
        return httpx.Response(200, json={
            'candidates': [candidate],
            'usageMetadata': usage_metadata if usage_metadata is not None else metadata,
        })

    real_client = genai.Client

    def client(*, api_key, http_options):
        return real_client(api_key=api_key, vertexai=False,
                           http_options=http_options.model_copy(update={
                               'httpx_client': httpx.Client(transport=httpx.MockTransport(respond)),
                           }))

    monkeypatch.setattr(model.genai, 'Client', client)
    monkeypatch.setattr(model, 'gemini_settings', lambda: ('test-only-not-a-real-key', 'test-offline-model'))
    plan = {'id': 'job', 'configuration': {**config(), 'model': 'test-offline-model'},
            'source': {'duration': 100, 'objectKey': 'originals/owner/project/upload'},
            'input': {'purpose': '실제 동작의 핵심', 'focus': '관심 대상'}}
    pack = {'parts': [
        {'id': 'frame-one', 'mimeType': 'image/jpeg', 'data': b'test-image'},
        {'id': 'audio-one', 'mimeType': 'audio/wav', 'data': b'test-audio'},
        {'id': 'video-one', 'mimeType': 'video/mp4', 'data': b'test-video'},
    ], 'evidence': evidence()}
    return MemoryStore(), plan, pack, requests


def test_installed_developer_sdk_can_count_then_generate_with_the_same_media(monkeypatch):
    store, plan, pack, requests = sdk_fixture(monkeypatch)
    result = model.generate(store, plan, pack, 0, 100, lambda: None)
    assert len(result) == 1
    assert [path.rsplit(':', 1)[1] for path, _ in requests] == ['countTokens', 'generateContent']
    count_body, generated_body = requests[0][1], requests[1][1]
    # Developer API countTokens cannot receive systemInstruction as a config field.
    assert 'systemInstruction' not in count_body
    instruction = ''.join(part['text'] for part in generated_body['systemInstruction']['parts'])
    count_text = '\n'.join(part['text'] for content in count_body['contents'] for part in content['parts'] if 'text' in part)
    assert instruction in count_text
    assert 'candidates' in count_text  # Include the structured-output schema in the conservative estimate.
    count_media = [part['inlineData'] for content in count_body['contents'] for part in content['parts'] if 'inlineData' in part]
    generated_media = [part['inlineData'] for content in generated_body['contents'] for part in content['parts'] if 'inlineData' in part]
    assert count_media == generated_media
    assert [part.get('mimeType', part.get('mime_type')) for part in generated_media] == ['image/jpeg', 'audio/wav', 'video/mp4']
    generated_parts = generated_body['contents'][0]['parts']
    assert [part['text'] for part in generated_parts if part.get('text', '').startswith('Evidence ID: ')] == [
        'Evidence ID: frame-one', 'Evidence ID: audio-one', 'Evidence ID: video-one',
    ]
    generation = generated_body['generationConfig']
    assert 'thinkingConfig' not in generation
    assert generation['responseMimeType'] == 'application/json'
    schema = generation.get('responseSchema') or generation.get('responseJsonSchema')
    assert 'candidates' in schema['properties']
    properties = schema['$defs']['ProposedCandidate']['properties']
    assert 'endSeconds' not in properties
    assert properties['durationSeconds']['minimum'] == 30
    assert properties['durationSeconds']['maximum'] == 60
    assert generation['maxOutputTokens'] == plan['configuration']['maxOutputTokens']
    assert usage(store, 'job') == {'calls': 2, 'inputTokens': 100, 'outputTokens': 30, 'reservedUsd': .0024}


def test_pinned_thinking_level_reaches_sdk_and_thoughts_are_counted_as_output(monkeypatch):
    store, plan, pack, requests = sdk_fixture(monkeypatch, thoughts_tokens=17)
    plan['configuration']['thinkingLevel'] = 'low'
    assert len(model.generate(store, plan, pack, 0, 100, lambda: None)) == 1
    thinking = requests[1][1]['generationConfig']['thinkingConfig']
    assert thinking.get('thinkingLevel', thinking.get('thinking_level')) == 'LOW'
    assert usage(store, 'job') == {'calls': 2, 'inputTokens': 100, 'outputTokens': 47, 'reservedUsd': .0024}


@pytest.mark.parametrize('field,value', [
    ('prompt_token_count', True), ('prompt_token_count', -1),
    ('candidates_token_count', None), ('thoughts_token_count', True),
    ('thoughts_token_count', -1), ('thoughts_token_count', '17'),
])
def test_invalid_usage_keeps_the_response_reservation_unknown(field, value):
    store = MemoryStore()
    reservation = reserve(store, 'job', 'owner', config())
    metadata = {'prompt_token_count': 100, 'candidates_token_count': 30, 'thoughts_token_count': 17}
    metadata[field] = value
    model._settle_usage(store, 'job', reservation, SimpleNamespace(**metadata))
    ledger, _ = store.read_json('recommendation-jobs/job/budget.json')
    assert ledger['reservations'][reservation]['status'] == 'unknown'
    assert usage(store, 'job')['inputTokens'] == usage(store, 'job')['outputTokens'] == 0


def test_sdk_continuation_cannot_make_an_unreserved_generation_request(monkeypatch):
    store, plan, pack, requests = sdk_fixture(monkeypatch, continuation=True)
    failure = None
    try:
        model.generate(store, plan, pack, 0, 100, lambda: None)
    except TrackingFailure as error:
        failure = error
    assert len(requests) == usage(store, 'job')['calls'] == 2
    assert [path.rsplit(':', 1)[1] for path, _ in requests] == ['countTokens', 'generateContent']
    assert failure is not None and failure.code == 'MODEL_RESPONSE_INVALID'


def test_count_limit_prevents_generation_and_keeps_the_reservation(monkeypatch):
    store, plan, pack, requests = sdk_fixture(monkeypatch, total_tokens=1001)
    with pytest.raises(TrackingFailure) as error:
        model.generate(store, plan, pack, 0, 100, lambda: None)
    assert error.value.code == 'INPUT_TOKEN_LIMIT'
    assert len(requests) == 1 and requests[0][0].endswith(':countTokens')
    assert usage(store, 'job')['calls'] == 1


@pytest.mark.parametrize('patch', [
    {'title': ' '}, {'reason': '\t\n'}, {'title': 'a\x00b'},
    {'title': '😀' * 76}, {'reason': '😀' * 501}, {'durationSeconds': 20},
])
def test_sdk_response_validation_failure_is_reported_as_model_error(monkeypatch, patch):
    store, plan, pack, requests = sdk_fixture(monkeypatch, patch=patch)
    with pytest.raises(TrackingFailure) as error:
        model.generate(store, plan, pack, 0, 100, lambda: None)
    assert error.value.code == 'MODEL_RESPONSE_INVALID'
    assert len(requests) == 2
