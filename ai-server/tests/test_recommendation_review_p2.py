"""Review regressions use real scan/job code with local synthetic model transport."""
import copy
import json
import uuid

import pytest

import recommendation_job as jobs
import recommendation_refinement as refinement
import recommendation_scan as scan
from full_tracking_job import JobCancelled, LeaseLost
from test_recommendation_continuous_job import operator_env
from test_recommendation_refinement import program, run, setup
from test_recommendation_scan import event_payload, matched_response, observation_payload
from tracking_worker import TrackingFailure


@pytest.mark.parametrize('flags,notes', [((False, True), ('결과 미관측', '')),
                                      ((True, False), ('', '결과 미관측')),
                                      ((False, False), ('결과 미관측', '결과 미관측')),
                                      ((True, True), ('대상 신원이 불확실함', '')),
                                      ((True, True), ('', '대상 신원이 불확실함'))])
@pytest.mark.parametrize('target_match', [True, False])
def test_all_local_observation_variants_reach_order_sensitive_matcher(monkeypatch, flags, notes, target_match):
    store, plan, _, acquire, release = setup(monkeypatch)
    calls, supplied = [], []
    base = program(calls, [(180, 184), (188, 192)], [(179, 181)])
    local_count = 0

    def request(*args):
        nonlocal local_count
        schema, extra = args[3], args[5]
        if schema is scan.MatchResponse and extra['observations'][0]['eventId'].startswith('anchor-'):
            supplied.extend(copy.deepcopy(extra['observations']))
            # A real decision uses the observations supplied to matching, not hidden lineage.
            return schema(matches=[{'eventId': row['eventId'], 'relevance': 40}
                                   for row in extra['observations']
                                   if any(item['outcomeObserved'] and not item['uncertainty']
                                          for item in row.get('observations', [row]))])
        response = base(*args)
        if schema is refinement.LocalDiscoveryResponse:
            for item in response.events:
                item.outcomeObserved = flags[local_count]
                item.uncertainty = notes[local_count]
            local_count += 1
        if schema is refinement.TargetVerificationResponse and not target_match:
            return schema(status='non_match', reason='실제 타깃 영상에서 요청한 사건을 확인하지 못함')
        return response

    result = run(store, plan, acquire, release, request)
    expected_verified = int(any(flags))
    assert len(result['candidates']) == int(any(flags) and target_match)
    assert sum(row['schema'] is refinement.TargetVerificationResponse for row in calls) == expected_verified
    assert len(supplied) == 1, 'Observation variants must share one canonical anchor/quota'
    public = supplied[0]
    assert not any(name.startswith('_') for name in public)
    assert not {'outcomeObserved', 'uncertainty', 'evidenceIds'}.intersection(public), 'Do not synthesize a representative observation'
    observations = public['observations']
    stored = [item for key, value in store.objects.items() if key.startswith('local-source-events/')
              for item in value[0]['value']['events']]
    assert sorted(observations, key=lambda row: row['evidenceIds']) == sorted(stored, key=lambda row: row['evidenceIds'])
    assert sorted(row['outcomeObserved'] for row in observations) == sorted(flags)
    assert len({tuple(row['evidenceIds']) for row in observations}) == 2
    assert {row['uncertainty'] for row in observations} == set(notes)
    assert result['errorCode'] is None


