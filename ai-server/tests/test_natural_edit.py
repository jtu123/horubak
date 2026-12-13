import json
from concurrent.futures import ThreadPoolExecutor
from threading import Event
from types import SimpleNamespace

import httpx
import pytest
from fastapi.testclient import TestClient

import main
import natural_edit as edit


TOKEN = 'natural-edit-test-service-token-only-1234'
COMMAND = dict(target='subtitle', property='position', value='top', summary='자막을 위로 옮겼어요.', needsConfirmation=False)


@pytest.fixture
def service(monkeypatch):
    monkeypatch.setenv('ANALYSIS_SERVICE_TOKEN', TOKEN)
    monkeypatch.setattr(edit, 'gemini_settings', lambda: ('test-key', 'test-model'))
    observed = []
    state = {'text': json.dumps(COMMAND), 'error': None}

    class Client:
        def __init__(self, **kwargs):
            observed.append({'options': kwargs})
            self.models = self

        def __enter__(self):
            return self

        def __exit__(self, *_):
            observed[-1]['closed'] = True

        def generate_content(self, **kwargs):
            observed[-1]['request'] = kwargs
            if state['error']:
                raise state['error']
            if state.get('entered'):
                state['entered'].set()
                assert state['release'].wait(5)
            return SimpleNamespace(text=state['text'])

    monkeypatch.setattr(edit.genai, 'Client', Client)
    with TestClient(main.app) as client:
        def post(payload=None, **kwargs):
            return client.post('/api/edit/interpret', json=payload or {'instruction': '자막을 위로'},
                               headers={'Authorization': 'Bearer ' + TOKEN}, **kwargs)
        yield client, post, observed, state


def test_auth_and_utf8_body_limit_prevent_model_execution(service):
    client, post, observed, _ = service
    assert client.post('/api/edit/interpret', json={'instruction': '자막 위로'}).status_code == 401
    assert post({'instruction': '자막 위로', 'current': {'ignored': '가' * 6000}}).status_code == 413
    assert observed == []


def test_trim_projected_scalar_context_and_single_sdk_attempt(service):
    _, post, observed, _ = service
    response = post({'instruction': '  자막을 위로  ', 'current': {
        'subtitlePosition': 'bottom', 'subtitleSize': 24, 'aspectRatio': '9:16',
        'start': 10, 'end': 40, 'sourceDuration': 180, 'subtitleText': 'PRIVATE-TEXT', 'projectId': 'PRIVATE-ID'}})
    assert response.status_code == 200
    assert response.json()['value'] == 'top'
    assert len(observed) == 1 and observed[0]['closed']
    sent = observed[0]['request']
    assert 'PRIVATE-' not in sent['contents'] and '  자막을 위로  ' not in sent['contents']
    assert 'sourceDuration' in sent['contents'] and 'subtitleSize' in sent['contents']
    assert '부정' in sent['contents'] and '복합' in sent['contents']
    assert sent['config'].max_output_tokens == 500
    assert observed[0]['options']['http_options'].retry_options.attempts == 1
    assert observed[0]['options']['http_options'].timeout == edit.GEMINI_TIMEOUT_MS


@pytest.mark.parametrize('payload', [
    {'instruction': ' '}, {'instruction': 1}, {'instruction': 'x' * 2001},
    {'instruction': '위로', 'current': []}, {'instruction': '위로', 'current': {'subtitles': []}},
    {'instruction': '위로', 'current': {'subtitleSize': '24'}},
    {'instruction': '위로', 'current': {'start': 5, 'end': 4}},
    {'instruction': '위로', 'current': {'end': 40, 'sourceDuration': 30}},
])
def test_invalid_requests_do_not_reach_model(service, payload):
    _, post, observed, _ = service
    assert post(payload).status_code == 422
    assert observed == []


@pytest.mark.parametrize('change', [
    {'target': 'clip'}, {'property': 'size'}, {'value': 'left'}, {'summary': ' '},
    {'summary': 'x' * 201}, {'needsConfirmation': 'false'},
    {'needsConfirmation': True, 'clarification': ' '}, {'unknown': 'unsafe'},
    {'startSeconds': 0}, {'clarification': 'x' * 201},
])
def test_invalid_model_commands_are_rejected(service, change):
    _, post, _, state = service
    state['text'] = json.dumps(COMMAND | change)
    response = post()
    assert response.status_code == 502
    assert response.json()['detail']['code'] == 'EDIT_COMMAND_INVALID'


@pytest.mark.parametrize('start,end', [(0, 29), (0, 61), (-1, 40), (20, 20), (40, 80), (float('nan'), 40), (0, float('inf'))])
def test_model_range_must_be_finite_30_to_60_and_inside_original(service, start, end):
    _, post, _, state = service
    state['text'] = json.dumps(COMMAND | dict(target='clip', property='range', value='custom', startSeconds=start, endSeconds=end))
    assert post({'instruction': '구간 지정', 'current': {'sourceDuration': 60}}).status_code == 502


