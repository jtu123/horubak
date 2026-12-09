import copy
import uuid

import pytest
from pydantic import ValidationError

import recommendation_job as jobs
import recommendation_media as media
import recommendation_model as model
from recommendation_contract import RecommendationInput
from recommendation_model import validated_candidates
from recommendation_range import SELECTED_MEDIA_VERSION, analysis_windows
from test_full_tracking_job import MemoryStore, source
from tracking_worker import TrackingFailure


RANGE = {'startSeconds': 150, 'endSeconds': 200}


@pytest.fixture
def configured(monkeypatch):
    config = {'model': 'test-only-model', 'maxCalls': 100, 'maxCostUsd': 1, 'deadlineSeconds': 100,
              'framesPerWindow': 12, 'capabilities': ['images'], 'audioSeconds': 20}
    monkeypatch.setattr(jobs, 'configuration', lambda: config)
    monkeypatch.setenv('RECOMMENDATION_ANALYSIS_RANGE_ENABLED', 'true')
    return config


def create(store, original=None, selected=RANGE):
    identity = str(uuid.uuid4())
    return jobs.create_job(store, identity, original or source(262.757007),
                           {'purpose': '실제 플레이', 'analysisRange': selected})['id']


@pytest.mark.parametrize('selected', [None, {}, {'startSeconds': 150}, {'startSeconds': '150', 'endSeconds': 200},
    {'startSeconds': True, 'endSeconds': 200}, {'startSeconds': 150, 'endSeconds': False},
    {'startSeconds': -1, 'endSeconds': 50}, {'startSeconds': 150, 'endSeconds': 179.999},
    {'startSeconds': 200, 'endSeconds': 150}, {'startSeconds': float('nan'), 'endSeconds': 200},
    {'startSeconds': 150, 'endSeconds': float('inf')}])
def test_invalid_range_contract_is_rejected(selected):
    with pytest.raises(ValidationError):
        RecommendationInput(purpose='실제 플레이', analysisRange=selected)


def test_selected_range_is_fixed_but_omission_remains_legacy_shape():
    value = RecommendationInput(purpose=' 실제 플레이 ', analysisRange=RANGE).model_dump(exclude_none=True)
    assert value['analysisRange'] == RANGE
    legacy = RecommendationInput(purpose='실제 플레이').model_dump(exclude_none=True)
    assert legacy == {'purpose': '실제 플레이', 'signals': ['speech', 'visual'], 'targetCount': 5}


@pytest.mark.parametrize('start,end', [(2.001, 32.001), (1.001, 31.001), (0.001, 30.001)])
def test_exact_thirty_second_decimal_range_is_not_lost_to_float_error(configured, start, end):
    selected = {'startSeconds': start, 'endSeconds': end}
    assert RecommendationInput(purpose='정확한 30초', analysisRange=selected).analysisRange.endSeconds == end
    store = MemoryStore()
    identity = create(store, source(end), selected)
    result = jobs.run_job(store, identity, collect=lambda *_: {'parts': [], 'evidence': [], 'observations': []},
                          recommend=lambda *_: [])
    assert result['state'] == 'completed'
    assert result['processedSeconds'] == end - start
    with pytest.raises(ValueError):
        create(MemoryStore(), source(end - 1e-10), selected)


def test_range_outside_registered_source_or_disabled_has_no_plan_write(configured, monkeypatch):
    store = MemoryStore()
    with pytest.raises(ValueError):
        create(store, selected={'startSeconds': 240, 'endSeconds': 280})
    assert store.objects == {}
    monkeypatch.delenv('RECOMMENDATION_ANALYSIS_RANGE_ENABLED')
    with pytest.raises(TrackingFailure) as caught:
        create(store)
    assert caught.value.code == 'RECOMMENDATION_RANGE_UNSUPPORTED'
    assert store.objects == {}


