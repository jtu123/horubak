"""Selected analysis boundaries through the enabled continuous recommendation engine."""
import copy
import math
import uuid

import pytest

import full_stt_job
import full_tracking_job
import recommendation_job as jobs
import recommendation_media as media
import recommendation_scan as scan
from recommendation_config import configuration
from recommendation_range import analysis_windows
from test_full_tracking_job import MemoryStore, source
from test_recommendation_scan import event_payload, matched_response, observation_payload
from tracking_worker import TrackingFailure


@pytest.fixture
def continuous_range(monkeypatch):
    environment = {
        'RECOMMENDATIONS_ENABLED': 'true', 'RECOMMENDATION_ANALYSIS_RANGE_ENABLED': 'true',
        'RECOMMENDATION_CONTINUOUS_EVENTS_ENABLED': 'true',
        'GEMINI_MODEL': 'offline-range-model', 'RECOMMENDATION_PROFILE_VERSION': 'offline-range-profile',
        'RECOMMENDATION_CAPABILITIES': 'images,audio,video', 'RECOMMENDATION_MAX_CALLS': '300',
        'RECOMMENDATION_OWNER_DAILY_CALLS': '500', 'RECOMMENDATION_SERVICE_DAILY_CALLS': '1000',
        'RECOMMENDATION_MAX_INPUT_TOKENS': '35000', 'RECOMMENDATION_MAX_OUTPUT_TOKENS': '3000',
        'RECOMMENDATION_MAX_COST_USD': '4', 'RECOMMENDATION_OWNER_DAILY_COST_USD': '5',
        'RECOMMENDATION_SERVICE_DAILY_COST_USD': '10', 'RECOMMENDATION_INPUT_USD_PER_MILLION': '.3',
        'RECOMMENDATION_OUTPUT_USD_PER_MILLION': '2.5', 'RECOMMENDATION_EVALUATION_ENABLED': 'false',
    }
    for name, value in environment.items():
        monkeypatch.setenv(name, value)
    monkeypatch.delenv('RECOMMENDATION_THINKING_LEVEL', raising=False)
    assert configuration()['coverage']['version'] == 'continuous-facts-v3'
    extracted = []
    def video(_, original, left, right, heartbeat):
        heartbeat()
        extracted.append(('video', left, right))
        return b'offline-motion-only'
    def audio(_, metadata, left, right, path, heartbeat):
        heartbeat()
        extracted.append(('audio', left, right))
        path.write_bytes(b'offline-audio-only')
    monkeypatch.setattr(media, 'extract_video', video)
    monkeypatch.setattr(media, 'extract_audio', audio)
    monkeypatch.setattr(media, 'probe_audio', lambda *_: {'origin': 0, 'videoOrigin': 0, 'audioStart': 0,
                                                       'audioEnd': 1000, 'timelineClock': 'container', 'sampleRate': 16000})
    return extracted