def _job_transport(monkeypatch, operator_env, selected, refined, failure, *, fail_stage='verification'):
    monkeypatch.setenv('RECOMMENDATION_CONTINUOUS_EVENTS_ENABLED', 'true')
    monkeypatch.setenv('RECOMMENDATION_ANALYSIS_RANGE_ENABLED', 'true')
    if refined:
        monkeypatch.setenv('RECOMMENDATION_REFINEMENT_ENABLED', 'true')
    store, template, locks, _, _ = setup(monkeypatch, duration=650)
    collect = scan.collect_event_media

    def job_collect(*args):
        # Job supplies its own real CPU lease callbacks; reuse only synthetic media bytes.
        locks['held'] = True
        try:
            return collect(*args)
        finally:
            locks['held'] = False

    monkeypatch.setattr(scan, 'collect_event_media', job_collect)
    identity = str(uuid.uuid4())
    request_input = {'purpose': '합성 원본의 실제 관측 사건', 'signals': ['visual'], 'targetCount': 5}
    if selected is not None:
        request_input['analysisRange'] = selected
    jobs.create_job(store, identity, template['source'], request_input)
    calls, verification_count = [], 0

    def request(store, plan, pack, schema, instruction, extra, fps, guard):
        nonlocal verification_count
        calls.append({'schema': schema, 'extra': copy.deepcopy(extra)})
        if fail_stage == 'discovery' and schema is scan.ScanResponse:
            raise failure
        if schema in {scan.ScanResponse, refinement.LocalDiscoveryResponse}:
            left, right = extra['scanRange'].values()
            times = [(160, 162), (178, 180), (190, 192)]
            rows = [observation_payload(pack, start, end) for start, end in times if left <= start < end <= right]
            return schema(events=rows) if schema is scan.ScanResponse else schema(status='observed', events=rows, reason='합성 원본 관측')
        if schema is scan.MatchResponse:
            return matched_response(scan, extra)
        if schema is refinement.ActionGateResponse:
            return schema(status='direct', action={
                'eventStartSeconds': extra['anchorRange']['start'],
                'eventEndSeconds': extra['anchorRange']['end'],
                'observation': '합성 원본에서 확인한 직접 행동',
                'evidenceIds': [ref['id'] for ref in pack['evidence'] if ref['id'].startswith('video-')]},
                reason='실제 타깃 행동 확인')
        verification_count += 1
        if verification_count == (1 if fail_stage == 'first_verification' else 2):
            raise failure
        if schema is refinement.ContextResponse:
            return schema(status='match', title='합성 타깃의 문맥 확인', reason='동일 행동의 실제 문맥 확인',
                          evidenceIds=[value for value in pack['evidenceRoles']['target'] if value.startswith('video-')])
        interval = extra['anchorRange'] if refined else extra['eventRange']
        event = event_payload(pack, interval['start'], interval['end'])
        if refined:
            event['evidenceIds'] = [value for value in pack['evidenceRoles']['target'] if value.startswith('video-')]
            return schema(status='match', event=event, reason='합성 타깃 AV 확인')
        return schema(matchesPurpose=True, event=event)

    monkeypatch.setattr(scan, 'request', request)
    return store, identity, calls


@pytest.mark.parametrize('selected', [None, {'startSeconds': 150, 'endSeconds': 200}])
@pytest.mark.parametrize('refined', [False, True])
def test_job_preserves_verified_candidate_on_late_permanent_provider_rejection(operator_env, monkeypatch, selected, refined):
    error = TrackingFailure('PROVIDER_REJECTED', '공급자가 후속 검증 요청을 영구 거부함')
    store, identity, calls = _job_transport(monkeypatch, operator_env, selected, refined, error)
    result = jobs.run_job(store, identity)
    assert result['state'] == 'partial'
    assert result['error']['code'] == 'PROVIDER_REJECTED'
    assert result['candidateCount'] == result['resultVersion'] == 1
    assert not result['resumeAllowed']
    assert result['completedChunks'] == 0 and result['analyzedRanges'] == []
    expected = {'start': 150, 'end': 200} if selected else {'start': 0, 'end': 300}
    assert result['scanRanges'] == [expected]
    assert result['failedRanges'] == [{**expected, 'code': 'PROVIDER_REJECTED'}]
    assert result['processedSeconds'] == expected['end'] - expected['start']
    verification_schemas = {scan.VerificationResponse, refinement.TargetVerificationResponse, refinement.ContextResponse}
    assert sum(row['schema'] in verification_schemas for row in calls) == 2
    assert calls[-1]['schema'] in verification_schemas
    if refined:
        assert any(row['schema'] is refinement.ActionGateResponse for row in calls)
    assert all(row['extra']['scanRange']['end'] <= expected['end'] + (0 if selected else 5)
               for row in calls if row['schema'] is scan.ScanResponse), 'No later outer chunk may be analyzed'
    content = jobs.read_result(store, identity, 1)
    assert set(content) == {'jobId', 'inputHash', 'sourceSha256', 'resultVersion', 'candidates', 'emptyReason'}
    assert content['jobId'] == identity and content['resultVersion'] == 1 and content['emptyReason'] is None
    candidate = content['candidates'][0]
    assert set(candidate) == {'id', 'startSeconds', 'endSeconds', 'title', 'summary', 'reason', 'evidence', 'warnings'}
    assert candidate['id'].startswith('candidate-')
    assert candidate['endSeconds'] - candidate['startSeconds'] == 30
    assert all(candidate['startSeconds'] <= item['start'] < item['end'] <= candidate['endSeconds'] for item in candidate['evidence'])
    checkpoint, _ = jobs.checkpoint_for(store, jobs.plan_for(store, identity))
    assert len(checkpoint['manifest']) == 1 and checkpoint['manifest'][0]['errorCode'] == 'PROVIDER_REJECTED'
    # The immutable v1 tuple used for adoption/read remains available after a fresh status/read.
    reference = (identity, content['resultVersion'], candidate['id'])
    assert (jobs.job_status(store, identity)['id'], jobs.read_result(store, identity)['resultVersion'],
            jobs.read_result(store, identity)['candidates'][0]['id']) == reference


