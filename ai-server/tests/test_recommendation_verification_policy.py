"""Scope purpose verification to the proposed event without changing its time."""
import copy
import hashlib
import json
import uuid

import httpx
import pytest
from google import genai

import recommendation_model as legacy_model
import recommendation_scan as scan
from recommendation_config import VERIFICATION_POLICY_VERSION
from test_recommendation_contract import config as budget_config
from test_recommendation_scan import event_payload, matched_response, observation_payload, scan_fixture


def test_event_scope_instruction_is_versioned_and_does_not_change_legacy_instruction():
    assert scan.verification_instruction({}) == scan.VERIFY_INSTRUCTION
    current = scan.verification_instruction({'verificationPolicyVersion': VERIFICATION_POLICY_VERSION})
    assert current == scan.VERIFY_INSTRUCTION + scan.EVENT_RANGE_INSTRUCTION
    assert 'eventRange' in current and 'matchesPurpose=false, event=null' in current
    assert '옮기거나 늘리지 않는다' in current


@pytest.mark.parametrize('reject_on_resume', [True, False])
def test_same_policy_resume_rejects_disjoint_event_then_can_checkpoint_negative_without_repeating_successes(monkeypatch, reject_on_resume):
    api, store, plan, locks, acquire, release = scan_fixture(monkeypatch)
    plan['configuration'].update(verificationPolicyVersion=VERIFICATION_POLICY_VERSION, maxCalls=30)
    original_plan = copy.deepcopy(plan)
    calls, attempts = [], 0
    def request(store, current, pack, schema, instruction, extra, fps, guard):
        nonlocal attempts
        calls.append(schema.__name__)
        if schema is api.ScanResponse:
            left = extra['scanRange']['start']
            event = (96, 98) if left == 90 else (136, 138) if left == 120 else None
            return schema(events=[observation_payload(pack, *event)] if event else [])
        if schema is api.MatchResponse:
            return matched_response(api, extra)
        assert instruction == api.verification_instruction(current['configuration'])
        assert set(extra) == {'candidateRange', 'eventRange'}
        if extra['eventRange']['start'] == 96:
            attempts += 1
            # The returned event is in the 82..112 AV context but is a different event.
            assert extra['candidateRange'] == {'start': 82, 'end': 112}
            if attempts > 1 and reject_on_resume:
                return schema(matchesPurpose=False, event=None)
            return schema(matchesPurpose=True, event=event_payload(pack, 85, 87))
        return schema(matchesPurpose=True, event=event_payload(pack, 136, 138))
    first = api.generate_chunk(store, plan, 'a' * 64, 0, 0, plan['source']['duration'], lambda: None, acquire, release, request)
    assert first['errorCode'] == 'MODEL_RESPONSE_INVALID'
    assert len(first['candidates']) == 1 and first['candidates'][0]['startSeconds'] == 122
    verified_before = [key for key in store.objects if '/verified-' in key]
    assert len(verified_before) == 1
    calls_before = len(calls)
    collections_before = locks['collections']
    second = api.generate_chunk(store, plan, 'a' * 64, 0, 0, plan['source']['duration'], lambda: None, acquire, release, request)
    assert calls[calls_before:] == ['VerificationResponse']
    assert locks['collections'] == collections_before + 1
    assert plan == original_plan and second['candidates'] == first['candidates']
    assert second['errorCode'] == (None if reject_on_resume else 'MODEL_RESPONSE_INVALID')
    verified_after = [key for key in store.objects if '/verified-' in key]
    assert len(verified_after) == (2 if reject_on_resume else 1)
    if reject_on_resume:
        negative = [store.objects[key][0]['value'] for key in verified_after if key not in verified_before]
        assert negative == [{'candidate': None, 'media': []}]