def test_range_runs_fifty_seconds_with_original_time_and_version_fence(configured):
    store = MemoryStore()
    identity = create(store)
    plan = jobs.plan_for(store, identity)
    assert plan['configuration'] == {**configured, 'analysisRangeVersion': 1,
                                     'analysisMediaVersion': SELECTED_MEDIA_VERSION}
    observed = []

    def collect(_, original, start, end, config, heartbeat):
        heartbeat()
        observed.append((start, end, config['analysisRange']))
        return {'parts': [{'id': 'frame', 'mimeType': 'image/jpeg', 'data': b'fake'}],
                'evidence': [{'id': 'frame', 'kind': 'scene', 'start': 178, 'end': 178.01, 'description': '시험 프레임'}],
                'observations': [{'id': 'frame', 'kind': 'scene', 'start': 178, 'end': 178.01}]}

    def recommend(_, active, pack, start, end, heartbeat):
        heartbeat()
        return validated_candidates({'candidates': [{'startSeconds': 160, 'durationSeconds': 40,
            'title': '시험 실제 플레이', 'reason': '실제 시험 근거', 'evidenceIds': ['frame'], 'claimKind': 'observable'}]},
            pack['evidence'], active['source'], identity, start, end, analysis_range=active['input']['analysisRange'])

    result = jobs.run_job(store, identity, collect=collect, recommend=recommend)
    assert result['state'] == 'completed', result
    assert observed == [(150, 200, RANGE)]
    assert result['duration'] == 262.757007 and result['processedSeconds'] == 50
    assert result['totalChunks'] == result['completedChunks'] == 1
    assert result['scanRanges'] == result['analyzedRanges'] == [{'start': 150, 'end': 200}]
    published = jobs.read_result(store, identity)
    assert published['candidates'][0]['startSeconds'] == 160
    assert published['candidates'][0]['endSeconds'] == 200
    previous = copy.deepcopy(published)
    assert jobs.read_result(store, identity) == previous


@pytest.mark.parametrize('duration,selected,expected', [
    (262.757007, RANGE, [(0, 150, 200)]),
    (625, {'startSeconds': 299, 'endSeconds': 331}, [(0, 299, 300), (1, 300, 331)]),
    (625, {'startSeconds': 595, 'endSeconds': 625}, [(1, 595, 600), (2, 600, 625)]),
    (36000, {'startSeconds': 35970, 'endSeconds': 36000}, [(119, 35970, 36000)]),
])
def test_global_source_grid_includes_short_edges(configured, duration, selected, expected):
    store = MemoryStore()
    identity = create(store, source(duration), selected)
    assert analysis_windows({'duration': duration}, {'analysisRange': selected}) == expected
    seen = []

    def collect(_, original, start, end, config, heartbeat):
        seen.append((start, end))
        return {'parts': [], 'evidence': [], 'observations': []}

    result = jobs.run_job(store, identity, collect=collect, recommend=lambda *_: [])
    assert result['state'] == 'completed', result
    assert seen == [(start, end) for _, start, end in expected]
    assert result['processedSeconds'] == selected['endSeconds'] - selected['startSeconds']
    assert result['completedChunks'] == result['totalChunks'] == len(expected)
    assert result['failedRanges'] == []


def test_decimal_boundaries_do_not_accumulate_progress_beyond_the_request(configured):
    selected = {'startSeconds': 137.63686389746954, 'endSeconds': 28803.802653577408}
    windows = analysis_windows({'duration': 36000}, {'analysisRange': selected})
    manifest = [{'index': index, 'start': start, 'end': end, 'errorCode': None} for index, start, end in windows]
    assert jobs.checkpoint_progress(manifest)['processedSeconds'] == selected['endSeconds'] - selected['startSeconds']
    manifest.pop(1)
    assert jobs.checkpoint_progress(manifest)['processedSeconds'] < selected['endSeconds'] - selected['startSeconds']


