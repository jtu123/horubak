"""Decoded synthetic video proves half-open source boundaries before resampling."""
from decimal import Decimal
import json
import math
import subprocess

import pytest

import recommendation_media as media
from recommendation_media import collect_event_media
from recommendation_scan import scan_spans
from full_tracking_store import LocalStore
from test_full_tracking_job import source
from test_recommendation_media import color_source, native_tools
from tracking_worker import TrackingFailure, probe_source


def decoded_video(tmp_path, payload):
    ffmpeg, ffprobe = native_tools()
    path = tmp_path / 'excerpt.mp4'
    path.write_bytes(payload)
    metadata = json.loads(subprocess.check_output([
        ffprobe, '-v', 'error', '-select_streams', 'v:0', '-show_entries',
        'frame=best_effort_timestamp_time,pkt_duration_time:format=duration', '-of', 'json', str(path),
    ], timeout=30))
    pixels = subprocess.check_output([
        ffmpeg, '-nostdin', '-v', 'error', '-i', str(path), '-vf', 'scale=1:1',
        '-fps_mode', 'passthrough', '-pix_fmt', 'rgb24', '-f', 'rawvideo', 'pipe:1',
    ], timeout=30)
    assert pixels and len(pixels) == 3 * len(metadata['frames'])
    return metadata, list(zip(pixels[::3], pixels[1::3], pixels[2::3]))


@pytest.mark.parametrize('origin,time_base', [
    ('N/A', '1/10240'), ('NaN', '1/10240'), ('Infinity', '1/10240'),
    ('0', '0/10240'), ('0', '1/0'), ('0', '1/2147483648'),
    ('100000000000000000000000000000', '1/10240'),
])
def test_native_video_clock_rejects_invalid_or_unbounded_metadata(monkeypatch, origin, time_base):
    payload = json.dumps({'format': {'start_time': origin}, 'streams': [{'time_base': time_base}]}).encode()

    def probe(command, *, stdout, **kwargs):
        stdout.write(payload)
        return object()

    monkeypatch.setattr(media.subprocess, 'Popen', probe)
    monkeypatch.setattr(media, 'wait_process', lambda process, timeout, guard: guard())
    with pytest.raises(TrackingFailure) as caught:
        media._video_pts_bounds('http://127.0.0.1:18000/synthetic', 10.6, 30, lambda: None)
    assert caught.value.code == 'UNSUPPORTED_TIMELINE'


def test_native_video_clock_caps_probe_output(monkeypatch):
    def probe(command, *, stdout, **kwargs):
        stdout.write(b'x' * 32769)
        return object()

    monkeypatch.setattr(media.subprocess, 'Popen', probe)
    monkeypatch.setattr(media, 'wait_process', lambda process, timeout, guard: guard())
    with pytest.raises(TrackingFailure) as caught:
        media._video_pts_bounds('http://127.0.0.1:18000/synthetic', 10.6, 30, lambda: None)
    assert caught.value.code == 'RESULT_LIMIT'


