"""Collect real evidence metadata and publish synthetic, bounded proposals."""
import copy
import uuid

import numpy as np
import pytest

import recommendation_job as jobs
import recommendation_media as media
from recommendation_model import validated_candidates
from test_full_tracking_job import MemoryStore, source
from test_recommendation_dependencies import dependency
from tracking_worker import TrackingFailure


@pytest.fixture
def synthetic_media(monkeypatch):
    calls = []

    def frames(_, start, end, *args):
        calls.append(('frames', start, end))
        yield 40., 40.01, np.zeros((8, 8, 3), dtype=np.uint8)

    def video(_, original, start, end, heartbeat):
        heartbeat()
        calls.append(('video', start, end))
        return b'synthetic-video-only'

    def audio(_, metadata, start, end, path, heartbeat):
        heartbeat()
        calls.append(('audio', start, end))
        path.write_bytes(b'synthetic-audio-only')

    monkeypatch.setattr(media, 'iter_recommendation_frames', frames)
    monkeypatch.setattr(media, 'extract_video', video)
    monkeypatch.setattr(media, 'probe_audio', lambda *_: {'origin': 0, 'videoOrigin': 0, 'audioStart': 0,
                                                       'audioEnd': 100, 'timelineClock': 'container', 'sampleRate': 16000})
    monkeypatch.setattr(media, 'extract_audio', audio)
    return calls


@pytest.mark.parametrize('claim,prefix', [('sequence', 'video-'), ('sound', 'audio-')])
@pytest.mark.parametrize('left,right,excerpt_start,excerpt_end,candidate_start', [
    (14.001, 64.001, 29.001, 49.001, 19.001),
    (14.004, 64.004, 29.004, 49.004, 19.004),
    (14.001, 64.002, 29.0015, 49.0015, 19.0015),
])
def test_collected_motion_and_audio_publish_thirty_seconds_at_decimal_evidence_end(
        monkeypatch, synthetic_media, claim, prefix, left, right, excerpt_start, excerpt_end, candidate_start):
    config = {'model': 'synthetic-only', 'maxCalls': 20, 'maxCostUsd': 1, 'deadlineSeconds': 100,
              'framesPerWindow': 1, 'capabilities': ['images', 'video', 'audio'], 'audioSeconds': 20}
    monkeypatch.setattr(jobs, 'configuration', lambda: config)
    monkeypatch.setenv('RECOMMENDATION_ANALYSIS_RANGE_ENABLED', 'true')
    store, identity = MemoryStore(), str(uuid.uuid4())
    selected = {'startSeconds': left, 'endSeconds': right}
    jobs.create_job(store, identity, source(100), {'purpose': '합성 회귀 시험',
                    'signals': ['visual', 'speech', 'music'], 'analysisRange': selected})

    def recommend(_, plan, pack, start, end, heartbeat):
        heartbeat()
        reference = next(item for item in pack['evidence'] if item['id'].startswith(prefix))
        return validated_candidates({'candidates': [{'startSeconds': candidate_start, 'durationSeconds': 30,
            'title': '합성 회귀 후보', 'reason': '수집한 발췌 전체를 포함', 'evidenceIds': [reference['id']],
            'claimKind': claim}]}, pack['evidence'], plan['source'], identity, start, end, analysis_range=selected)

    status = jobs.run_job(store, identity, collect=media.collect_media, recommend=recommend)
    assert status['state'] == 'completed', status
    assert status['candidateCount'] == 1 and status['failedRanges'] == []
    assert synthetic_media == [('frames', left, right), ('video', excerpt_start, excerpt_end),
                               ('audio', excerpt_start, excerpt_end)]
    published = jobs.read_result(store, identity)
    candidate = published['candidates'][0]
    assert (candidate['startSeconds'], candidate['endSeconds']) == (candidate_start, excerpt_end)
    assert candidate['evidence'][0]['start'] == excerpt_start
    assert candidate['evidence'][0]['end'] == excerpt_end
    assert all(left <= item['start'] < item['end'] <= right for item in candidate['evidence'])
    assert jobs.read_result(store, identity) == published


