import os
import json
from pathlib import Path
import re
import shutil
import subprocess
import tempfile
import time
import uuid

import pytest

from full_tracking_store import LocalStore
from recommendation_media import collect_media
import recommendation_media as media
import recommendation_job as jobs
from tracking_worker import TrackingFailure
from test_recommendation_job import recommend
from test_full_tracking_job import source


def native_tools():
    ffmpeg = os.getenv('FFMPEG_BINARY') or shutil.which('ffmpeg')
    ffprobe = os.getenv('FFPROBE_BINARY') or shutil.which('ffprobe')
    if not ffmpeg or not ffprobe:
        pytest.skip('Actual FFmpeg/FFprobe are required for the native media check')
    return ffmpeg, ffprobe


@pytest.mark.parametrize('position', [0, 50])
def test_output_limit_uses_file_size_when_the_current_cursor_is_behind_the_writer(monkeypatch, position):
    monkeypatch.setattr(media, 'wait_process', lambda process, timeout, heartbeat: heartbeat())
    with tempfile.TemporaryFile() as output:
        output.write(b'x' * 101)
        output.seek(position)
        with pytest.raises(TrackingFailure) as caught:
            media._wait_frame_process(object(), time.monotonic() + 5, lambda: None, [(output, 100)])
        assert caught.value.code == 'RESULT_LIMIT'
        assert output.tell() == position


@pytest.mark.parametrize('position', [0, 50])
def test_output_size_monitor_preserves_the_cursor_on_an_in_limit_file(monkeypatch, position):
    monkeypatch.setattr(media, 'wait_process', lambda process, timeout, heartbeat: heartbeat())
    with tempfile.TemporaryFile() as output:
        output.write(b'x' * 100)
        output.seek(position)
        media._wait_frame_process(object(), time.monotonic() + 5, lambda: None, [(output, 100)])
        assert output.tell() == position