def test_legacy_omitted_range_keeps_existing_input_hash(configured):
    store = MemoryStore()
    original, identity = source(625), str(uuid.uuid4())
    jobs.create_job(store, identity, original, {'purpose': '기존 입력'})
    plan = jobs.plan_for(store, identity)
    assert plan['configuration'] == configured
    assert plan['input'] == {'purpose': '기존 입력', 'signals': ['speech', 'visual'], 'targetCount': 5}
    expected = jobs.digest({'source': original, 'input': plan['input'], 'transcript': None,
                            'tracking': None, 'configuration': configured})
    assert plan['inputHash'] == expected


def test_missing_selected_window_cannot_be_forged_as_complete(configured):
    store = MemoryStore()
    identity = create(store, source(625), {'startSeconds': 295, 'endSeconds': 625})
    jobs.update_state(store, identity, {'state': 'completed', 'completedChunks': 3,
        'processedSeconds': 330, 'scanRanges': [{'start': 295, 'end': 625}],
        'analyzedRanges': [{'start': 295, 'end': 625}], 'failedRanges': []})
    with pytest.raises(ValueError, match='Incomplete'):
        jobs.job_status(store, identity)


def test_old_executor_configuration_cannot_process_a_range(configured, monkeypatch):
    store = MemoryStore()
    identity = create(store)
    assert jobs.plan_for(store, identity)['configuration'] != configured
    monkeypatch.setattr(jobs, 'range_configuration', lambda config, _: config)
    calls = []
    result = jobs.run_job(store, identity, collect=lambda *_: calls.append('collect'), recommend=lambda *_: calls.append('model'))
    assert result['state'] == 'failed' and result['error']['code'] == 'CONFIG_CHANGED'
    assert calls == []
    assert not any('/chunks/' in key for key in store.objects)


def test_range_disabled_on_execution_job_stops_before_collection(configured, monkeypatch):
    store = MemoryStore()
    identity = create(store)
    monkeypatch.delenv('RECOMMENDATION_ANALYSIS_RANGE_ENABLED')
    calls = []
    result = jobs.run_job(store, identity, collect=lambda *_: calls.append('collect'), recommend=lambda *_: calls.append('model'))
    assert result['state'] == 'failed' and result['error']['code'] == 'RECOMMENDATION_RANGE_UNSUPPORTED'
    assert result['usage']['calls'] == 0 and not result['resumeAllowed'] and calls == []


@pytest.mark.parametrize('old_marker', [None, 'container-audio-stt-v2'])
def test_prior_selected_media_plan_is_stopped_before_reusing_old_checkpoints(configured, monkeypatch, old_marker):
    current = jobs.range_configuration
    monkeypatch.setattr(jobs, 'range_configuration', lambda config, _: {**config, 'analysisRangeVersion': 1,
                        **({'analysisMediaVersion': old_marker} if old_marker is not None else {})})
    store, original = MemoryStore(), source(262.757007)
    identity = create(store, original)
    frozen_hash = jobs.plan_for(store, identity)['inputHash']
    monkeypatch.setattr(jobs, 'range_configuration', current)
    result = jobs.run_job(store, identity, collect=lambda *_: pytest.fail('Old selected media was decoded'),
                          recommend=lambda *_: pytest.fail('Old selected plan reached the model'))
    assert result['state'] == 'failed' and result['error']['code'] == 'CONFIG_CHANGED'
    assert not result['resumeAllowed'] and result['usage']['calls'] == 0
    assert jobs.plan_for(store, identity)['inputHash'] == frozen_hash


