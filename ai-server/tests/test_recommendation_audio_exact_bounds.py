"""Actual PCM samples must respect exact selected bounds at nonzero origins."""
from array import array
from fractions import Fraction
import hashlib
from io import BytesIO
import math
import subprocess
import uuid
import wave

import pytest

import full_stt_media as audio_media
from full_stt_media import extract_audio, probe_audio
from full_tracking_store import LocalStore
from recommendation_contract import CreateInput
import recommendation_job as jobs
from recommendation_media import collect_event_media
from recommendation_range import analysis_bounds
from test_full_tracking_job import source
from test_recommendation_media import native_tools
from tracking_worker import probe_source


def impulse_source(tmp_path, *, origin=7.5, impulse=0):
    ffmpeg, _ = native_tools()
    waveform = tmp_path / 'impulse.wav'
    values = array('h', [0]) * 16000
    values[impulse] = 24576
    with wave.open(str(waveform), 'wb') as audio:
        audio.setparams((1, 2, 16000, 0, 'NONE', 'not compressed'))
        audio.writeframes(values.tobytes())
    store, original = LocalStore(tmp_path / 'objects'), source(32)
    original.update(width=64, height=64)
    path = store.path(original['objectKey'])
    path.parent.mkdir(parents=True)
    subprocess.run([ffmpeg, '-nostdin', '-v', 'error', '-y', '-f', 'lavfi', '-i',
                    'color=c=black:s=64x64:r=10:d=32', '-i', str(waveform), '-map', '0:v', '-map', '1:a',
                    '-threads', '1', '-c:v', 'libx264', '-c:a', 'pcm_s16le', '-output_ts_offset', str(origin),
                    '-avoid_negative_ts', 'disabled', '-use_editlist', '1', '-f', 'mov', str(path)],
                   check=True, timeout=30, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
    original.update(size=path.stat().st_size, generation=str(path.stat().st_mtime_ns),
                    checksum=hashlib.sha256(path.read_bytes()).hexdigest())
    with store.source_url(original) as (url, _):
        original['duration'] = probe_source(url, max_duration=36000, trusted_http=True)['duration']
    return store, original


def pcm(payload, start, end):
    with wave.open(BytesIO(payload), 'rb') as audio:
        assert (audio.getframerate(), audio.getnchannels(), audio.getsampwidth()) == (16000, 1, 2)
        values = array('h', audio.readframes(audio.getnframes()))
    assert len(values) == math.ceil((Fraction(str(end)) - Fraction(str(start))) * 16000)
    return values


@pytest.mark.parametrize('start', [1e-30, 1e-27, 1e-20, 5e-324])
def test_native_registered_tiny_selection_excludes_first_source_sample(tmp_path, monkeypatch, start):
    store, original = impulse_source(tmp_path)
    selected = {'startSeconds': start, 'endSeconds': 30.001}
    request = CreateInput.model_validate({'jobId': str(uuid.uuid4()), 'source': original,
                                        'input': {'purpose': '합성 정밀 경계', 'analysisRange': selected}})
    normalized = request.input.model_dump(exclude_none=True)
    assert analysis_bounds(original, normalized) == (start, 30.001)
    monkeypatch.setenv('RECOMMENDATION_ANALYSIS_RANGE_ENABLED', 'true')
    monkeypatch.setattr(jobs, 'configuration', lambda: {
        'schemaVersion': 1, 'profileVersion': 'native-audio-boundary-test', 'promptVersion': 'purpose-evidence-v2',
        'capabilities': ['images', 'audio', 'video'], 'maxCalls': 20, 'maxCostUsd': 1, 'deadlineSeconds': 100})
    queued = jobs.create_job(store, str(request.jobId), original, normalized)
    assert queued['state'] == 'queued' and queued['usage']['calls'] == 0
    assert queued['input']['analysisRange'] == selected
    config = {'capabilities': ['video', 'audio'], 'selectedSignals': ['speech', 'visual'], 'analysisRange': selected}
    pack = collect_event_media(store, original, [(start, 15), (15, 30.001)], config, lambda: None)
    assert all(start <= item['start'] < item['end'] <= 30.001 for item in pack['evidence'] + pack['observations'])
    audio = next(part for part in pack['parts'] if part['mimeType'] == 'audio/wav')
    assert max(map(abs, pcm(audio['data'], start, 15))) == 0
    # The same native source includes the impulse when the lower bound is exactly zero.
    with store.source_url(original) as (url, _):
        metadata = probe_audio(url, original['duration'], lambda: None, 'container')
        assert metadata['origin'] == 7.5 and metadata['sampleRate'] == 16000
        path = tmp_path / 'include-first.wav'
        extract_audio(url, metadata, 0, 1, path, lambda: None)
    assert max(map(abs, pcm(path.read_bytes(), 0, 1))) == 24576


@pytest.mark.parametrize('origin', [0, 7.5])
@pytest.mark.parametrize('end', [1e-30, 1e-27])
def test_native_tiny_upper_bound_keeps_the_in_range_first_sample(tmp_path, origin, end):
    store, original = impulse_source(tmp_path, origin=origin)
    with store.source_url(original) as (url, _):
        metadata = probe_audio(url, original['duration'], lambda: None, 'container')
        assert metadata['origin'] == origin
        path = tmp_path / 'short.wav'
        extract_audio(url, metadata, 0, end, path, lambda: None)
    assert list(pcm(path.read_bytes(), 0, end)) == [24576]


@pytest.mark.parametrize('start', [1e-30, 5e-324])
def test_native_tiny_start_preserves_the_next_in_range_sample(tmp_path, start):
    store, original = impulse_source(tmp_path, impulse=1)
    with store.source_url(original) as (url, _):
        metadata = probe_audio(url, original['duration'], lambda: None, 'container')
        path = tmp_path / 'next-sample.wav'
        extract_audio(url, metadata, start, 1, path, lambda: None)
    expected = array('h', [0]) * 16000
    # The existing async resampler normalizes a one-tick first PTS to zero.
    # Prove the retained sample survives, rather than silencing all tiny inputs.
    expected[0] = 24576
    assert pcm(path.read_bytes(), start, 1) == expected


@pytest.mark.parametrize('boundary,inside', [('lower', False), ('lower', True), ('upper', False), ('upper', True)])
def test_native_exact_fraction_origin_distinguishes_the_first_sample_at_each_bound(tmp_path, boundary, inside):
    store, original = impulse_source(tmp_path)
    tiny = Fraction(1, 10 ** 30)
    with store.source_url(original) as (url, _):
        metadata = probe_audio(url, original['duration'], lambda: None, 'container')
        metadata['origin'] = Fraction(15, 2) - tiny
        if boundary == 'lower':
            start, end = (tiny if inside else 2 * tiny), 1
        else:
            start, end = 0, (2 * tiny if inside else tiny)
        path = tmp_path / 'fraction.wav'
        extract_audio(url, metadata, start, end, path, lambda: None)
    assert max(map(abs, pcm(path.read_bytes(), start, end))) == (24576 if inside else 0)


@pytest.mark.parametrize('origin,start', [(-.5, .5), (0, 0), (.5, 0)])
def test_native_exact_rebase_preserves_the_output_sample_grid(tmp_path, origin, start):
    store, original = impulse_source(tmp_path, origin=0, impulse=int(max(0, origin) * 16000) + 1)
    with store.source_url(original) as (url, _):
        metadata = probe_audio(url, original['duration'], lambda: None, 'container')
        # Equivalent video clocks exercise signed and nonzero extraction origins.
        metadata['origin'] = origin
        path = tmp_path / 'aligned.wav'
        extract_audio(url, metadata, start, start + 1, path, lambda: None)
        legacy = tmp_path / 'legacy.wav'
        legacy_metadata = {key: value for key, value in metadata.items() if key not in {'timelineClock', 'sampleRate'}}
        extract_audio(url, legacy_metadata, start, start + 1, legacy, lambda: None)
    expected = array('h', [0]) * 16000
    expected[1] = 24576
    assert pcm(path.read_bytes(), start, start + 1) == expected
    assert pcm(legacy.read_bytes(), start, start + 1) == expected


@pytest.mark.parametrize('start,end,rate', [
    (-.1, 1, 16000), (1, 1, 16000), (1, 0, 16000), (0, 36000.1, 16000),
    (0, 304.002, 16000), (0, 1, 0), (0, 1, 768001), (0, 1, True), (0, 1, 16000.),
])
def test_exact_container_bounds_reject_unbounded_inputs_before_decode(tmp_path, monkeypatch, start, end, rate):
    monkeypatch.setattr(audio_media.subprocess, 'Popen', lambda *args, **kwargs: pytest.fail('Native decode started'))
    metadata = {'origin': 7.5, 'audioStart': 7.5, 'audioEnd': 8.5, 'timelineClock': 'container', 'sampleRate': rate}
    path = tmp_path / 'invalid.wav'
    with pytest.raises(ValueError):
        extract_audio('http://127.0.0.1:18000/private-fixture', metadata, start, end, path, lambda: None)
    assert not path.exists()


def test_native_exact_container_cancellation_reaps_decoder(tmp_path, monkeypatch):
    store, original = impulse_source(tmp_path)
    children = []
    real_spawn = audio_media.subprocess.Popen
    def spawn(*args, **kwargs):
        process = real_spawn(*args, **kwargs)
        children.append(process)
        return process
    def cancel():
        raise RuntimeError('selected audio cancelled')
    with store.source_url(original) as (url, _):
        metadata = probe_audio(url, original['duration'], lambda: None, 'container')
        monkeypatch.setattr(audio_media.subprocess, 'Popen', spawn)
        with pytest.raises(RuntimeError, match='selected audio cancelled'):
            extract_audio(url, metadata, 1e-30, 15, tmp_path / 'cancelled.wav', cancel)
    assert children and all(child.poll() is not None for child in children)