def test_range_success_and_confirmation_contract(service):
    _, post, _, state = service
    state['text'] = json.dumps(COMMAND | dict(target='clip', property='range', value='custom', startSeconds=10, endSeconds=40))
    assert post({'instruction': '10초에서40초', 'current': {'sourceDuration': 60}}).json()['endSeconds'] == 40
    state['text'] = json.dumps(COMMAND | dict(needsConfirmation=True, clarification='한 가지 변경을 구체적으로 알려 주세요.'))
    response = post()
    assert response.status_code == 200 and response.json()['needsConfirmation'] is True


@pytest.mark.parametrize('start,end,accepted', [
    (2.3, 32.3, True), (2.3, 62.3, True), (1.048, 31.048, True),
    (0, 29.99999999999999, False), (0, 60.00000000000001, False),
    (2.3, 32.29999999999999, False), (2.3, 62.300000000000004, False),
    (5e-324, 30, False), (1e-7, 30.0000001, True), (1e-7, 60.0000001, True),
])
def test_decimal_range_endpoints_preserve_exact_boundaries_without_tolerance(service, start, end, accepted):
    _, post, _, state = service
    state['text'] = json.dumps(COMMAND | dict(target='clip', property='range', value='custom', startSeconds=start, endSeconds=end))
    response = post({'instruction': '구간 지정', 'current': {'sourceDuration': 100}})
    assert response.status_code == (200 if accepted else 502)


def test_response_cap_and_provider_errors_are_private_and_gate_is_released(service):
    _, post, observed, state = service
    state['text'] = json.dumps(COMMAND | {'summary': '가' * 12000})
    assert post().status_code == 502
    state['error'] = httpx.ReadTimeout('PRIVATE-URL-KEY')
    failure = post()
    assert failure.status_code == 504 and 'PRIVATE-' not in failure.text
    state['error'] = RuntimeError('PRIVATE-PROVIDER-ERROR')
    failure = post()
    assert failure.status_code == 502 and 'PRIVATE-' not in failure.text
    state['error'] = None
    state['text'] = json.dumps(COMMAND)
    assert post().status_code == 200
    assert all(item['closed'] for item in observed)


def test_second_concurrent_request_is_busy_without_second_model_call(service):
    _, post, observed, state = service
    state.update(entered=Event(), release=Event())
    with ThreadPoolExecutor(max_workers=1) as pool:
        pending = pool.submit(post)
        assert state['entered'].wait(5)
        try:
            busy = post()
            assert busy.status_code == 503
            assert busy.json()['detail']['code'] == 'EDIT_INTERPRET_BUSY'
            assert busy.headers['retry-after'] == '5'
            assert len(observed) == 1
        finally:
            state['release'].set()
        assert pending.result(timeout=5).status_code == 200


@pytest.mark.parametrize('upstream_status', [200, 429])
def test_installed_sdk_serializes_schema_and_makes_one_mock_transport_attempt(monkeypatch, upstream_status):
    monkeypatch.setenv('ANALYSIS_SERVICE_TOKEN', TOKEN)
    monkeypatch.setattr(edit, 'gemini_settings', lambda: ('test-only-not-a-real-key', 'test-offline-model'))
    real_client = edit.genai.Client
    requests = []

    def respond(request):
        requests.append((request.url.path, json.loads(request.content)))
        if upstream_status != 200:
            return httpx.Response(upstream_status, json={'error': {'code': upstream_status, 'message': 'PRIVATE-PROVIDER-URL-KEY', 'status': 'RESOURCE_EXHAUSTED'}})
        return httpx.Response(200, json={'candidates': [{'content': {'role': 'model', 'parts': [{'text': json.dumps(COMMAND)}]}, 'finishReason': 'STOP'}]})

    def client(*, api_key, http_options):
        return real_client(api_key=api_key, vertexai=False, http_options=http_options.model_copy(update={
            'httpx_client': httpx.Client(transport=httpx.MockTransport(respond)),
        }))

    monkeypatch.setattr(edit.genai, 'Client', client)
    with TestClient(main.app) as browser:
        response = browser.post('/api/edit/interpret', json={'instruction': '자막 위로'}, headers={'Authorization': 'Bearer ' + TOKEN})
    assert response.status_code == (200 if upstream_status == 200 else 502), response.text
    assert len(requests) == 1 and requests[0][0] == '/v1/models/test-offline-model:generateContent'
    generation = requests[0][1]['generationConfig']
    assert generation['maxOutputTokens'] == 500 and generation['responseMimeType'] == 'application/json'
    schema = generation.get('responseJsonSchema') or generation.get('responseSchema')
    assert 'needsConfirmation' in schema['properties']
    assert 'PRIVATE-' not in response.text


def test_model_range_value_is_normalized_to_custom(service):
    _, post, _, state = service
    state['text'] = json.dumps(COMMAND | dict(target='clip', property='range', value='1-35', startSeconds=1, endSeconds=35))
    response = post({'instruction': '시작구간을 1초, 끝구간을 35초로', 'current': {'sourceDuration': 60}})
    assert response.status_code == 200
    assert response.json()['value'] == 'custom'


def test_schema_sent_to_gemini_has_no_additional_properties():
    # Gemini v1 rejects response schemas carrying additionalProperties (extra='forbid').
    assert 'additionalProperties' not in json.dumps(edit.NaturalEditCommand.model_json_schema())