def test_prior_selected_publication_remains_readable_with_unchanged_hash(configured, monkeypatch):
    current = jobs.range_configuration
    monkeypatch.setattr(jobs, 'range_configuration', lambda config, _: {**config, 'analysisRangeVersion': 1})
    store, identity = MemoryStore(), str(uuid.uuid4())
    jobs.create_job(store, identity, source(262.757007), {'purpose': '기존 선택 작업', 'analysisRange': RANGE})
    item = {'id': 'stable-adoption-reference', 'startSeconds': 160, 'endSeconds': 190,
            'title': '기존 후보', 'summary': '기존 근거', 'reason': '기존 근거', 'warnings': [],
            'evidence': [{'id': 'frame-stable', 'kind': 'scene', 'start': 178, 'end': 179, 'description': '관측'}]}
    assert jobs.run_job(store, identity, collect=lambda *_: {'parts': [], 'evidence': [], 'observations': []},
                         recommend=lambda *_: [item])['state'] == 'completed'
    before, _ = store.read_json(jobs.key(identity, 'results/1.json'))
    monkeypatch.setattr(jobs, 'range_configuration', current)
    assert jobs.read_result(store, identity, 1) == before['result']
    assert store.read_json(jobs.key(identity, 'results/1.json'))[0] == before
    assert not jobs.job_status(store, identity)['resumeAllowed']


def test_selected_boundaries_apply_to_frame_video_and_audio_inputs(monkeypatch):
    import numpy as np

    original = source(262.757007)
    seen = []

    def frames(_, start, end, *args):
        seen.append(('frames', start, end))
        for first, last in [(149.5, 151), (178, 178.04), (199.5, 201)]:
            yield first, last, np.zeros((8, 8, 3), dtype=np.uint8)

    def video(_, __, start, end, heartbeat):
        seen.append(('video', start, end))
        return b'fake-video'

    def audio(_, __, start, end, path, heartbeat):
        seen.append(('audio', start, end))
        path.write_bytes(b'fake-audio')

    monkeypatch.setattr(media, 'iter_recommendation_frames', frames)
    monkeypatch.setattr(media, 'extract_video', video)
    monkeypatch.setattr(media, 'probe_audio', lambda *_: {'origin': 0, 'videoOrigin': 0, 'audioStart': 0,
                                                       'audioEnd': original['duration'], 'timelineClock': 'container', 'sampleRate': 16000})
    monkeypatch.setattr(media, 'extract_audio', audio)
    pack = media.collect_media(MemoryStore(), original, 150, 200, {
        'framesPerWindow': 12, 'capabilities': ['images', 'video', 'audio'],
        'audioSeconds': 20, 'selectedSignals': ['visual', 'speech'], 'analysisRange': RANGE}, lambda: None)
    assert seen == [('frames', 150, 200), ('video', 165, 185), ('audio', 165, 185)]
    assert [item['start'] for item in pack['observations'][:3]] == [150, 178, 199.5]
    assert [item['end'] for item in pack['observations'][:3]] == [151, 178.04, 200]
    assert all(150 <= item['start'] < item['end'] <= 200 for item in pack['evidence'] + pack['observations'])
    assert '149.500' not in pack['evidence'][0]['description']


def test_crossing_utterances_are_excluded_and_tracks_keep_only_selected_observations(monkeypatch):
    from test_recommendation_dependencies import dependency

    segments = [
        {'segmentIndex': 0, 'startSeconds': 149, 'endSeconds': 152, 'text': 'outside words before'},
        {'segmentIndex': 1, 'startSeconds': 178, 'endSeconds': 180, 'text': 'inside words'},
        {'segmentIndex': 2, 'startSeconds': 199, 'endSeconds': 201, 'text': 'outside words after'},
    ]
    store, original, reference = dependency(monkeypatch, [{'segments': segments}], kind='speech')
    speech = media.dependency_evidence(store, original, reference, 'speech', 150, 200, analysis_range=RANGE)
    assert len(speech) == 1 and speech[0]['description'] == 'inside words'
    windows = [{'tracks': []} for _ in range(5)]
    windows[2]['tracks'] = [{'id': 'actual-track', 'label': 'person',
                            'observations': [{'time': time} for time in [149, 150, 178, 199.99, 200, 201]]}]
    store, original, reference = dependency(monkeypatch, windows)
    tracks = media.dependency_evidence(store, original, reference, 'track', 150, 200, analysis_range=RANGE)
    assert len(tracks) == 1 and tracks[0]['start'] == 150 and tracks[0]['end'] == 200
    assert 'actual-track' in tracks[0]['id']