@pytest.mark.parametrize('stage', ['discovery', 'first_verification'])
def test_permanent_provider_rejection_without_verified_candidate_stays_failed(operator_env, monkeypatch, stage):
    error = TrackingFailure('PROVIDER_REJECTED', '독립 검증 후보 없음')
    store, identity, calls = _job_transport(monkeypatch, operator_env, None, True, error, fail_stage=stage)
    result = jobs.run_job(store, identity)
    assert result['state'] == 'failed' and result['error']['code'] == 'PROVIDER_REJECTED'
    assert result['candidateCount'] == result['resultVersion'] == 0
    assert result['scanRanges'] == result['analyzedRanges'] == []
    with pytest.raises(TrackingFailure) as failure:
        jobs.read_result(store, identity)
    assert failure.value.code == 'RESULT_NOT_READY'
    assert calls[-1]['schema'] is (scan.ScanResponse if stage == 'discovery' else refinement.ContextResponse)


@pytest.mark.parametrize('failure', [TrackingFailure('CONFIG_CHANGED', '정책 변경'),
                                    JobCancelled(), LeaseLost('lease lost'), ValueError('media integrity')])
def test_late_non_provider_failures_are_not_partialized(monkeypatch, failure):
    store, plan, _, acquire, release = setup(monkeypatch)
    base = program([], [(160, 162), (178, 180)], [(160, 162), (178, 180)])
    count = 0

    def request(*args):
        nonlocal count
        if args[3] is refinement.TargetVerificationResponse:
            count += 1
            if count == 2:
                raise failure
        return base(*args)

    if isinstance(failure, ValueError):
        # Response grounding errors remain an incomplete chunk, not a provider stop.
        result = run(store, plan, acquire, release, request)
        assert result['errorCode'] == 'MODEL_RESPONSE_INVALID' and result['stopReason'] is None
    else:
        with pytest.raises(type(failure)):
            run(store, plan, acquire, release, request)


@pytest.mark.parametrize('failure,state', [(TrackingFailure('CONFIG_CHANGED', '정책 변경'), 'failed'),
                                         (JobCancelled(), 'cancelled'), (LeaseLost('lease lost'), 'running')])
def test_job_late_configuration_cancel_and_lease_loss_do_not_publish_candidates(operator_env, monkeypatch, failure, state):
    store, identity, calls = _job_transport(monkeypatch, operator_env, None, True, failure)
    result = jobs.run_job(store, identity)
    assert result['state'] == state
    assert result['candidateCount'] == result['resultVersion'] == 0
    assert result['scanRanges'] == result['analyzedRanges'] == []
    assert sum('/target-verified-' in key for key in store.objects) == 1
    assert calls[-1]['schema'] is refinement.ContextResponse
    with pytest.raises(TrackingFailure) as error:
        jobs.read_result(store, identity)
    assert error.value.code == 'RESULT_NOT_READY'


@pytest.mark.parametrize('selected', [None, {'startSeconds': 150, 'endSeconds': 200}])
def test_late_target_cache_integrity_failure_remains_fail_closed(operator_env, monkeypatch, selected):
    store, identity, calls = _job_transport(monkeypatch, operator_env, selected, True,
                                           TrackingFailure('PROVIDER_REJECTED', 'must not reach rejected request'))
    original_read = scan._read

    def read_with_corrupt_second_target(store, path, fingerprint):
        if ('/target-verified-' in path and path not in store.objects
                and any('/target-verified-' in key for key in store.objects)):
            store.write_json(path, {'fingerprint': fingerprint, 'sha256': 'invalid-checksum', 'value': {}}, expected='0')
        return original_read(store, path, fingerprint)

    monkeypatch.setattr(scan, '_read', read_with_corrupt_second_target)
    result = jobs.run_job(store, identity)
    assert result['state'] == 'failed' and result['error']['code'] == 'RECOMMENDATION_FAILED'
    assert result['candidateCount'] == result['resultVersion'] == 0
    assert result['scanRanges'] == result['analyzedRanges'] == []
    assert sum(row['schema'] is refinement.ContextResponse for row in calls) == 1
    with pytest.raises(TrackingFailure) as error:
        jobs.read_result(store, identity)
    assert error.value.code == 'RESULT_NOT_READY'


