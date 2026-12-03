import copy
import math

import pytest

import full_stt_job
import full_tracking_job
from recommendation_media import dependency_evidence
from test_full_tracking_job import source
from tracking_worker import TrackingFailure


def dependency(monkeypatch, windows, *, kind='track', duration=262.757007):
    original = source(duration)
    reference = {'jobId': '721592a3-4bfc-4bd1-a718-331ca6f0dcb0', 'sourceSha256': 'a' * 64}
    module = full_stt_job if kind == 'speech' else full_tracking_job
    monkeypatch.setattr(module, 'job_status', lambda *_: {
        'state': 'completed', 'sourceSha256': reference['sourceSha256'], 'totalChunks': len(windows)})
    monkeypatch.setattr(module, 'plan_for', lambda *_: {'source': original})
    monkeypatch.setattr(module, 'read_window', lambda _, __, start: windows[int(start // module.CHUNK_SECONDS)])
    return object(), original, reference


def test_track_dependencies_bound_1095_refs_with_temporal_and_representative_coverage(monkeypatch):
    windows = []
    for index in range(5):
        begin = index * full_tracking_job.CHUNK_SECONDS
        tracks = [{'id': f'weak-{number:03}', 'label': '선수',
                   'observations': [{'time': begin + 10 + step * .001} for step in range(4)]}
                  for number in reversed(range(215))]
        for identity, stamps in (
            ('tied-z', [2, 4, 6, 8]), ('span-rich', [1, 6, 12, 18]),
            ('tied-a', [2, 4, 6, 8]), ('observation-rich', [2, 2.25, 2.5, 2.75, 3]),
        ):
            tracks.append({'id': identity, 'label': '선수', 'observations': [{'time': begin + stamp} for stamp in stamps]})
        windows.append({'tracks': tracks})
    assert sum(len(window['tracks']) for window in windows) == 1095
    unchanged = copy.deepcopy(windows)
    store, original, reference = dependency(monkeypatch, windows)
    result = dependency_evidence(store, original, reference, 'track', 0, original['duration'])
    assert len(result) == 24
    expected = [f'track-{reference["jobId"]}-{identity}-{index}'
                for identity in ('observation-rich', 'span-rich', 'tied-a', 'tied-z') for index in range(5)]
    expected += [f'track-{reference["jobId"]}-weak-000-{index}' for index in range(4)]
    assert [item['id'] for item in result] == expected
    genuine = {f'track-{reference["jobId"]}-{track["id"]}-{index}': track
               for index, window in enumerate(windows) for track in window['tracks']}
    for item in result:
        track = genuine[item['id']]
        stamps = [point['time'] for point in track['observations']]
        assert item['start'] == min(stamps)
        assert item['end'] == min(original['duration'], max(stamps) + .5)
        assert item['description'] == '선수 — 표본 추적이며 신원/사건 인식이 아닙니다.'
    assert windows == unchanged
    for window in windows:
        window['tracks'].reverse()
    assert dependency_evidence(store, original, reference, 'track', 0, original['duration']) == result


def test_absent_dependency_has_no_evidence():
    assert dependency_evidence(None, None, None, 'track', 0, 300) == []


def test_tracking_observations_outside_context_are_not_selected(monkeypatch):
    windows = [{'tracks': []} for _ in range(5)]
    windows[1]['tracks'] = [{'id': 'before', 'observations': [{'time': 70}]}]
    windows[3]['tracks'] = [{'id': 'after', 'observations': [{'time': 230}]}]
    store, original, reference = dependency(monkeypatch, windows, duration=300)
    assert dependency_evidence(store, original, reference, 'track', 150, 160) == []


def test_zero_context_tracks_intersect_actual_sample_intervals_without_dropping_long_tracks(monkeypatch):
    tracks = [
        {'id': 'long-lived', 'observations': [{'time': stamp} for stamp in [0, 50.2, 55, 59.9, 90]]},
        {'id': 'left-boundary', 'observations': [{'time': 49.8}]},
        {'id': 'outside-before', 'observations': [{'time': 49.5}]},
        {'id': 'outside-after', 'observations': [{'time': 60}]},
    ]
    windows = [{'tracks': tracks}, {'tracks': []}]
    store, original, reference = dependency(monkeypatch, windows, duration=120)
    unchanged = copy.deepcopy(windows)
    result = dependency_evidence(store, original, reference, 'track', 50, 60, context_seconds=0)
    assert [(row['id'].split('-')[-2], row['start'], row['end']) for row in result] == [
        ('lived', 50.2, 60), ('boundary', 50, 50.3)]
    assert all('표본 추적이며 신원/사건 인식이 아닙니다.' in row['description'] for row in result)
    assert windows == unchanged
    legacy = dependency_evidence(store, original, reference, 'track', 50, 60)
    assert len(legacy) == 4 and any(row['start'] == 0 for row in legacy)


def test_zero_context_tracking_keeps_24_ref_cap(monkeypatch):
    tracks = [{'id': str(index), 'observations': [{'time': 55}]} for index in range(100)]
    store, original, reference = dependency(monkeypatch, [{'tracks': tracks}], duration=60)
    assert len(dependency_evidence(store, original, reference, 'track', 50, 60, context_seconds=0)) == 24


def test_zero_context_tracking_retains_sample_display_crossing_dependency_chunk_boundary(monkeypatch):
    boundary = full_tracking_job.CHUNK_SECONDS
    windows = [{'tracks': [{'id': 'crossing', 'observations': [{'time': boundary - .2}]}]}, {'tracks': []}]
    store, original, reference = dependency(monkeypatch, windows, duration=2 * boundary)
    result = dependency_evidence(store, original, reference, 'track', boundary, boundary + 5, context_seconds=0)
    assert len(result) == 1
    assert result[0]['start'] == boundary and result[0]['end'] == boundary + .3


@pytest.mark.parametrize('failure', ['state', 'sha', 'source', 'window'])
def test_zero_context_tracking_keeps_dependency_validation(monkeypatch, failure):
    store, original, reference = dependency(monkeypatch, [{'tracks': []}], duration=60)
    if failure == 'state':
        monkeypatch.setattr(full_tracking_job, 'job_status', lambda *_: {
            'state': 'partial', 'sourceSha256': reference['sourceSha256'], 'totalChunks': 1})
    elif failure == 'sha':
        monkeypatch.setattr(full_tracking_job, 'job_status', lambda *_: {
            'state': 'completed', 'sourceSha256': 'b' * 64, 'totalChunks': 1})
    elif failure == 'source':
        monkeypatch.setattr(full_tracking_job, 'plan_for', lambda *_: {'source': {**original, 'generation': 'changed'}})
    else:
        monkeypatch.setattr(full_tracking_job, 'read_window', lambda *_: None)
    with pytest.raises(TrackingFailure) as error:
        dependency_evidence(store, original, reference, 'track', 50, 60, context_seconds=0)
    assert error.value.code == 'DEPENDENCY_CHANGED'


def test_all_133_speech_segments_and_their_text_remain_unchanged(monkeypatch):
    duration = 262.757007
    segments = [{'segmentIndex': index, 'startSeconds': index * duration / 133,
                 'endSeconds': (index + 1) * duration / 133 - .01,
                 'text': '가' * 10 + ('나' if index < 94 else '')} for index in range(133)]
    assert sum(len(segment['text']) for segment in segments) == 1424
    windows = [{'segments': segments} for _ in range(math.ceil(duration / full_stt_job.CHUNK_SECONDS))]
    unchanged = copy.deepcopy(windows)
    store, original, reference = dependency(monkeypatch, windows, kind='speech', duration=duration)
    result = dependency_evidence(store, original, reference, 'speech', 0, duration)
    assert len(result) == 133
    assert [item['description'] for item in result] == [segment['text'] for segment in segments]
    assert [item['id'] for item in result] == [f'speech-{reference["jobId"]}-{index}' for index in range(133)]
    assert windows == unchanged


@pytest.mark.parametrize('limit', ['count', 'characters'])
def test_raw_tracking_resource_limits_are_checked_before_selection(monkeypatch, limit):
    count, label = (2001, '') if limit == 'count' else (600, '가' * 100)
    raw_characters = count * len(label + ' — 표본 추적이며 신원/사건 인식이 아닙니다.')
    assert (count > 2000 and raw_characters <= 60000) if limit == 'count' else (count <= 2000 and raw_characters > 60000)
    windows = [{'tracks': [{'id': str(index), 'label': label, 'observations': [{'time': 1}]} for index in range(count)]}]
    store, original, reference = dependency(monkeypatch, windows, duration=60)
    with pytest.raises(TrackingFailure) as error:
        dependency_evidence(store, original, reference, 'track', 0, 60)
    assert error.value.code == 'RESULT_LIMIT'