@pytest.mark.parametrize('start,duration', [(149, 40), (170, 40), (160, 51)])
def test_candidates_cannot_escape_selected_range(start, duration):
    evidence = [{'id': 'frame', 'kind': 'scene', 'start': 178, 'end': 178.04, 'description': 'observed'}]
    with pytest.raises((TrackingFailure, ValidationError)):
        validated_candidates({'candidates': [{'startSeconds': start, 'durationSeconds': duration,
            'title': '시험', 'reason': '시험 근거', 'evidenceIds': ['frame'], 'claimKind': 'observable'}]},
            evidence, {'duration': 262.757007}, 'job', 150, 200, analysis_range=RANGE)


def test_outside_input_is_rejected_before_sdk_or_budget(monkeypatch):
    calls = []
    monkeypatch.setattr(model.genai, 'Client', lambda **_: calls.append('client'))
    plan = {'id': 'job', 'source': {'duration': 262.757007}, 'configuration': {}, 'input': {'analysisRange': RANGE}}
    pack = {'parts': [], 'observations': [],
            'evidence': [{'id': 'outside', 'kind': 'scene', 'start': 149, 'end': 151, 'description': 'outside'}]}
    with pytest.raises(TrackingFailure) as caught:
        model.generate(MemoryStore(), plan, pack, 150, 200, lambda: None)
    assert caught.value.code == 'EVIDENCE_OUT_OF_RANGE' and calls == []


@pytest.mark.parametrize('code', ['INPUT_TOKEN_LIMIT', 'BUDGET_EXHAUSTED', 'DAILY_BUDGET_EXHAUSTED'])
def test_range_limit_preserves_actual_scan_and_failure_without_later_calls(configured, code):
    store = MemoryStore()
    identity = create(store, source(700), {'startSeconds': 150, 'endSeconds': 650})
    called = []

    def collect(*_):
        return {'parts': [], 'evidence': [], 'observations': []}

    def fail(_, __, ___, start, end, heartbeat):
        called.append((start, end))
        raise TrackingFailure(code, '시험용 한도')

    result = jobs.run_job(store, identity, collect=collect, recommend=fail)
    assert result['state'] == 'failed' and result['error']['code'] == code
    assert called == [(150, 300)]
    assert result['processedSeconds'] == 150 and result['completedChunks'] == 0
    assert result['scanRanges'] == [{'start': 150, 'end': 300}]
    assert result['analyzedRanges'] == []
    assert result['failedRanges'] == [{'start': 150, 'end': 300, 'code': code}]
    assert result['resultVersion'] == 1 and jobs.read_result(store, identity)['candidates'] == []


def test_range_partial_resume_uses_fixed_range_and_reuses_success(configured):
    store = MemoryStore()
    identity = create(store, source(700), {'startSeconds': 295, 'endSeconds': 625})
    visited = []

    def collect(_, __, start, end, config, heartbeat):
        assert config['analysisRange'] == {'startSeconds': 295, 'endSeconds': 625}
        visited.append((start, end))
        return {'parts': [], 'evidence': [], 'observations': []}

    def first(_, __, ___, start, end, heartbeat):
        if start == 300:
            raise TrackingFailure('PROVIDER_RETRYABLE', '시험용 일시 오류')
        return []

    result = jobs.run_job(store, identity, collect=collect, recommend=first)
    assert result['state'] == 'partial' and result['resumeAllowed']
    assert result['processedSeconds'] == 330
    old_result = jobs.read_result(store, identity)
    jobs.resume_job(store, identity)
    result = jobs.run_job(store, identity, collect=collect, recommend=lambda *_: [])
    assert result['state'] == 'completed' and result['processedSeconds'] == 330
    assert visited == [(295, 300), (300, 600), (600, 625), (300, 600)]
    assert jobs.read_result(store, identity, 1) == old_result