@pytest.mark.parametrize('selected', [None, {'startSeconds': 150, 'endSeconds': 200}])
def test_real_sdk_job_keeps_partial_and_all_match_observations_after_http_403(operator_env, monkeypatch, selected):
    import httpx
    from google import genai
    from recommendation_budget import usage

    sdk_request = scan.request
    store, identity, _ = _job_transport(monkeypatch, operator_env, selected, True, None)
    requests, matched_variants, verifications = [], [], 0

    def respond(request):
        nonlocal verifications
        body = json.loads(request.content)
        requests.append((request.url.path, body))
        if request.url.path.endswith(':countTokens'):
            return httpx.Response(200, json={'totalTokens': 100})
        payload = json.loads(body['contents'][0]['parts'][0]['text'])
        pack = {'evidence': payload['evidence']}
        if 'observations' in payload:
            anchors = [row for row in payload['observations'] if row['eventId'].startswith('anchor-')]
            matched_variants.extend(anchors)
            response = {'matches': [{'eventId': row['eventId'], 'relevance': 90}
                                    for row in payload['observations']]}
        elif 'sourceRange' in payload and 'anchorRange' in payload:
            interval = payload['anchorRange']
            response = {'status': 'direct', 'action': {
                'eventStartSeconds': interval['start'], 'eventEndSeconds': interval['end'],
                'observation': '합성 원본의 실제 직접 행동',
                'evidenceIds': [ref['id'] for ref in payload['evidence'] if ref['id'].startswith('video-')]},
                'reason': '합성 직접 행동 확인'}
        elif 'actionRange' in payload:
            verifications += 1
            if verifications == 2:
                return httpx.Response(403, json={'error': {'code': 403, 'message': 'offline permanent rejection', 'status': 'PERMISSION_DENIED'}})
            response = {'status': 'match', 'title': '합성 타깃 문맥 확인', 'reason': '동일 행동의 문맥 확인',
                        'evidenceIds': [value for value in payload['evidenceRoles']['target'] if value.startswith('video-')]}
        elif 'targetRange' in payload:
            verifications += 1
            if verifications == 2:
                return httpx.Response(403, json={'error': {'code': 403, 'message': 'offline permanent rejection', 'status': 'PERMISSION_DENIED'}})
            interval = payload['anchorRange']
            event = event_payload(pack, interval['start'], interval['end'])
            event['evidenceIds'] = [value for value in payload['evidenceRoles']['target'] if value.startswith('video-')]
            response = {'status': 'match', 'event': event, 'reason': '합성 타깃 AV'}
        else:
            left, right = payload['scanRange'].values()
            rows = [observation_payload(pack, start, end) for start, end in [(160, 162), (178, 180), (190, 192)]
                    if left <= start < end <= right]
            schema = body['generationConfig']['responseJsonSchema']
            response = {'events': rows}
            if 'status' in schema['properties']:
                response.update(status='observed', reason='합성 중립 관측')
        return httpx.Response(200, json={'candidates': [{'content': {'role': 'model', 'parts': [
            {'text': json.dumps(response)}]}, 'finishReason': 'STOP'}],
            'usageMetadata': {'promptTokenCount': 100, 'candidatesTokenCount': 10}})

    real = genai.Client
    monkeypatch.setattr(scan, 'request', sdk_request)
    monkeypatch.setattr(scan.genai, 'Client', lambda *, api_key, http_options: real(api_key=api_key, vertexai=False,
        http_options=http_options.model_copy(update={'httpx_client': httpx.Client(transport=httpx.MockTransport(respond))})))
    monkeypatch.setattr(scan, 'gemini_settings', lambda: ('offline-test-key', operator_env['GEMINI_MODEL']))
    result = jobs.run_job(store, identity)
    assert result['state'] == 'partial' and result['candidateCount'] == result['resultVersion'] == 1
    assert result['error']['code'] == 'PROVIDER_REJECTED'
    assert result['analyzedRanges'] == [] and result['completedChunks'] == 0
    assert verifications == 2 and requests[-1][0].endswith(':generateContent')
    assert usage(store, identity)['calls'] == len(requests)
    assert usage(store, identity)['reservedUsd'] > 0
    assert matched_variants and all(row['observations'] for row in matched_variants)
    local = [row for path, record in store.objects.items() if path.startswith('local-source-events/')
             for row in record[0]['value']['events']]
    assert all(observation in local for row in matched_variants for observation in row['observations'])
    assert jobs.read_result(store, identity)['candidates'][0]['id'].startswith('candidate-')