def test_selected_collection_keeps_extraction_metadata_and_observations_identical(synthetic_media):
    selected = {'startSeconds': 14.001, 'endSeconds': 64.001}
    pack = media.collect_media(MemoryStore(), source(100), 14.001, 64.001,
        {'framesPerWindow': 1, 'capabilities': ['images', 'video', 'audio'], 'audioSeconds': 20,
         'selectedSignals': ['visual', 'speech'], 'analysisRange': selected}, lambda: None)
    for prefix in ('video-', 'audio-'):
        reference = next(item for item in pack['evidence'] if item['id'].startswith(prefix))
        observation = next(item for item in pack['observations'] if item['id'] == reference['id'])
        assert (reference['start'], reference['end']) == (29.001, 49.001)
        assert (observation['start'], observation['end']) == (reference['start'], reference['end'])


@pytest.mark.parametrize('claim,kind,prefix', [('sequence', 'scene', 'video-'), ('sound', 'sound', 'audio-')])
def test_precision_does_not_admit_real_evidence_or_candidate_excess(claim, kind, prefix):
    selected = {'startSeconds': 14.001, 'endSeconds': 64.001}
    reference = {'id': prefix + 'synthetic', 'kind': kind, 'start': 29.001, 'end': 49.001,
                 'description': '합성 발췌'}
    proposal = {'startSeconds': 19.001, 'durationSeconds': 30, 'title': '시험 후보', 'reason': '시험 근거',
                'evidenceIds': [reference['id']], 'claimKind': claim}
    # A true 1ps overhang is different from an internal addition artefact.
    reference['end'] += 1e-12
    with pytest.raises(TrackingFailure, match='실제 근거·시간 조건'):
        validated_candidates({'candidates': [proposal]}, [reference], {'duration': 100}, 'job',
                             14.001, 64.001, analysis_range=selected)
    reference['end'] = selected['endSeconds'] + 1e-12
    with pytest.raises(TrackingFailure) as error:
        validated_candidates({'candidates': [proposal]}, [reference], {'duration': 100}, 'job',
                             14.001, 64.001, analysis_range=selected)
    assert error.value.code == 'EVIDENCE_OUT_OF_RANGE'
    reference['end'] = 49.001
    proposal.update(startSeconds=19.001, durationSeconds=45.000000000001)
    with pytest.raises(TrackingFailure, match='실제 근거·시간 조건'):
        validated_candidates({'candidates': [proposal]}, [reference], {'duration': 100}, 'job',
                             14.001, 64.001, analysis_range=selected)


def test_transcript_boundaries_remain_unchanged_and_crossing_text_is_not_clipped(monkeypatch):
    selected = {'startSeconds': 14.001, 'endSeconds': 64.001}
    segments = [{'segmentIndex': index, 'startSeconds': left, 'endSeconds': right, 'text': text}
                for index, (left, right, text) in enumerate([
                    (14.001 - 1e-12, 20, '앞 경계를 넘은 원문'),
                    (14.001, 64.001, '경계 안의 원문'),
                    (60, 64.001 + 1e-12, '뒤 경계를 넘은 원문'),
                ])]
    unchanged = copy.deepcopy(segments)
    store, original, reference = dependency(monkeypatch, [{'segments': segments}, {'segments': []}], kind='speech', duration=100)
    result = media.dependency_evidence(store, original, reference, 'speech', 14.001, 64.001, analysis_range=selected)
    assert [(item['start'], item['end'], item['description']) for item in result] == [(14.001, 64.001, '경계 안의 원문')]
    assert segments == unchanged


def test_omitted_range_retains_legacy_excerpt_arithmetic_and_candidate_identity(synthetic_media):
    original = source(100)
    start, end = 14.001, 64.001
    pack = media.collect_media(MemoryStore(), original, start, end,
        {'framesPerWindow': 1, 'capabilities': ['images', 'video', 'audio'], 'audioSeconds': 20}, lambda: None)
    expected_start = (start + end - 20) / 2
    expected_end = expected_start + 20
    assert synthetic_media == [('frames', 0., 100), ('video', expected_start, expected_end),
                               ('audio', expected_start, expected_end)]
    reference = next(item for item in pack['evidence'] if item['id'].startswith('video-'))
    proposal = {'startSeconds': 19.001, 'durationSeconds': 30, 'title': '기존 후보', 'reason': '기존 산술 유지',
                'evidenceIds': [reference['id']], 'claimKind': 'sequence'}
    candidate = validated_candidates({'candidates': [proposal]}, pack['evidence'], original, 'legacy-job', start, end)[0]
    assert candidate['endSeconds'] == proposal['startSeconds'] + 30
    assert candidate['id'] == 'candidate-' + jobs.digest({'jobId': 'legacy-job', 'start': proposal['startSeconds'],
        'end': proposal['startSeconds'] + 30, 'evidence': [reference['id']]})