def test_installed_sdk_receives_original_range_prompt_and_bounded_evidence(monkeypatch):
    import json
    from test_recommendation_sdk import sdk_fixture

    store, plan, pack, requests = sdk_fixture(monkeypatch, patch={'startSeconds': 160, 'durationSeconds': 40})
    plan['source']['duration'] = 262.757007
    plan['input']['analysisRange'] = RANGE
    pack['evidence'] = [
        {'id': 'frame-one', 'kind': 'scene', 'start': 178, 'end': 178.01, 'description': '시험 프레임'},
        {'id': 'audio-one', 'kind': 'sound', 'start': 165, 'end': 185, 'description': '시험 오디오'},
        {'id': 'video-one', 'kind': 'scene', 'start': 165, 'end': 185, 'description': '시험 영상'},
    ]
    result = model.generate(store, plan, pack, 150, 200, lambda: None)
    assert len(requests) == 2 and result[0]['startSeconds'] == 160 and result[0]['endSeconds'] == 200
    for _, body in requests:
        contexts = []
        for content in body['contents']:
            for part in content['parts']:
                text = part.get('text', '')
                if text.startswith('{'):
                    value = json.loads(text)
                    if 'sourceDuration' in value:
                        contexts.append(value)
        assert len(contexts) == 1
        assert contexts[0]['analysisRange'] == RANGE
        assert contexts[0]['ownerRange'] == {'start': 150, 'end': 200}
        assert contexts[0]['sourceDuration'] == 262.757007
        assert all(150 <= item['start'] < item['end'] <= 200 for item in contexts[0]['evidence'])


@pytest.mark.parametrize('start,end', [(2.001, 32.001), (1.048, 31.048), (0.548, 30.548),
                                     (1.112, 31.112), (1.173, 31.173)])
def test_exact_thirty_second_candidate_survives_publication_precision(configured, start, end):
    selected = {'startSeconds': start, 'endSeconds': end}
    store = MemoryStore()
    identity = create(store, source(end), selected)

    def collect(*_):
        return {'parts': [], 'observations': [], 'evidence': [
            {'id': 'frame', 'kind': 'scene', 'start': 20, 'end': 20.01, 'description': '시험 프레임'}]}

    def recommend(_, active, pack, start, end, heartbeat):
        return validated_candidates({'candidates': [{'startSeconds': start, 'durationSeconds': 30,
            'title': '정확한 30초', 'reason': '실제 시험 근거', 'evidenceIds': ['frame'], 'claimKind': 'observable'}]},
            pack['evidence'], active['source'], identity, start, end, analysis_range=selected)

    result = jobs.run_job(store, identity, collect=collect, recommend=recommend)
    assert result['state'] == 'completed'
    assert jobs.read_result(store, identity)['candidates'][0]['endSeconds'] == end


@pytest.mark.parametrize('overshoot', [1e-12, 1e-10, .0001])
@pytest.mark.parametrize('left,right', [(1.048, 31.048), (30000.548, 30030.548), (35969.548, 35999.548)])
def test_candidate_decimal_precision_does_not_admit_real_range_overshoot(overshoot, left, right):
    selected = {'startSeconds': left, 'endSeconds': right}
    evidence = [{'id': 'frame', 'kind': 'scene', 'start': left + 15, 'end': left + 15.01, 'description': '시험 프레임'}]
    proposals = [(left, 30 + overshoot)]
    if left - overshoot < left:
        proposals.append((left - overshoot, 30))
    for start, duration in proposals:
        with pytest.raises(TrackingFailure, match='실제 근거·시간 조건'):
            validated_candidates({'candidates': [{'startSeconds': start, 'durationSeconds': duration,
                'title': '실제 경계 초과', 'reason': '시험 근거', 'evidenceIds': ['frame'], 'claimKind': 'observable'}]},
                evidence, {'duration': 36000}, 'job', selected['startSeconds'], selected['endSeconds'], analysis_range=selected)