def color_source(tmp_path, duration, transition, *, variable=False, origin=0):
    ffmpeg, ffprobe = native_tools()
    original = source(duration)
    original.update(width=64, height=64)
    store = LocalStore(tmp_path / 'objects')
    path = store.path(original['objectKey'])
    path.parent.mkdir(parents=True)
    rate = 10 if variable else 1
    filters = '[0:v][1:v]concat=n=2:v=1:a=0'
    if variable:
        filters += ",select='eq(n,0)+eq(n,49)+eq(n,50)+eq(mod(n,37),0)'"
    filters += '[out]'
    subprocess.run([ffmpeg, '-nostdin', '-v', 'error', '-y', '-f', 'lavfi', '-i',
                    f'color=c=red:s=64x64:r={rate}:d={transition}', '-f', 'lavfi', '-i',
                    f'color=c=blue:s=64x64:r={rate}:d={duration-transition}', '-filter_complex', filters,
                    '-map', '[out]', '-fps_mode', 'passthrough', '-threads', '1', '-c:v', 'libx264',
                    '-pix_fmt', 'yuv420p', '-output_ts_offset', str(origin), '-f', 'mp4', str(path)], check=True, timeout=30,
                   stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
    info = json.loads(subprocess.check_output([ffprobe, '-v', 'error', '-select_streams', 'v:0',
                                              '-show_entries', 'format=start_time,duration:frame=best_effort_timestamp_time',
                                              '-of', 'json', str(path)], timeout=30))
    original.update(size=path.stat().st_size, generation=str(path.stat().st_mtime_ns),
                    duration=duration)
    return store, original, [float(row['best_effort_timestamp_time']) - float(info['format']['start_time'])
                             for row in info['frames']]


@pytest.mark.parametrize('duration,transition,start,end', [
    (300, 10, 0, 300), (360, 125, 180, 240), (305, 241, 300, 305),
])
def test_sparse_samples_match_the_original_frame_time(tmp_path, duration, transition, start, end):
    import cv2
    import numpy as np
    store, original, input_times = color_source(tmp_path, duration, transition)
    pack = collect_media(store, original, start, end,
                         {'framesPerWindow': 12, 'capabilities': ['images']}, lambda: None)
    samples = {row['id']: row for row in pack['evidence']}
    images = [row for row in pack['parts'] if row['mimeType'] == 'image/jpeg']
    assert len(images) == 12
    for image in images:
        stamp = samples[image['id']]['start']
        assert min(abs(stamp - input_time) for input_time in input_times) < .001
        bgr = cv2.imdecode(np.frombuffer(image['data'], dtype=np.uint8), cv2.IMREAD_COLOR).mean(axis=(0, 1))
        assert (bgr[2] > 180 and bgr[0] < 30) if stamp < transition else (bgr[0] > 180 and bgr[2] < 30)


def test_variable_rate_samples_preserve_selected_input_pts(tmp_path):
    import cv2
    import numpy as np
    store, original, input_times = color_source(tmp_path, 35, 5, variable=True)
    pack = collect_media(store, original, 0, original['duration'],
                         {'framesPerWindow': 12, 'capabilities': ['images']}, lambda: None)
    samples = {row['id']: row for row in pack['evidence']}
    images = [row for row in pack['parts'] if row['mimeType'] == 'image/jpeg']
    assert 1 <= len(images) <= 12
    assert len(samples) == len(images)
    for image in images:
        stamp = samples[image['id']]['start']
        assert min(abs(stamp - input_time) for input_time in input_times) < .001
        bgr = cv2.imdecode(np.frombuffer(image['data'], dtype=np.uint8), cv2.IMREAD_COLOR).mean(axis=(0, 1))
        assert (bgr[2] > 180 and bgr[0] < 30) if stamp < 5 else (bgr[0] > 180 and bgr[2] < 30)


def test_nonzero_input_pts_remain_on_zero_based_original_timeline(tmp_path):
    import cv2
    import numpy as np
    store, original, input_times = color_source(tmp_path, 35, 5, origin=7)
    pack = collect_media(store, original, 0, original['duration'],
                         {'framesPerWindow': 12, 'capabilities': ['images']}, lambda: None)
    samples = {row['id']: row for row in pack['evidence']}
    assert min(row['start'] for row in samples.values()) == 0
    for image in pack['parts']:
        stamp = samples[image['id']]['start']
        assert min(abs(stamp - input_time) for input_time in input_times) < .001
        bgr = cv2.imdecode(np.frombuffer(image['data'], dtype=np.uint8), cv2.IMREAD_COLOR).mean(axis=(0, 1))
        assert (bgr[2] > 180 and bgr[0] < 30) if stamp < 5 else (bgr[0] > 180 and bgr[2] < 30)


@pytest.fixture(scope='module')
def bframe_gap_source(tmp_path_factory):
    ffmpeg, ffprobe = native_tools()
    store = LocalStore(tmp_path_factory.mktemp('bframe-gap') / 'objects')
    original = source(1050)
    original.update(width=64, height=64)
    path = store.path(original['objectKey'])
    path.parent.mkdir(parents=True)
    subprocess.run([ffmpeg, '-nostdin', '-v', 'error', '-y', '-f', 'lavfi', '-i',
                    'testsrc2=s=64x64:r=1:d=10', '-vf',
                    "setpts='if(lt(N,4),N,if(eq(N,4),200,450+(N-5)*150))'",
                    '-fps_mode', 'passthrough', '-threads', '1', '-c:v', 'libx264',
                    '-pix_fmt', 'yuv420p', '-f', 'mp4', str(path)], check=True, timeout=30,
                   stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
    metadata = json.loads(subprocess.check_output([ffprobe, '-v', 'error', '-show_entries',
                        'format=duration:stream=has_b_frames:packet=pts_time,duration_time',
                        '-of', 'json', str(path)], timeout=30))
    assert metadata['streams'][0]['has_b_frames'] > 0
    assert sorted(float(packet['pts_time']) for packet in metadata['packets']) == [
        0, 1, 2, 3, 200, 450, 600, 750, 900, 1050]
    # FFmpeg 8+ MP4 muxers derive packet/container durations from DTS gaps, so the
    # intended 1-second-packet fixture can only be written by the image's FFmpeg (5.1).
    if float(metadata['format']['duration']) != 1050 or any(float(packet['duration_time']) != 1 for packet in metadata['packets']):
        pytest.skip('This FFmpeg muxer cannot write the 1-second-packet B-frame fixture; run with the Docker image FFmpeg')
    decoded = subprocess.run([ffmpeg, '-nostdin', '-v', 'error', '-i', str(path), '-map', '0:v:0',
                              '-an', '-fps_mode', 'passthrough', '-f', 'null', '-'], check=True, timeout=30,
                             stdout=subprocess.DEVNULL, stderr=subprocess.PIPE)
    assert not decoded.stderr
    original.update(size=path.stat().st_size, generation=str(path.stat().st_mtime_ns))
    return store, original


def showinfo_duration_format(monkeypatch, duration_format):
    if duration_format == 'native':
        return
    native_wait = media._wait_frame_process
    def rewrite(process, deadline, heartbeat, outputs):
        native_wait(process, deadline, heartbeat, outputs)
        if len(outputs) == 2 and outputs[-1][1] == 65536:
            diagnostic = outputs[-1][0]
            diagnostic.seek(0)
            replacement = b'' if duration_format == 'missing' else b' duration: 0 duration_time:0'
            payload = re.sub(rb'\s+duration:\s*-?\d+\s+duration_time:\S+', replacement, diagnostic.read())
            diagnostic.seek(0)
            diagnostic.write(payload)
            diagnostic.truncate()
    monkeypatch.setattr(media, '_wait_frame_process', rewrite)


@pytest.mark.parametrize('duration_format', ['native', 'missing', 'zero'])
def test_bframe_gap_preserves_observed_frames_without_inventing_display_time(bframe_gap_source, monkeypatch, duration_format):
    store, original = bframe_gap_source
    showinfo_duration_format(monkeypatch, duration_format)
    native_lookup = media._covering_video_packet
    lookups = []
    def lookup(*args, **kwargs):
        lookups.append(args[1])
        return native_lookup(*args, **kwargs)
    monkeypatch.setattr(media, '_covering_video_packet', lookup)
    pack = collect_media(store, original, 0, 300, {'framesPerWindow': 12, 'capabilities': ['images']}, lambda: None)
    assert sorted(item['start'] for item in pack['evidence']) == [0, 200]
    assert len(pack['parts']) == len(pack['observations']) == 2
    assert {item['id'] for item in pack['parts']} == {item['id'] for item in pack['evidence']}
    assert {item['id'] for item in pack['observations']} == {item['id'] for item in pack['evidence']}
    assert all(0 < item['end'] - item['start'] <= 1 for item in pack['evidence'])
    assert lookups == [210]


def test_bframe_gap_with_no_observed_frame_still_fails(bframe_gap_source):
    store, original = bframe_gap_source
    with pytest.raises(TrackingFailure) as caught:
        collect_media(store, original, 300, 360, {'framesPerWindow': 12, 'capabilities': ['images']}, lambda: None)
    assert caught.value.code == 'INCOMPLETE_VIDEO'


@pytest.mark.parametrize('failure', ['TIMEOUT', 'CANCELLED', 'RESULT_LIMIT', 'INVALID_VIDEO', 'UNSUPPORTED_TIMELINE'])
def test_future_frame_does_not_hide_lookup_errors(bframe_gap_source, monkeypatch, failure):
    import numpy as np
    store, original = bframe_gap_source
    frame = np.zeros((64, 64, 3), dtype=np.uint8)
    def read(url, target, *args):
        return (0., .001, frame) if target == 0 else (450., 450.001, frame)
    def lookup(*args):
        raise TrackingFailure(failure, 'Explicit lookup failure')
    monkeypatch.setattr(media, '_read_recommendation_frame', read)
    monkeypatch.setattr(media, '_covering_video_packet', lookup)
    with pytest.raises(TrackingFailure) as caught:
        collect_media(store, original, 0, 300, {'framesPerWindow': 12, 'capabilities': ['images']}, lambda: None)
    assert caught.value.code == failure


@pytest.mark.parametrize('observed', [False, True])
def test_empty_decode_is_not_a_future_frame_even_with_valid_uncovering_packets(bframe_gap_source, monkeypatch, observed):
    import numpy as np
    store, original = bframe_gap_source
    frame = np.zeros((64, 64, 3), dtype=np.uint8)
    def read(url, target, *args):
        return (0., .001, frame) if observed and target == 0 else None
    monkeypatch.setattr(media, '_read_recommendation_frame', read)
    replace_packet_output(monkeypatch, b'packet|pts=200|duration=1\nstream|time_base=1/1\n')
    with pytest.raises(TrackingFailure) as caught:
        collect_media(store, original, 0, 300, {'framesPerWindow': 12, 'capabilities': ['images']}, lambda: None)
    assert caught.value.code == 'INCOMPLETE_VIDEO'


@pytest.mark.parametrize('duration', [None, '0', '-1', 'NaN', 'Infinity'])
def test_future_frame_does_not_hide_invalid_duration_among_valid_packets(bframe_gap_source, monkeypatch, duration):
    store, original = bframe_gap_source
    malformed = 'packet|pts=200' + ('' if duration is None else f'|duration={duration}')
    replace_packet_output(monkeypatch, ('packet|pts=0|duration=1\n' + malformed + '\nstream|time_base=1/1\n').encode())
    with pytest.raises(TrackingFailure) as caught:
        collect_media(store, original, 0, 300, {'framesPerWindow': 12, 'capabilities': ['images']}, lambda: None)
    assert caught.value.code == 'INCOMPLETE_VIDEO'


def held_source(tmp_path, *, variable=False, single=False, origin=0, audio_tail=False, middle=False):
    ffmpeg, ffprobe = native_tools()
    duration = 1800 if middle else 1000 if single else 42 if variable else 35
    original = source(1000 if audio_tail else duration)
    original.update(width=64, height=64)
    store = LocalStore(tmp_path / 'objects')
    path = store.path(original['objectKey'])
    path.parent.mkdir(parents=True)
    command = [ffmpeg, '-nostdin', '-v', 'error', '-y', '-f', 'lavfi', '-i',
               f'color=c=red:s=64x64:r=1/{900 if middle else duration if single else 7}:d={duration if single or middle else 35}']
    if audio_tail:
        command += ['-f', 'lavfi', '-i', 'anullsrc=r=16000:cl=mono:d=1000', '-c:a', 'aac']
    if variable:
        command += ['-vf', "setpts='if(lt(N,4),N,5)'", '-bf', '0', '-bsf:v', 'setts=duration=7/TB']
    command += ['-fps_mode', 'passthrough', '-threads', '1', '-c:v', 'libx264', '-pix_fmt', 'yuv420p',
                '-output_ts_offset', str(origin), '-f', 'mp4', str(path)]
    subprocess.run(command, check=True, timeout=30, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
    info = json.loads(subprocess.check_output([ffprobe, '-v', 'error', '-select_streams', 'v:0',
                                              '-show_entries', 'format=start_time:frame=best_effort_timestamp_time,duration_time,pkt_duration_time',
                                              '-of', 'json', str(path)], timeout=30))
    timeline = [(float(row['best_effort_timestamp_time']) - float(info['format']['start_time']),
                 float(row.get('duration_time', row.get('pkt_duration_time')))) for row in info['frames']]
    assert timeline[-1] == ((900., 900.) if middle else (0., 1000.) if single else (35. if variable else 28., 7.))
    original.update(size=path.stat().st_size, generation=str(path.stat().st_mtime_ns))
    return store, original, timeline


@pytest.mark.parametrize('variable,single,origin', [(False, False, 0), (True, False, 0), (False, True, 0), (False, True, 7)])
def test_held_last_frame_keeps_its_actual_pts_and_display_range(tmp_path, variable, single, origin):
    store, original, timeline = held_source(tmp_path, variable=variable, single=single, origin=origin)
    start = 900 if single else 0
    pack = collect_media(store, original, start, original['duration'],
                         {'framesPerWindow': 12, 'capabilities': ['images']}, lambda: None)
    frames = [item for item in pack['parts'] if item['mimeType'] == 'image/jpeg']
    assert 1 <= len(frames) <= 12
    observations = {item['id']: item for item in pack['observations']}
    evidence = {item['id']: item for item in pack['evidence']}
    assert set(observations) == set(evidence) == {item['id'] for item in frames}
    assert any(item['start'] == timeline[-1][0] and item['end'] == original['duration'] for item in evidence.values())
    for item in evidence.values():
        assert any(abs(item['start'] - pts) < .000001 and item['end'] <= pts + duration + .000001
                   for pts, duration in timeline)
        assert item['start'] < item['end'] <= original['duration']


def test_audio_only_tail_does_not_extend_the_last_video_frame(tmp_path):
    store, original, _ = held_source(tmp_path, audio_tail=True)
    with pytest.raises(TrackingFailure) as caught:
        collect_media(store, original, 900, 1000, {'framesPerWindow': 12, 'capabilities': ['images']}, lambda: None)
    assert caught.value.code == 'INCOMPLETE_VIDEO'


def test_held_frame_covering_a_middle_window_is_not_replaced_by_a_future_frame(tmp_path):
    store, original, _ = held_source(tmp_path, middle=True)
    pack = collect_media(store, original, 300, 600, {'framesPerWindow': 12, 'capabilities': ['images']}, lambda: None)
    assert len(pack['parts']) == len(pack['evidence']) == 1
    assert pack['evidence'][0]['start'] == 0
    assert pack['evidence'][0]['end'] == 660


def test_valid_packet_metadata_does_not_hide_an_empty_decode(tmp_path, monkeypatch):
    store, original, _ = held_source(tmp_path)
    native_popen = subprocess.Popen
    def empty_decode(arguments, **kwargs):
        if Path(arguments[0]).stem.lower() == 'ffmpeg':
            arguments = list(arguments)
            arguments[arguments.index('-frames:v') + 1] = '0'
        return native_popen(arguments, **kwargs)
    monkeypatch.setattr(media.subprocess, 'Popen', empty_decode)
    with pytest.raises(TrackingFailure) as caught:
        collect_media(store, original, 0, 35, {'framesPerWindow': 12, 'capabilities': ['images']}, lambda: None)
    assert caught.value.code == 'INCOMPLETE_VIDEO'


@pytest.mark.parametrize('variable,single,origin', [(False, False, 0), (True, False, 0), (False, True, 7)])
@pytest.mark.parametrize('duration_format', ['missing', 'zero'])
def test_held_frames_work_without_ffmpeg_showinfo_duration(tmp_path, monkeypatch, variable, single, origin, duration_format):
    showinfo_duration_format(monkeypatch, duration_format)
    test_held_last_frame_keeps_its_actual_pts_and_display_range(tmp_path, variable, single, origin)


def replace_packet_output(monkeypatch, payload):
    native_wait = media._wait_frame_process
    def rewrite(process, deadline, heartbeat, outputs):
        native_wait(process, deadline, heartbeat, outputs)
        if len(outputs) == 1 and outputs[0][1] == 131072:
            output = outputs[0][0]
            output.seek(0)
            output.write(payload)
            output.truncate()
    monkeypatch.setattr(media, '_wait_frame_process', rewrite)


@pytest.mark.parametrize('duration', [None, '0', '-1', 'NaN', 'Infinity'])
def test_packet_fallback_requires_a_proven_positive_display_duration(tmp_path, monkeypatch, duration):
    store, original, _ = held_source(tmp_path, single=True)
    record = 'packet|pts=0' + ('' if duration is None else f'|duration={duration}')
    replace_packet_output(monkeypatch, (record + '\nstream|time_base=1/1\n').encode())
    with pytest.raises(TrackingFailure) as caught:
        collect_media(store, original, 900, 1000, {'framesPerWindow': 12, 'capabilities': ['images']}, lambda: None)
    assert caught.value.code == 'INCOMPLETE_VIDEO'


@pytest.mark.parametrize('payload', [b'x' * 131073, b'packet|pts=0|duration=1000\n' * 4097 + b'stream|time_base=1/1\n'],
                         ids=['byte-limit', 'packet-limit'])
def test_packet_fallback_enforces_byte_and_packet_limits(tmp_path, monkeypatch, payload):
    store, original, _ = held_source(tmp_path, single=True)
    replace_packet_output(monkeypatch, payload)
    with pytest.raises(TrackingFailure) as caught:
        collect_media(store, original, 900, 1000, {'framesPerWindow': 12, 'capabilities': ['images']}, lambda: None)
    assert caught.value.code == 'RESULT_LIMIT'


def force_running_poll_for_timeout(monkeypatch, child):
    native_poll = child.poll
    def running_once():
        # Real FFprobe/FFmpeg may finish before the waiter polls. Exercise its
        # running branch past the 1ms grace using the waiter's own clock; Windows
        # can have 15.6ms ticks. Restore real polling before termination/reap.
        monkeypatch.setattr(child, 'poll', native_poll)
        grace_end = time.monotonic() + .001
        while time.monotonic() <= grace_end:
            time.sleep(.001)
        return None
    monkeypatch.setattr(child, 'poll', running_once)


@pytest.mark.parametrize('failure', ['CANCELLED', 'TIMEOUT'])
def test_packet_fallback_reaps_native_process_on_cancel_or_timeout(tmp_path, monkeypatch, failure):
    store, original, _ = held_source(tmp_path, single=True)
    native_popen, native_wait = subprocess.Popen, media._wait_frame_process
    children = []
    def launch(arguments, **kwargs):
        child = native_popen(arguments, **kwargs)
        if Path(arguments[0]).stem.lower() in ('ffprobe', 'ffmpeg'):
            children.append((arguments, child))
        return child
    def wait(child, deadline, heartbeat, outputs):
        if outputs[0][1] == 131072 and failure == 'TIMEOUT':
            deadline = 0
            force_running_poll_for_timeout(monkeypatch, child)
        return native_wait(child, deadline, heartbeat, outputs)
    def heartbeat():
        if children and '-read_intervals' in children[-1][0] and failure == 'CANCELLED':
            raise TrackingFailure('CANCELLED', 'Packet lookup cancellation test')
    monkeypatch.setattr(media.subprocess, 'Popen', launch)
    monkeypatch.setattr(media, '_wait_frame_process', wait)
    with pytest.raises(TrackingFailure) as caught:
        collect_media(store, original, 900, 1000, {'framesPerWindow': 12, 'capabilities': ['images']}, heartbeat)
    assert caught.value.code == failure
    assert len(children) == 3
    assert '-read_intervals' in children[-1][0]
    assert children[-1][0][children[-1][0].index('-read_intervals') + 1].endswith('%+#4096')
    assert all(child.poll() is not None for _, child in children)


@pytest.mark.parametrize('failure', ['CANCELLED', 'TIMEOUT'])
def test_frame_extraction_reaps_native_process_on_cancel_or_timeout(tmp_path, monkeypatch, failure):
    store, original, _ = color_source(tmp_path, 35, 5)
    native_popen = subprocess.Popen
    native_wait = media._wait_frame_process
    children = []
    def launch(arguments, **kwargs):
        child = native_popen(arguments, **kwargs)
        if Path(arguments[0]).stem.lower() in ('ffprobe', 'ffmpeg'):
            children.append((arguments, child))
        return child
    def wait(child, deadline, heartbeat, outputs):
        if Path(children[-1][0][0]).stem.lower() == 'ffmpeg' and failure == 'TIMEOUT':
            deadline = 0
            force_running_poll_for_timeout(monkeypatch, child)
        return native_wait(child, deadline, heartbeat, outputs)
    def heartbeat():
        if children and Path(children[-1][0][0]).stem.lower() == 'ffmpeg' and failure == 'CANCELLED':
            raise TrackingFailure('CANCELLED', 'Native extraction cancellation test')
    monkeypatch.setattr(media.subprocess, 'Popen', launch)
    monkeypatch.setattr(media, '_wait_frame_process', wait)
    with pytest.raises(TrackingFailure) as caught:
        collect_media(store, original, 0, 35, {'framesPerWindow': 12, 'capabilities': ['images']}, heartbeat)
    assert caught.value.code == failure
    assert len(children) == 2, 'The actual FFprobe and first FFmpeg must have started'
    assert all(child.poll() is not None for _, child in children)


@pytest.mark.parametrize('audio', [False, True])
def test_real_bounded_frames_and_optional_audio(tmp_path, monkeypatch, audio):
    ffmpeg = os.getenv('FFMPEG_BINARY') or shutil.which('ffmpeg')
    ffprobe = os.getenv('FFPROBE_BINARY') or shutil.which('ffprobe')
    if not ffmpeg or not ffprobe:
        pytest.skip('Actual FFmpeg/FFprobe are required for the native media check')
    original = source(35)
    original.update(width=320, height=180)
    store = LocalStore(tmp_path / 'objects')
    path = store.path(original['objectKey'])
    path.parent.mkdir(parents=True)
    command = [ffmpeg, '-nostdin', '-v', 'error', '-y', '-f', 'lavfi', '-i', 'testsrc=size=320x180:rate=6:duration=35']
    if audio:
        command += ['-f', 'lavfi', '-i', 'sine=frequency=500:sample_rate=16000:duration=35', '-c:a', 'aac']
    command += ['-threads', '1', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-f', 'mp4', str(path)]
    subprocess.run(command, check=True, timeout=30, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
    original.update(size=path.stat().st_size, generation=str(path.stat().st_mtime_ns))
    config = {'framesPerWindow': 12, 'audioSeconds': 20, 'capabilities': ['images', 'audio', 'video'],
              'model': 'test-only-no-provider-request', 'maxCalls': 10, 'maxCostUsd': 1, 'deadlineSeconds': 100}
    pack = collect_media(store, original, 0, 35, config, lambda: None)
    images = [item for item in pack['parts'] if item['mimeType'] == 'image/jpeg']
    sounds = [item for item in pack['parts'] if item['mimeType'] == 'audio/wav']
    assert len(images) == 12
    assert len(sounds) == int(audio)
    clips = [item for item in pack['parts'] if item['mimeType'] == 'video/mp4']
    assert len(clips) == 1 and len(clips[0]['data']) < 4 * 1024 * 1024
    assert all(item['data'].startswith(b'\xff\xd8') for item in images)
    assert all(0 <= item['start'] < item['end'] <= 35 for item in pack['observations'])
    monkeypatch.setattr(jobs, 'configuration', lambda: config)
    identity = str(uuid.uuid4())
    jobs.create_job(store, identity, original, {'purpose': '합성 표본의 시각 장면'})
    completed = jobs.run_job(store, identity, recommend=recommend)
    assert completed['state'] == 'completed' and completed['processedSeconds'] == 35, completed.get('error')
    assert len(jobs.read_result(store, identity)['candidates']) == 1