def test_verification_policy_keeps_neutral_cache_but_requires_new_job_verification(monkeypatch):
    api, store, old, locks, acquire, release = scan_fixture(monkeypatch)
    calls = []
    def request(store, current, pack, schema, instruction, extra, fps, guard):
        calls.append((current['id'], schema.__name__, instruction))
        if schema is api.ScanResponse:
            return schema(events=[observation_payload(pack, 96, 98)] if extra['scanRange']['start'] == 90 else [])
        if schema is api.MatchResponse:
            return matched_response(api, extra)
        return schema(matchesPurpose=True, event=event_payload(pack, 96, 98))
    first = api.generate_chunk(store, old, 'a' * 64, 0, 0, old['source']['duration'], lambda: None, acquire, release, request)
    modern = copy.deepcopy(old)
    modern.update(id=str(uuid.uuid4()), inputHash='c' * 64)
    modern['configuration']['verificationPolicyVersion'] = VERIFICATION_POLICY_VERSION
    assert api.source_fingerprint(modern, 'a' * 64) == api.source_fingerprint(old, 'a' * 64)
    second = api.generate_chunk(store, modern, 'a' * 64, 0, 0, modern['source']['duration'], lambda: None, acquire, release, request)
    assert first['candidates'] and second['candidates']
    old_prompts = [instruction for identity, kind, instruction in calls if identity == old['id'] and kind == 'VerificationResponse']
    modern_calls = [(kind, instruction) for identity, kind, instruction in calls if identity == modern['id']]
    assert old_prompts == [api.VERIFY_INSTRUCTION]
    assert [kind for kind, _ in modern_calls] == ['MatchResponse', 'VerificationResponse']
    assert modern_calls[-1][1] == api.VERIFY_INSTRUCTION + api.EVENT_RANGE_INSTRUCTION


def test_installed_sdk_counts_and_generates_with_the_same_scoped_instruction_and_projected_schema(monkeypatch):
    api, store, plan, _, _, _ = scan_fixture(monkeypatch)
    plan['configuration'] = {**budget_config(), 'model': 'offline-policy-model', 'verificationPolicyVersion': VERIFICATION_POLICY_VERSION}
    requests = []
    def respond(request):
        body = json.loads(request.content)
        requests.append(body)
        if request.url.path.endswith(':countTokens'):
            return httpx.Response(200, json={'totalTokens': 100})
        return httpx.Response(200, json={'candidates': [{'content': {'role': 'model', 'parts': [
            {'text': json.dumps({'matchesPurpose': False, 'event': None})}]}, 'finishReason': 'STOP'}],
            'usageMetadata': {'promptTokenCount': 100, 'candidatesTokenCount': 10}})
    real_client = genai.Client
    def client(*, api_key, http_options):
        return real_client(api_key=api_key, vertexai=False, http_options=http_options.model_copy(update={
            'httpx_client': httpx.Client(transport=httpx.MockTransport(respond))}))
    monkeypatch.setattr(api.genai, 'Client', client)
    monkeypatch.setattr(api, 'gemini_settings', lambda: ('offline-only-key', 'offline-policy-model'))
    refs = [{'id': 'video-one', 'kind': 'scene', 'start': 0, 'end': 30, 'description': '고정 시험 근거'}]
    pack = {'parts': [{'id': 'video-one', 'mimeType': 'video/mp4', 'data': b'offline-test-only'}], 'evidence': refs}
    instruction = api.verification_instruction(plan['configuration'])
    result = api.request(store, plan, pack, api.VerificationResponse, instruction,
                         {'candidateRange': {'start': 0, 'end': 30}, 'eventRange': {'start': 10, 'end': 12}}, 3, lambda: None)
    assert result.matchesPurpose is False
    counted, generated = requests
    assert counted['contents'][0]['parts'][0]['text'] == instruction
    assert ''.join(part['text'] for part in generated['systemInstruction']['parts']) == instruction
    assert json.loads(counted['contents'][0]['parts'][1]['text']) == generated['generationConfig']['responseJsonSchema']


def test_legacy_installed_sdk_payload_keeps_its_original_instruction(monkeypatch):
    from test_recommendation_sdk import sdk_fixture
    store, plan, pack, requests = sdk_fixture(monkeypatch)
    plan['configuration'].update(schemaVersion=1, promptVersion='purpose-evidence-v2')
    assert 'verificationPolicyVersion' not in plan['configuration']
    assert legacy_model.generate(store, plan, pack, 0, 100, lambda: None)
    generated = requests[-1][1]
    instruction = ''.join(part['text'] for part in generated['systemInstruction']['parts'])
    # Golden hash of the unscoped purpose-evidence-v2 SDK instruction at 060ae369.
    assert hashlib.sha256(instruction.encode()).hexdigest() == '070ce4201af862a7b3879a6542451b59b31691ecf30b59800f8031d865ee0d7e'
    assert scan.EVENT_RANGE_INSTRUCTION not in instruction
