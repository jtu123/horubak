from array import array
from decimal import Decimal
import subprocess
import wave

import pytest

from full_stt_media import extract_audio, probe_audio
from full_tracking_store import LocalStore
from media_time import native_time
from recommendation_contract import RecommendationInput
from recommendation_media import collect_event_media, collect_media
from test_full_tracking_job import source
from test_recommendation_audio_clock import mixed_source
from test_recommendation_media import held_source, native_tools


@pytest.mark.parametrize('value', [0, 0.0, 1, 1.0, 29.001, 35999.99, -17.5])
def test_native_time_keeps_ordinary_legacy_argument_text(value):
    assert native_time(value) == str(value)


@pytest.mark.parametrize('value', [5e-5, 1e-7, 1e-20, -1e-7, Decimal('1E-7'), Decimal('-1E-9')])
def test_native_time_uses_exact_fixed_point_without_rounding(value):
    text = native_time(value)
    assert 'e' not in text.lower() and Decimal(text) == Decimal(str(value))


@pytest.mark.parametrize('value', [float('nan'), float('inf'), '-Infinity', True])
def test_native_time_rejects_invalid_numbers(value):
    with pytest.raises(ValueError):
        native_time(value)


@pytest.mark.parametrize('mode', ['sampled', 'continuous'])
@pytest.mark.parametrize('start', [5e-5, 1e-7])
def test_native_accepted_microtime_selection_succeeds_in_both_collectors(tmp_path, mode, start):
    store, original = mixed_source(tmp_path, video_offset=0, tone=29.8)
    selected = {'startSeconds': start, 'endSeconds': start + 30}
    assert RecommendationInput(purpose='합성 정밀도', analysisRange=selected).analysisRange.startSeconds == start
    config = {'capabilities': ['images', 'video', 'audio'], 'selectedSignals': ['speech', 'visual'],
              'framesPerWindow': 2, 'audioSeconds': 20, 'analysisRange': selected}
    pack = (collect_event_media(store, original, [(start, 15)], config, lambda: None) if mode == 'continuous' else
            collect_media(store, original, start, selected['endSeconds'], config, lambda: None))
    assert all(start <= item['start'] < item['end'] <= selected['endSeconds'] for item in pack['evidence'] + pack['observations'])
    assert any(item['mimeType'] == 'video/mp4' for item in pack['parts'])
    assert any(item['mimeType'] == 'audio/wav' for item in pack['parts'])


def test_native_microtime_packet_interval_keeps_a_real_held_frame(tmp_path):
    store, original, _ = held_source(tmp_path, single=True, origin=0)
    selected = {'startSeconds': 5e-5, 'endSeconds': 30.00005}
    pack = collect_media(store, original, selected['startSeconds'], selected['endSeconds'],
                         {'capabilities': ['images'], 'framesPerWindow': 2, 'analysisRange': selected}, lambda: None)
    assert len(pack['evidence']) == 1
    assert pack['evidence'][0]['start'] == selected['startSeconds']
    assert pack['evidence'][0]['end'] == selected['endSeconds']


def impulse_source(tmp_path, rate, impulse):
    ffmpeg, _ = native_tools()
    wave_path = tmp_path / 'impulse.wav'
    samples = array('h', [0]) * rate
    samples[impulse] = 24576
    with wave.open(str(wave_path), 'wb') as audio:
        audio.setparams((1, 2, rate, 0, 'NONE', 'not compressed'))
        audio.writeframes(samples.tobytes())
    store, original = LocalStore(tmp_path / 'objects'), source(32)
    original.update(width=64, height=64)
    path = store.path(original['objectKey'])
    path.parent.mkdir(parents=True)
    subprocess.run([ffmpeg, '-nostdin', '-v', 'error', '-y', '-f', 'lavfi', '-i', 'color=c=black:s=64x64:r=10:d=32',
                    '-i', str(wave_path), '-map', '0:v', '-map', '1:a', '-c:v', 'libx264', '-threads', '1',
                    '-c:a', 'pcm_s16le', '-f', 'mov', str(path)], check=True, timeout=30)
    original.update(size=path.stat().st_size, generation=str(path.stat().st_mtime_ns))
    return store, original


@pytest.mark.parametrize('rate', [16000, 44100, 48000])
@pytest.mark.parametrize('case', ['lower', 'upper', 'empty', 'negative_lower', 'negative_include'])
def test_native_selected_sample_pts_enforce_half_open_boundaries(tmp_path, rate, case):
    impulse = 1 if case == 'upper' else 0
    store, original = impulse_source(tmp_path, rate, impulse)
    with store.source_url(original) as (url, _):
        metadata = probe_audio(url, original['duration'], lambda: None, 'container')
        assert metadata['sampleRate'] == rate
        start, end = (0, 1e-7) if case == 'upper' else (1e-7, 1)
        if case == 'empty':
            end = 2e-7
        if case in {'negative_lower', 'negative_include'}:
            metadata['origin'] = -1e-7
            start = 2e-7 if case == 'negative_lower' else 0
        target = tmp_path / 'selected.wav'
        extract_audio(url, metadata, start, end, target, lambda: None)
        with wave.open(str(target), 'rb') as audio:
            values = array('h', audio.readframes(audio.getnframes()))
        assert values
        peak = max(map(abs, values))
        assert peak > 1000 if case == 'negative_include' else peak == 0
        control = tmp_path / 'control.wav'
        extract_audio(url, {**metadata, 'origin': 0}, 0, 1, control, lambda: None)
        with wave.open(str(control), 'rb') as audio:
            control_values = array('h', audio.readframes(audio.getnframes()))
        assert max(map(abs, control_values)) > 1000