@pytest.mark.parametrize('origin', [0, 7.5])
@pytest.mark.parametrize('boundary_side', ['before', 'exact', 'after'])
def test_native_sparse_vfr_lower_bound_distinguishes_adjacent_floats(tmp_path, origin, boundary_side):
    ffmpeg, ffprobe = native_tools()
    store, original = LocalStore(tmp_path / 'objects'), source(60)
    original.update(width=64, height=64)
    path = store.path(original['objectKey'])
    path.parent.mkdir(parents=True)
    subprocess.run([
        ffmpeg, '-nostdin', '-v', 'error', '-y', '-f', 'lavfi', '-i', 'color=c=red:s=64x64:r=10:d=10.7',
        '-f', 'lavfi', '-i', 'color=c=blue:s=64x64:r=10:d=49.3', '-filter_complex',
        "[0:v][1:v]concat=n=2:v=1:a=0,select='eq(n,0)+eq(mod(n,10),6)'[out]",
        '-map', '[out]', '-fps_mode', 'passthrough', '-threads', '1', '-c:v', 'libx264',
        '-pix_fmt', 'yuv420p', '-output_ts_offset', str(origin), '-f', 'mp4', str(path),
    ], check=True, timeout=30, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
    original.update(size=path.stat().st_size, generation=str(path.stat().st_mtime_ns))
    metadata = json.loads(subprocess.check_output([
        ffprobe, '-v', 'error', '-select_streams', 'v:0', '-show_entries',
        'stream=time_base:frame=best_effort_timestamp', '-of', 'json', str(path),
    ], timeout=30))
    assert metadata['streams'][0]['time_base'] == '1/10240'
    assert int((Decimal(str(origin)) + Decimal('10.6')) * 10240) in {
        int(frame['best_effort_timestamp']) for frame in metadata['frames']}
    start = {'before': math.nextafter(10.6, -math.inf), 'exact': 10.6,
             'after': math.nextafter(10.6, math.inf)}[boundary_side]
    end = {'before': math.nextafter(30.6, -math.inf), 'exact': 30.6,
           'after': math.nextafter(30.6, math.inf)}[boundary_side]
    with store.source_url(original) as (url, _):
        registered = probe_source(url, max_duration=36000, trusted_http=True)
        assert (registered['width'], registered['height']) == (64, 64)
        clock, first_pts, end_pts = media._video_pts_bounds(url, start, end, lambda: None)
    original['duration'] = registered['duration']
    origin_pts = int(Decimal(str(origin)) * 10240)
    assert clock == Decimal(str(origin))
    assert first_pts == origin_pts + 108544 + (boundary_side == 'after')
    assert end_pts == origin_pts + 313344 + (boundary_side == 'after')
    pack = collect_event_media(store, original, [(start, end)],
                               {'capabilities': ['video'], 'selectedSignals': ['visual'],
                                'analysisRange': {'startSeconds': start, 'endSeconds': start + 30.1}}, lambda: None)
    _, pixels = decoded_video(tmp_path, pack['parts'][0]['data'])
    red_frames = sum(red > 200 and blue < 30 for red, _, blue in pixels)
    assert red_frames == 0 if boundary_side == 'after' else red_frames > 0


@pytest.mark.parametrize('origin', [0, 7.5])
@pytest.mark.parametrize('mode', ['direct', 'target'])
def test_native_fractional_upper_bound_excludes_exact_source_frame(tmp_path, origin, mode):
    ffmpeg, _ = native_tools()
    store, original = LocalStore(tmp_path / 'objects'), source(60)
    original.update(width=64, height=64)
    path = store.path(original['objectKey'])
    path.parent.mkdir(parents=True)
    subprocess.run([
        ffmpeg, '-nostdin', '-v', 'error', '-y', '-f', 'lavfi', '-i', 'color=c=red:s=64x64:r=10:d=30.6',
        '-f', 'lavfi', '-i', 'color=c=blue:s=64x64:r=10:d=29.4',
        '-filter_complex', '[0:v][1:v]concat=n=2:v=1:a=0[out]', '-map', '[out]',
        '-fps_mode', 'passthrough', '-threads', '1', '-c:v', 'libx264', '-pix_fmt', 'yuv420p',
        '-output_ts_offset', str(origin), '-f', 'mp4', str(path),
    ], check=True, timeout=30, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
    original.update(size=path.stat().st_size, generation=str(path.stat().st_mtime_ns))
    ranges = [(11.2, 30.6)] if mode == 'direct' else [(0.6, 15.6), (15.6, 30.6)]
    pack = collect_event_media(store, original, ranges,
                               {'capabilities': ['video'], 'selectedSignals': ['visual'],
                                'analysisRange': {'startSeconds': 0.6, 'endSeconds': 30.6}}, lambda: None)
    for part, (start, end) in zip(pack['parts'], ranges):
        metadata, pixels = decoded_video(tmp_path, part['data'])
        assert all(red > 200 and blue < 30 for red, _, blue in pixels), pixels[-3:]
        assert Decimal(metadata['format']['duration']) <= Decimal(str(end)) - Decimal(str(start))


@pytest.mark.parametrize('origin', [0, 17.5])
@pytest.mark.parametrize('mode', ['scan-tail', 'direct', 'target'])
def test_native_resampling_excludes_source_upper_frame(tmp_path, origin, mode):
    transition = 60 if mode == 'scan-tail' else 30
    store, original, _ = color_source(tmp_path, 90, transition, origin=origin)
    selected = {'startSeconds': 10.6, 'endSeconds': transition}
    ranges = scan_spans(10.6, 60, 90, selected)[-1:] if mode == 'scan-tail' else [(10.6, 30)]
    if mode == 'direct':
        selected['endSeconds'] = 40.6
    if mode == 'target':
        # Final independent verification splits a 30-second target into two excerpts.
        selected = {'startSeconds': 0, 'endSeconds': 30}
        ranges = [(0, 15), (15, 30)]
    pack = collect_event_media(store, original, ranges,
                               {'capabilities': ['video'], 'selectedSignals': ['visual'],
                                'analysisRange': selected}, lambda: None)
    assert [(row['start'], row['end']) for row in pack['evidence']] == ranges
    assert [(row['start'], row['end']) for row in pack['observations']] == ranges
    for part, (start, end) in zip(pack['parts'], ranges):
        metadata, pixels = decoded_video(tmp_path, part['data'])
        assert all(red > 200 and blue < 30 for red, _, blue in pixels), pixels[-3:]
        duration = Decimal(metadata['format']['duration'])
        assert 0 < duration <= Decimal(str(end)) - Decimal(str(start))
        assert len(pixels) <= 161  # Bounded 20-second, 8 fps excerpts.


@pytest.mark.parametrize('origin', [0, 7.5])
def test_native_fractional_lower_bound_keeps_source_time_instead_of_first_frame_time(tmp_path, origin):
    # Source frame 10 is outside; frame 11 is inside. The event at 21 must stay
    # 10.4 seconds after the requested origin, not 10 seconds after frame 11.
    store, original, _ = color_source(tmp_path, 60, 21, origin=origin)
    pack = collect_event_media(store, original, [(10.6, 30)],
                               {'capabilities': ['video'], 'selectedSignals': ['visual'],
                                'analysisRange': {'startSeconds': 10.6, 'endSeconds': 40.6}}, lambda: None)
    metadata, pixels = decoded_video(tmp_path, pack['parts'][0]['data'])
    transition = next(index for index, (red, _, blue) in enumerate(pixels) if blue > 200 and red < 30)
    stamp = Decimal(metadata['frames'][transition]['best_effort_timestamp_time'])
    assert abs(stamp - Decimal('10.4')) <= Decimal('0.125')


@pytest.mark.parametrize('origin', [0, 7.5])
def test_native_first_kept_frame_preserves_gap_from_selected_start(tmp_path, origin):
    store, original, _ = color_source(tmp_path, 60, 11, origin=origin)
    pack = collect_event_media(store, original, [(10.6, 30)],
                               {'capabilities': ['video'], 'selectedSignals': ['visual'],
                                'analysisRange': {'startSeconds': 10.6, 'endSeconds': 40.6}}, lambda: None)
    metadata, pixels = decoded_video(tmp_path, pack['parts'][0]['data'])
    assert all(blue > 200 and red < 30 for red, _, blue in pixels)
    first = Decimal(metadata['frames'][0]['best_effort_timestamp_time'])
    assert abs(first - Decimal('0.4')) <= Decimal('0.125')


@pytest.mark.parametrize('origin', [0, 7.5])
def test_native_submicrosecond_lower_bound_excludes_preceding_frame(tmp_path, origin):
    store, original, _ = color_source(tmp_path, 60, 11, origin=origin)
    pack = collect_event_media(store, original, [(10.0000001, 29.4)],
                               {'capabilities': ['video'], 'selectedSignals': ['visual'],
                                'analysisRange': {'startSeconds': 10.0000001, 'endSeconds': 40.0000001}},
                               lambda: None)
    _, pixels = decoded_video(tmp_path, pack['parts'][0]['data'])
    assert all(blue > 200 and red < 30 for red, _, blue in pixels), pixels[:3]


@pytest.mark.parametrize('failure', ['cancel', 'timeout'])
def test_native_bounded_video_extraction_reaps_child_process(tmp_path, monkeypatch, failure):
    store, original, _ = color_source(tmp_path, 60, 30)
    processes = []
    native_popen, native_wait = media.subprocess.Popen, media.wait_process

    def spawn(*args, **kwargs):
        process = native_popen(*args, **kwargs)
        processes.append(process)
        return process

    def cancel():
        raise TrackingFailure('CANCELLED', 'Synthetic cancellation')

    monkeypatch.setattr(media.subprocess, 'Popen', spawn)
    if failure == 'timeout':
        monkeypatch.setattr(media, 'wait_process', lambda process, timeout, guard:
                            native_wait(process, 0 if timeout == 120 else timeout, guard))
    with store.source_url(original) as (url, _):
        with pytest.raises(TrackingFailure) as caught:
            media.extract_video(url, original, 10.6, 30, cancel if failure == 'cancel' else lambda: None)
    assert caught.value.code == ('CANCELLED' if failure == 'cancel' else 'STT_TIMEOUT')
    assert processes and all(process.poll() is not None for process in processes)