def test_candidate_precision_fix_preserves_omitted_range_arithmetic_and_identity():
    evidence = [{'id': 'frame', 'kind': 'scene', 'start': 20, 'end': 20.01, 'description': '시험 프레임'}]
    candidate = {'startSeconds': 1.048, 'durationSeconds': 30, 'title': '기존 산술',
                 'reason': '시험 근거', 'evidenceIds': ['frame'], 'claimKind': 'observable'}
    result = validated_candidates({'candidates': [candidate]}, evidence, {'duration': 100}, 'job', 0, 100)[0]
    assert result['endSeconds'] == 1.048 + 30
    assert result['id'] == 'candidate-' + jobs.digest({'jobId': 'job', 'start': 1.048,
        'end': 1.048 + 30, 'evidence': ['frame']})


def test_range_cancel_and_resume_cannot_change_frozen_intent(configured):
    store = MemoryStore()
    selected = {'startSeconds': 295, 'endSeconds': 625}
    identity = create(store, source(700), selected)
    original_hash = jobs.plan_for(store, identity)['inputHash']
    called = []

    def cancel(*_):
        jobs.cancel_job(store, identity)
        return {'parts': [], 'evidence': [], 'observations': []}

    result = jobs.run_job(store, identity, collect=cancel, recommend=lambda *_: called.append('model'))
    assert result['state'] == 'cancelled' and called == []
    assert result['input']['analysisRange'] == selected
    jobs.resume_job(store, identity)
    result = jobs.run_job(store, identity, collect=lambda *_: {'parts': [], 'evidence': [], 'observations': []},
                          recommend=lambda *_: [])
    assert result['state'] == 'completed' and result['processedSeconds'] == 330
    assert jobs.plan_for(store, identity)['inputHash'] == original_hash


def test_same_job_identity_cannot_replace_range(configured):
    store = MemoryStore()
    original = source(262.757007)
    identity = create(store, original)
    old_plan = jobs.plan_for(store, identity)
    with pytest.raises(ValueError, match='identity changed'):
        jobs.create_job(store, identity, original, {'purpose': '실제 플레이',
                       'analysisRange': {'startSeconds': 151, 'endSeconds': 201}})
    assert jobs.plan_for(store, identity) == old_plan


def test_legacy_result_read_does_not_recompute_hash_when_range_feature_is_off(configured, monkeypatch):
    from test_recommendation_job import collect, recommend

    store = MemoryStore()
    identity = str(uuid.uuid4())
    jobs.create_job(store, identity, source(100), {'purpose': '기존 원본'})
    result = jobs.run_job(store, identity, collect=collect, recommend=recommend)
    assert result['state'] == 'completed'
    old_result = jobs.read_result(store, identity)
    old_objects = copy.deepcopy(store.objects)
    monkeypatch.delenv('RECOMMENDATION_ANALYSIS_RANGE_ENABLED')
    monkeypatch.setattr(jobs, 'configuration', lambda: {**configured, 'model': 'different-live-profile'})
    assert jobs.read_result(store, identity) == old_result
    assert store.objects == old_objects


def test_readiness_exposes_range_support_only_with_enabled_ready_profile(monkeypatch):
    import recommendation_config as settings

    monkeypatch.setattr(settings, 'configuration', lambda: {
        'model': 'test-only', 'profileVersion': 'test-only', 'capabilities': ['images']})
    monkeypatch.setenv('GEMINI_API_KEY', 'test-only-not-a-real-key')
    monkeypatch.delenv('RECOMMENDATION_ANALYSIS_RANGE_ENABLED', raising=False)
    assert settings.readiness()['analysisRangeVersion'] == 0
    monkeypatch.setenv('RECOMMENDATION_ANALYSIS_RANGE_ENABLED', 'true')
    assert settings.readiness()['analysisRangeVersion'] == 1
    monkeypatch.delenv('GEMINI_API_KEY')
    assert settings.readiness()['configured'] is False and settings.readiness()['analysisRangeVersion'] == 0
