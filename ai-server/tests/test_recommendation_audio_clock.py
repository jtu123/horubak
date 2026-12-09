"""Native synthetic audio proves selected inputs use the displayed container clock."""
from array import array
import copy
from decimal import Decimal, ROUND_CEILING
from io import BytesIO
import subprocess
import wave

import pytest

import full_stt_job
from full_stt_media import probe_audio
from full_tracking_store import LocalStore
import recommendation_media as media
from test_full_tracking_job import source
from test_recommendation_dependencies import dependency
from test_recommendation_media import native_tools
from recommendation_range import SELECTED_MEDIA_VERSION
from tracking_worker import probe_source


def mixed_source(tmp_path, *, video_offset=.2, audio_offset=0, origin=0, tone=30.06):
    ffmpeg, ffprobe = native_tools()
    store, original = LocalStore(tmp_path / 'objects'), source(32)
    path = store.path(original['objectKey'])
    path.parent.mkdir(parents=True)
    waveform = f'aevalsrc=if(between(t\\,{tone}\\,{tone + .12})\\,0.8*sin(2*PI*1000*t)\\,0):s=16000:d=32'
    subprocess.run([ffmpeg, '-nostdin', '-v', 'error', '-y', '-itsoffset', str(video_offset),
                    '-f', 'lavfi', '-i', 'color=c=red:s=64x64:r=10:d=31.8', '-itsoffset', str(audio_offset),
                    '-f', 'lavfi', '-i', waveform, '-map', '0:v:0', '-map', '1:a:0',
                    '-c:v', 'libx264', '-threads', '1', '-c:a', 'aac', '-output_ts_offset', str(origin),
                    '-avoid_negative_ts', 'disabled', '-use_editlist', '1', '-f', 'mp4', str(path)],
                   check=True, timeout=30, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
    original.update(size=path.stat().st_size, generation=str(path.stat().st_mtime_ns), width=64, height=64)
    with store.source_url(original) as (url, _):
        original['duration'] = probe_source(url, max_duration=36000, trusted_http=True)['duration']
    return store, original


def pcm(pack):
    part = next(item for item in pack['parts'] if item['mimeType'] == 'audio/wav')
    reference = next(item for item in pack['evidence'] if item['id'] == part['id'])
    with wave.open(BytesIO(part['data']), 'rb') as audio:
        assert (audio.getframerate(), audio.getnchannels(), audio.getsampwidth()) == (16000, 1, 2)
        values = array('h', audio.readframes(audio.getnframes()))
    expected = int(((Decimal(str(reference['end'])) - Decimal(str(reference['start']))) * 16000)
                   .to_integral_value(rounding=ROUND_CEILING))
    assert len(values) == expected
    return max(map(abs, values)), reference


@pytest.mark.parametrize('mode', ['legacy', 'continuous', 'continuous-full'])
@pytest.mark.parametrize('video_offset,audio_offset,origin,left,right,tone,has_tone', [
    (.2, 0, 0, 0, 30, 30.06, False),
    (.2, -.2, 0, 0, 30, 30.26, False),
    (.1, 0, 7.5, 0, 30, 30.06, False),
    (.2, 0, 0, .001, 30.001, 30.061, False),
    (.2, 0, 0, 0, 30, .03, True),
    (.2, 31, 0, 0, 30, .06, False),
])
def test_native_selected_pcm_excludes_outside_tone_and_keeps_early_audio(
        tmp_path, mode, video_offset, audio_offset, origin, left, right, tone, has_tone):
    store, original = mixed_source(tmp_path, video_offset=video_offset, audio_offset=audio_offset, origin=origin, tone=tone)
    config = {'capabilities': ['images', 'audio', 'video'], 'framesPerWindow': 2, 'audioSeconds': 20,
              'selectedSignals': ['speech', 'visual'], 'analysisRange': {'startSeconds': left, 'endSeconds': right}}
    if mode == 'continuous-full':
        config.pop('analysisRange')
        config['coverage'] = {'mediaClockVersion': SELECTED_MEDIA_VERSION}
    if has_tone:
        interval = (left, left + 1)
    else:
        interval = (right - 15, right)
    if mode.startswith('continuous'):
        pack = media.collect_event_media(store, original, [interval], config, lambda: None)
    else:
        start = left if has_tone else right - 10
        pack = media.collect_media(store, original, start, right if not has_tone else left + 1, config, lambda: None)
    peak, reference = pcm(pack)
    assert left <= reference['start'] < reference['end'] <= right
    assert peak > 5000 if has_tone else peak < 20
    # A second actual selection demonstrates that the tone is preserved, rather than silenced wholesale.
    positive = {**config, 'analysisRange': {'startSeconds': 2, 'endSeconds': 32}}
    if mode.startswith('continuous'):
        later = media.collect_event_media(store, original, [(30, 32)], positive, lambda: None)
    else:
        later = media.collect_media(store, original, 31, 32, positive, lambda: None)
    later_peak, _ = pcm(later)
    assert later_peak < 20 if has_tone else later_peak > 5000
    with store.source_url(original) as (url, _):
        legacy = probe_audio(url, original['duration'])
        selected = probe_audio(url, original['duration'], lambda: None, 'container')
    assert legacy['origin'] == selected['videoOrigin']
    assert 'timelineClock' not in legacy and selected['timelineClock'] == 'container'
    if mode == 'continuous-full':
        assert pack['_audioTimeline']['timelineClock'] == 'container'
        assert 'analysisRange' not in config


def test_selected_speech_projection_reads_previous_stt_chunk_and_never_changes_stored_rows(monkeypatch):
    boundary = full_stt_job.CHUNK_SECONDS
    selected = {'startSeconds': boundary + .1, 'endSeconds': boundary + 30.1}
    rows = [
        {'segmentIndex': 0, 'startSeconds': boundary - .05, 'endSeconds': boundary, 'text': '이전 전사 청크지만 범위 안'},
        {'segmentIndex': 1, 'startSeconds': boundary - .2, 'endSeconds': boundary - .05, 'text': '투영 후 앞 경계를 넘음'},
        {'segmentIndex': 2, 'startSeconds': boundary + 29.85, 'endSeconds': boundary + 30, 'text': '투영 후 뒤 경계를 넘음'},
    ]
    windows = [{'segments': rows[:2]}, {'segments': rows[2:]}]
    store, original, reference = dependency(monkeypatch, windows, kind='speech', duration=boundary * 2)
    frozen = copy.deepcopy(windows)
    projected = media.dependency_evidence(store, original, reference, 'speech', selected['startSeconds'], selected['endSeconds'],
                                          analysis_range=selected, context_seconds=0, speech_offset=.2)
    assert [(item['start'], item['end'], item['description']) for item in projected] == [
        (boundary + .15, boundary + .2, rows[0]['text'])]
    assert projected[0]['id'] == f'speech-{reference["jobId"]}-0'
    assert windows == frozen
    legacy = media.dependency_evidence(store, original, reference, 'speech', selected['startSeconds'], selected['endSeconds'])
    assert any(item['start'] == rows[0]['startSeconds'] for item in legacy)


def test_selected_negative_pts_probe_checks_overlap_on_container_not_video_clock(monkeypatch):
    import full_stt_media as audio
    replies = {
        'a:0': {'format': {'start_time': '-0.2'}, 'streams': [{'start_time': '-0.2', 'duration': '.1', 'sample_rate': '16000'}]},
        'v:0': {'streams': [{'start_time': '0'}]},
    }
    monkeypatch.setattr(audio, '_probe', lambda url, selector, guard: replies[selector])
    metadata = audio.probe_audio('http://127.0.0.1:18000/private-fixture', 32, lambda: None, 'container')
    assert metadata['origin'] == -.2 and metadata['audioEnd'] == -.1
    assert media.speech_clock_offset(metadata) == .2
