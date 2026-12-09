"""Whole-source continuous generation uses the same displayed media clock."""
import copy

import pytest

import recommendation_scan as scan
from recommendation_range import SELECTED_MEDIA_VERSION
from test_recommendation_refinement import setup, program
from test_recommendation_scan import scan_fixture


def test_new_whole_clock_prepares_audio_once_keeps_input_omitted_and_isolates_cache(monkeypatch):
    store, plan, locks, acquire, release = setup(monkeypatch, duration=32)
    plan['configuration']['capabilities'].append('audio')
    plan['input']['signals'].append('music')
    old_fingerprint = scan.source_fingerprint(plan, 'a' * 64)
    plan['configuration']['coverage'].update(version='continuous-facts-v3', mediaClockVersion=SELECTED_MEDIA_VERSION)
    original_input = copy.deepcopy(plan['input'])
    calls, prepared, configs = [], [], []
    metadata = {'clock': 'prepared'}
    def prepare(*args):
        prepared.append(True)
        return metadata
    monkeypatch.setattr(scan, 'prepare_selected_audio', prepare)
    monkeypatch.setattr(scan, 'speech_clock_offset', lambda value: .2 if value is metadata else 0)
    collect = scan.collect_event_media
    def collect_with_timeline(store, source, ranges, config, guard):
        configs.append(copy.deepcopy(config))
        pack = collect(store, source, ranges, config, guard)
        return {**pack, '_audioTimeline': config.get('_selectedAudioMetadata')}
    monkeypatch.setattr(scan, 'collect_event_media', collect_with_timeline)
    result = scan.generate_chunk(store, plan, 'a' * 64, 0, 0, 32, lambda: None,
                                 acquire, release, program(calls, [(20, 21)], [(10, 11)]))
    assert result['errorCode'] is None and result['candidates']
    assert prepared == [True]
    assert all(config['analysisRange'] == {'startSeconds': 0, 'endSeconds': 32} for config in configs)
    assert all(config['_selectedAudioMetadata'] == metadata for config in configs)
    assert plan['input'] == original_input and 'analysisRange' not in plan['input']
    assert scan.source_fingerprint(plan, 'a' * 64) != old_fingerprint


def test_new_whole_clock_projects_speech_without_changing_stored_dependency(monkeypatch):
    api, store, plan, _, _, _ = scan_fixture(monkeypatch)
    plan['configuration']['coverage']['mediaClockVersion'] = SELECTED_MEDIA_VERSION
    plan['input']['signals'].append('speech')
    plan['transcript'] = {'jobId': 'fixed-dependency', 'sourceSha256': 'a' * 64}
    seen = []
    def dependencies(*args, **kwargs):
        seen.append(kwargs)
        return []
    monkeypatch.setattr(api, 'dependency_evidence', dependencies)
    api._dependency_refs(store, plan, 0, 20, .2)
    assert seen == [{'analysis_range': {'startSeconds': 0, 'endSeconds': plan['source']['duration']}, 'speech_offset': .2}]
    assert 'analysisRange' not in plan['input']


def test_native_new_whole_clock_keeps_early_audio_and_stt_on_container_time(monkeypatch, tmp_path):
    import recommendation_media as media
    from test_recommendation_audio_clock import mixed_source, pcm
    store, original = mixed_source(tmp_path, video_offset=.2, tone=.03)
    _, plan, _, acquire, release = setup(monkeypatch, duration=original['duration'])
    plan['source'] = original
    plan['input']['signals'].append('music')
    plan['configuration']['capabilities'].append('audio')
    plan['configuration']['coverage'].update(version='continuous-facts-v3', mediaClockVersion=SELECTED_MEDIA_VERSION)
    monkeypatch.setattr(scan, 'collect_event_media', media.collect_event_media)
    metadata = scan.prepare_selected_audio(store, original, lambda: None)
    pack = scan._collect(store, plan, [(0, 1)], lambda: None, acquire, release, metadata)
    peak, ref = pcm(pack)
    assert peak > 5000
    assert ref['start'] == 0 and ref['end'] == 1
    assert pack['_audioTimeline']['timelineClock'] == 'container'
    assert media.speech_clock_offset(pack['_audioTimeline']) == pytest.approx(.2)
    assert 'analysisRange' not in plan['input']