@pytest.mark.parametrize('duration,left,right,event,purpose', [
    (262.757007, 150, 200, (178, 180), '득점 장면'),
    (625, 299.001, 329.001, (299.001, 300.5), '도구 완성 장면'),
    (262.757007, 232.757007, 262.757007, (262.6, 262.757007), '완성 결과'),
    (100, 14.0010000000004, 44.0010000000004, (14.0010000000004, 14.002), '처음 동작'),
    (100, 14.0010000000004, 44.0010000000004, (44, 44.0010000000004), '마지막 동작'),
    (625, 299.99999999999994, 330.00000000000006, (300, 300.01), '경계 동작'),
])
def test_selected_continuous_pipeline_preserves_every_input_boundary_and_original_times(
        monkeypatch, continuous_range, duration, left, right, event, purpose):
    store, original, identity = MemoryStore(), source(duration), str(uuid.uuid4())
    sha = store.source_sha256(original, lambda: None)
    selected = {'startSeconds': left, 'endSeconds': right}
    transcript = {'jobId': str(uuid.uuid4()), 'sourceSha256': sha}
    tracking = {'jobId': str(uuid.uuid4()), 'sourceSha256': sha}
    segments = [
        {'segmentIndex': 0, 'startSeconds': left - 1e-12, 'endSeconds': left + 1, 'text': '밖의 단어를 포함'},
        {'segmentIndex': 1, 'startSeconds': left + 1, 'endSeconds': left + 2, 'text': '범위 안의 단어'},
        {'segmentIndex': 2, 'startSeconds': right - 1, 'endSeconds': right + 1e-12, 'text': '뒤 경계를 넘는 단어'},
    ]
    for module, reference in ((full_stt_job, transcript), (full_tracking_job, tracking)):
        monkeypatch.setattr(module, 'job_status', lambda *args, m=module: {
            'state': 'completed', 'sourceSha256': sha, 'totalChunks': math.ceil(duration / m.CHUNK_SECONDS)})
        monkeypatch.setattr(module, 'plan_for', lambda *_: {'source': original})
    monkeypatch.setattr(full_stt_job, 'read_window', lambda _, __, start: {
        'segments': [item for item in segments if int(max(0, item['startSeconds']) // full_stt_job.CHUNK_SECONDS)
                     == int(start // full_stt_job.CHUNK_SECONDS)]})
    points = [left - 1e-12, left, left + 1, right - .01, right]
    monkeypatch.setattr(full_tracking_job, 'read_window', lambda _, __, start: {'tracks': [
        {'id': 'sampled-person', 'label': '피사체', 'observations': [{'time': time} for time in points
         if start <= time < start + full_tracking_job.CHUNK_SECONDS]}]})
    seen = []
    def request(store, plan, pack, schema, instruction, extra, fps, guard):
        seen.append(schema.__name__)
        assert plan['input']['analysisRange'] == selected
        assert all(left <= ref['start'] < ref['end'] <= right for ref in pack['evidence'] + pack.get('observations', []))
        assert all(ref.get('description') not in {'밖의 단어를 포함', '뒤 경계를 넘는 단어'} for ref in pack['evidence'])
        if schema is scan.ScanResponse:
            interval = extra['scanRange']
            return schema(events=[observation_payload(pack, *event)]
                          if interval['start'] <= event[0] < event[1] <= interval['end'] else [])
        if schema is scan.MatchResponse:
            return matched_response(scan, extra)
        return schema(matchesPurpose=True, event=event_payload(pack, *event))
    monkeypatch.setattr(scan, 'request', request)
    jobs.create_job(store, identity, original, {'purpose': purpose, 'signals': ['speech', 'visual'],
                    'analysisRange': selected}, transcript, tracking)
    status = jobs.run_job(store, identity)
    assert status['state'] == 'completed', status
    assert status['completedChunks'] == status['totalChunks'] == len(analysis_windows(original, {'analysisRange': selected}))
    assert status['processedSeconds'] == right - left and status['duration'] == duration
    assert status['analyzedRanges'] == [{'start': start, 'end': end}
                                        for _, start, end in analysis_windows(original, {'analysisRange': selected})]
    assert all(left <= start < end <= right for _, start, end in continuous_range)
    published = jobs.read_result(store, identity)
    assert published['candidates']
    assert all(left <= row['startSeconds'] <= event[0] < event[1] <= row['endSeconds'] <= right
               for row in published['candidates'])
    assert all(left <= ref['start'] < ref['end'] <= right for row in published['candidates'] for ref in row['evidence'])
    frozen = copy.deepcopy(published)
    assert jobs.read_result(store, identity) == frozen
    # A second purpose reuses only facts from this exact selected scope.
    seen.clear()
    other = str(uuid.uuid4())
    jobs.create_job(store, other, original, {'purpose': '다른 목적', 'signals': ['speech', 'visual'],
                    'analysisRange': selected}, transcript, tracking)
    assert jobs.run_job(store, other)['state'] == 'completed'
    assert 'ScanResponse' not in seen and 'VerificationResponse' in seen
    assert jobs.read_result(store, identity) == frozen


def test_range_selection_is_conditional_in_cache_identity_and_wire_input_is_strict(monkeypatch, continuous_range):
    original = source(625)
    plan = {'source': original, 'input': {'purpose': '관측', 'signals': ['visual']},
            'configuration': configuration(), 'transcript': None, 'tracking': None}
    whole = scan.source_fingerprint(plan, 'a' * 64)
    scoped = copy.deepcopy(plan)
    scoped['input']['analysisRange'] = {'startSeconds': 299.001, 'endSeconds': 329.001}
    scoped['configuration']['analysisRangeVersion'] = 1
    assert scan.source_fingerprint(scoped, 'a' * 64) != whole
    assert scan.source_fingerprint(plan, 'a' * 64) == whole
    pack = {'parts': [], 'observations': [], 'evidence': [
        {'id': 'outside', 'start': 299, 'end': 300, 'kind': 'scene'}]}
    monkeypatch.setattr(scan, 'gemini_settings', lambda: pytest.fail('Out-of-range media reached provider configuration'))
    with pytest.raises(TrackingFailure) as caught:
        scan.request(MemoryStore(), scoped, pack, scan.ScanResponse, scan.SCAN_INSTRUCTION,
                     {'scanRange': {'start': 299.001, 'end': 319.001}}, 4, lambda: None)
    assert caught.value.code == 'EVIDENCE_OUT_OF_RANGE'


def test_selected_event_cannot_use_full_source_tolerance_to_cross_selection_by_one_ps():
    selected = {'startSeconds': 14.001, 'endSeconds': 44.001}
    pack = {'evidence': [{'id': 'video-span', 'kind': 'scene', 'start': 14.001, 'end': 44.001}]}
    event = event_payload(pack, 44, 44.001 + 1e-12)
    with pytest.raises(TrackingFailure) as caught:
        scan._event(event, pack['evidence'], 100, selected)
    assert caught.value.code == 'EVIDENCE_OUT_OF_RANGE'


def test_selected_source_cache_rejects_rehashed_observations_from_another_span(monkeypatch, continuous_range):
    from full_tracking_job import digest
    store, original = MemoryStore(), source(100)
    selected = {'startSeconds': 14.001, 'endSeconds': 64.001}
    plan = {'id': str(uuid.uuid4()), 'inputHash': 'a' * 64, 'source': original,
            'input': {'purpose': '관측', 'signals': ['visual'], 'analysisRange': selected},
            'transcript': None, 'tracking': None, 'configuration': {**configuration(), 'analysisRangeVersion': 1}}
    def acquire():
        pass
    def release():
        pass
    scan.generate_chunk(store, plan, 'a' * 64, 0, 14.001, 64.001, lambda: None, acquire, release,
                        lambda *args: scan.ScanResponse(events=[]))
    for path, (record, version) in list(store.objects.items()):
        if path.startswith('source-events/') and record['value']['range']['start'] == 14.001:
            record['value']['observations'][0]['end'] = 40  # Inside selection, outside this actual 20-second span.
            record['sha256'] = digest(record['value'])
            store.write_json(path, record, expected=version)
            break
    with pytest.raises(TrackingFailure):
        scan.generate_chunk(store, plan, 'a' * 64, 0, 14.001, 64.001, lambda: None, acquire, release,
                            lambda *args: pytest.fail('Corrupt scoped cache triggered a provider request'))


def test_selected_audio_clock_is_probed_once_per_outer_chunk_under_cpu_lease(monkeypatch, continuous_range):
    store, original, identity = MemoryStore(), source(700), str(uuid.uuid4())
    calls = []
    def probe(url, duration, heartbeat, clock):
        lease, _ = store.read_json('locks/tracking.json')
        assert lease['jobId'] == 'recommendation:' + identity
        heartbeat()
        calls.append(clock)
        return {'origin': 0, 'videoOrigin': .2, 'audioStart': 0, 'audioEnd': duration, 'timelineClock': 'container', 'sampleRate': 16000}
    monkeypatch.setattr(media, 'probe_audio', probe)
    monkeypatch.setattr(scan, 'request', lambda *args: scan.ScanResponse(events=[]))
    selected = {'startSeconds': 295, 'endSeconds': 625}
    jobs.create_job(store, identity, original, {'purpose': '원본 관측', 'signals': ['visual', 'music'], 'analysisRange': selected})
    assert jobs.run_job(store, identity)['state'] == 'completed'
    assert calls == ['container'] * len(analysis_windows(original, {'analysisRange': selected}))


def test_cancellation_during_selected_clock_probe_releases_lease_before_model(monkeypatch, continuous_range):
    store, identity = MemoryStore(), str(uuid.uuid4())
    def probe(url, duration, heartbeat, clock):
        jobs.cancel_job(store, identity)
        heartbeat()
        pytest.fail('Cancellation did not stop the clock probe')
    monkeypatch.setattr(media, 'probe_audio', probe)
    monkeypatch.setattr(scan, 'request', lambda *args: pytest.fail('Cancelled clock probe called model'))
    jobs.create_job(store, identity, source(100), {'purpose': '원본 관측', 'signals': ['visual', 'music'],
                    'analysisRange': {'startSeconds': 0, 'endSeconds': 30}})
    assert jobs.run_job(store, identity)['state'] == 'cancelled'
    lease, _ = store.read_json('locks/tracking.json')
    assert lease['jobId'] is None and continuous_range == []
