"""Opt-in native SFR-014 evidence; all input and output stays on localhost."""
import json
import math
import os
from pathlib import Path
import socket
import struct
import subprocess
import threading
import time

from fastapi import FastAPI
from fastapi.testclient import TestClient
import pytest

import media_render as media
from auto_crop_render import crop_size
from full_tracking_store import LocalStore
from test_auto_crop_render import automatic_payload
from test_media_render_ffmpeg import tools


def native(arguments, *, cwd=None):
    return subprocess.run(arguments, cwd=cwd, check=True, capture_output=True, timeout=180).stdout


def frames_for(width, height, start, end):
    cw, ch = crop_size(width, height)
    frames = []
    for index in range(math.ceil((end - start) * 30)):
        t = start + index / 30
        if 12 <= t < 13.5:
            frame = {'x': 0, 'y': 0, 'width': 1, 'height': 1, 'mode': 'full', 'reason': 'gap'}
        else:
            marker = 80 + 8 * t if t < 15 else 470 - 5 * (t - 15)
            x = max(0, min(width - cw, int((marker + 20 - cw / 2) / 2 + .5) * 2))
            frame = {'x': x / width, 'y': 0, 'width': cw / width,
                     'height': ch / height, 'mode': 'crop'}
        frames.append(frame)
    return frames


def pixels(ffmpeg, output, seconds, size='180:320'):
    return native([ffmpeg, '-v', 'error', '-ss', str(seconds), '-i', str(output), '-vf', f'scale={size}',
                   '-frames:v', '1', '-pix_fmt', 'rgb24', '-f', 'rawvideo', '-'])


def indexed_pixels(ffmpeg, output, index, size='180:320'):
    return native([ffmpeg, '-v', 'error', '-i', str(output), '-vf', f"select='eq(n,{index})',scale={size}",
                   '-fps_mode', 'passthrough', '-frames:v', '1', '-pix_fmt', 'rgb24', '-f', 'rawvideo', '-'])


def red_center(data, width=180):
    points = [(i // 3 % width, i // 3 // width) for i in range(0, len(data), 3)
              if data[i] > 140 and data[i] > data[i + 1] * 2 and data[i] > data[i + 2] * 2]
    assert points
    return (sum(x for x, _ in points) / len(points), sum(y for _, y in points) / len(points))


def test_actual_crop_marker_cut_fallback_subtitle_audio_and_cleanup(tmp_path, monkeypatch, tools):
    ffmpeg, ffprobe = tools
    for name in ['GOOGLE_API_KEY', 'GEMINI_API_KEY', 'OPENAI_API_KEY', 'ANTHROPIC_API_KEY', 'GOOGLE_APPLICATION_CREDENTIALS']:
        monkeypatch.delenv(name, raising=False)
    actual_connect = socket.socket.connect
    def connect(sock, address):
        assert address[0] in {'127.0.0.1', '::1', 'localhost'}
        return actual_connect(sock, address)
    monkeypatch.setattr(socket.socket, 'connect', connect)
    monkeypatch.setenv('MEDIA_RENDER_ENABLED', '1')
    monkeypatch.setenv('FFMPEG_BINARY', ffmpeg)
    monkeypatch.setenv('FFPROBE_BINARY', ffprobe)
    store = LocalStore(tmp_path / 'store')
    body = automatic_payload()
    original = store.path(body['source']['objectKey'])
    original.parent.mkdir(parents=True, exist_ok=True)
    graph = ("[0:v]drawbox=x=0:y=0:w=iw:h=ih:color=0x102050:t=fill:enable='gte(t,15)',"
             "drawbox=x=0:y=0:w=iw:h=ih:color=white:t=fill:enable='between(t,10.25,10.35)'[bg];"
             "[bg][1:v]overlay=x='if(lt(t,15),80+8*t,470-5*(t-15))':y=130:shortest=1[v]")
    native([ffmpeg, '-v', 'error', '-y', '-f', 'lavfi', '-i', 'color=c=0x303030:size=640x360:rate=30:duration=32',
            '-f', 'lavfi', '-i', 'color=c=red:size=40x80:rate=30:duration=32',
            '-f', 'lavfi', '-i', 'sine=frequency=1000:sample_rate=48000:duration=32',
            '-filter_complex_threads', '1', '-filter_complex', graph, '-map', '[v]', '-map', '2:a',
            '-af', "volume='if(between(t,10.25,10.35),1,0)':eval=frame",
            '-c:v', 'libx264', '-threads', '1', '-crf', '16', '-pix_fmt', 'yuv420p',
            '-c:a', 'aac', '-movflags', '+faststart', '-f', 'mp4', str(original)])
    stat = original.stat()
    body['source'].update(size=stat.st_size, duration=32, generation=str(stat.st_mtime_ns))
    body['cropPlan']['frames'] = frames_for(640, 360, .25, 30.25)
    body['edit'].update(subtitleVisible=True,
                        subtitleSrt='1\n00:00:00,500 --> 00:00:01,500\nCROP QA\n')
    monkeypatch.setattr(media, 'create_store', lambda: store)
    sessions = []
    original_close = media.RenderSession.close
    def close(session):
        sessions.append(session)
        original_close(session)
    monkeypatch.setattr(media.RenderSession, 'close', close)
    lock = threading.Lock()
    app = FastAPI()
    app.include_router(media.create_media_router(lock))
    started = time.monotonic()
    with TestClient(app) as client:
        response = client.post('/api/media/render', json=body)
    elapsed = time.monotonic() - started
    assert response.status_code == 200, response.text[:500] if response.status_code != 200 else ''
    assert len(response.content) == int(response.headers['x-horubak-render-bytes'])
    assert elapsed < media.PROCESSING_TIMEOUT
    assert sessions and not lock.locked() and not sessions[0].directory.exists()
    output = tmp_path / 'auto-crop.mp4'
    output.write_bytes(response.content)
    metadata = json.loads(native([ffprobe, '-v', 'error', '-show_streams', '-show_format', '-of', 'json', str(output)]))
    video = next(stream for stream in metadata['streams'] if stream['codec_type'] == 'video')
    assert (video['width'], video['height'], video['r_frame_rate']) == (1080, 1920, '30/1')
    assert abs(float(video['duration']) - 30) <= 1 / 30
    # Marker follows the center through movement and immediately across the cut.
    marker_centers = []
    for seconds in [.1, 5, 11, 13.5, 14.7, 14.8, 20, 29]:
        data = pixels(ffmpeg, output, seconds)
        cx, cy = red_center(data)
        marker_centers.append([seconds, cx, cy])
        assert abs(cx - 90) <= 3 and abs(cy - 151) <= 3
    fallback = pixels(ffmpeg, output, 12.2)
    assert max(fallback[:3]) < 10
    # A frame before the source 15s cut is grey; the next frame is blue.
    before, after = pixels(ffmpeg, output, 14.7), pixels(ffmpeg, output, 14.8)
    assert abs(before[0] - before[2]) < 10
    assert after[2] - after[0] > 30
    # Verify real pulse onset relative to visible flash, not just container timestamps.
    pcm = native([ffmpeg, '-v', 'error', '-i', str(output), '-vn', '-ac', '1', '-ar', '48000', '-f', 's16le', '-'])
    samples = struct.unpack('<' + 'h' * (len(pcm) // 2), pcm)
    onset = next(i for i, value in enumerate(samples) if abs(value) > 500) / 48000
    flash = next(index / 30 for index in range(297, 308)
                 if sum(indexed_pixels(ffmpeg, output, index)[:3]) > 650)
    assert abs(onset - flash) <= .05
    subtitle_frames = []
    for index, expected in [(14, False), (15, True), (44, True), (45, False)]:
        image = indexed_pixels(ffmpeg, output, index)
        white = sum(1 for i in range(250 * 180 * 3, len(image), 3)
                    if min(image[i:i + 3]) > 180)
        subtitle_frames.append([index, white])
        assert (white > 0) == expected
    directory = os.getenv('TEST_MEDIA_RENDER_EVIDENCE')
    if directory:
        target = Path(directory)
        target.mkdir(parents=True, exist_ok=True)
        (target / 'auto-crop-native.mp4').write_bytes(response.content)
        (target / 'auto-crop-native.json').write_text(json.dumps({'metadata': metadata, 'renderSeconds': elapsed,
            'markerCenters': marker_centers, 'pulseOnsetSeconds': onset, 'flashSampleSeconds': flash,
            'subtitleEndpointFrames': subtitle_frames, 'commandMaxBytes': media.MAX_CROP_COMMAND_BYTES}, indent=2), encoding='utf8')

@pytest.mark.parametrize("source_rate", [pytest.param("30", id="30fps"), pytest.param("60000/1001", id="5994fps")])
def test_maximum_60_seconds_dimensions_and_frame_plan(tmp_path, monkeypatch, tools, source_rate):
    ffmpeg, ffprobe = tools
    monkeypatch.setenv('FFMPEG_BINARY', ffmpeg)
    monkeypatch.setenv('FFPROBE_BINARY', ffprobe)
    store = LocalStore(tmp_path / 'store')
    body = automatic_payload()
    original = store.path(body['source']['objectKey'])
    original.parent.mkdir(parents=True, exist_ok=True)
    generation_started = time.monotonic()
    native([ffmpeg, '-v', 'error', '-y', '-f', 'lavfi', '-i',
            f'color=c=0x304050:size=4096x2160:rate={source_rate}:duration=61',
            '-c:v', 'libx264', '-threads', '1', '-preset', 'ultrafast', '-crf', '28',
            '-pix_fmt', 'yuv420p', '-movflags', '+faststart', '-f', 'mp4', str(original)])
    generation_seconds = time.monotonic() - generation_started
    stat = original.stat()
    body['source'].update(size=stat.st_size, duration=61, width=4096, height=2160,
                          generation=str(stat.st_mtime_ns))
    body['edit']['endSeconds'] = 60.25
    cw, ch = crop_size(4096, 2160)
    frames = []
    for index in range(1800):
        if index % 2:
            frame = {'x': 0, 'y': 0, 'width': 1, 'height': 1, 'mode': 'full', 'reason': 'gap'}
        else:
            frame = {'x': (1000 + index % 100 * 2) / 4096, 'y': 0,
                     'width': cw / 4096, 'height': ch / 2160, 'mode': 'crop'}
        frames.append(frame)
    body['cropPlan'].update(sourceWidth=4096, sourceHeight=2160, endSeconds=60.25, frames=frames)
    value = media.validate_request(body)
    monkeypatch.setattr(media, 'create_store', lambda: store)
    lock = threading.Lock()
    assert lock.acquire(blocking=False)
    session = media.RenderSession(lock, value, directory=tmp_path / 'render')
    started = time.monotonic()
    try:
        session.encode()
        elapsed = time.monotonic() - started
        size = session.output.stat().st_size
        command_size = (session.directory / 'crop-commands.txt').stat().st_size
        temporary = sum(path.stat().st_size for path in session.directory.iterdir() if path.is_file())
        assert elapsed < media.PROCESSING_TIMEOUT
        assert size < media.MAX_OUTPUT_BYTES
        assert command_size <= media.MAX_CROP_COMMAND_BYTES
        assert temporary - size <= media.MAX_CROP_COMMAND_BYTES + media.CHUNK_BYTES
        metadata = json.loads(native([ffprobe, '-v', 'error', '-show_streams', '-of', 'json', str(session.output)]))
        video = next(stream for stream in metadata['streams'] if stream['codec_type'] == 'video')
        assert (video['width'], video['height'], video['r_frame_rate']) == (1080, 1920, '30/1')
        assert abs(float(video['duration']) - 60) <= 1 / 30
        directory = os.getenv('TEST_MEDIA_RENDER_EVIDENCE')
        if directory:
            target = Path(directory)
            target.mkdir(parents=True, exist_ok=True)
            (target / ('auto-crop-maximum.json' if source_rate == '30' else 'auto-crop-maximum-5994.json')).write_text(json.dumps({'sourceDimensions': [4096, 2160],
                'inputGenerationSeconds': generation_seconds, 'sourceFps': source_rate, 'clipSeconds': 60, 'frames': 1800, 'renderSeconds': elapsed,
                'outputBytes': size, 'commandBytes': command_size, 'temporaryBytes': temporary,
                'extraTemporaryBytes': temporary - size, 'metadata': metadata}, indent=2), encoding='utf8')
    finally:
        session.close()
    assert not lock.locked() and not session.directory.exists()

@pytest.mark.parametrize('transform', ['sar2', 'rotation90_sar2'])
def test_actual_display_geometry_after_sar_and_rotation(tmp_path, monkeypatch, tools, transform):
    ffmpeg, ffprobe = tools
    monkeypatch.setenv('FFMPEG_BINARY', ffmpeg)
    monkeypatch.setenv('FFPROBE_BINARY', ffprobe)
    store = LocalStore(tmp_path / 'store')
    body = automatic_payload()
    original = store.path(body['source']['objectKey'])
    original.parent.mkdir(parents=True, exist_ok=True)
    native([ffmpeg, '-v', 'error', '-y', '-f', 'lavfi', '-i', 'color=c=0x303030:size=320x360:rate=5:duration=32',
            '-vf', 'drawbox=x=70:y=130:w=20:h=80:color=red:t=fill,setsar=2', '-c:v', 'libx264',
            '-threads', '1', '-pix_fmt', 'yuv420p', '-movflags', '+faststart', '-f', 'mp4', str(original)])
    if transform == 'rotation90_sar2':
        rotated = original.with_suffix('.rotated.mp4')
        native([ffmpeg, '-v', 'error', '-y', '-display_rotation:v:0', '90', '-i', str(original),
                '-c', 'copy', '-f', 'mp4', str(rotated)])
        rotated.replace(original)
        width, height, x = 360, 640, 0
        expected = (84.75, 239.75)
    else:
        width, height, x = 640, 360, 58
        expected = (90, 151)
    cw, ch = crop_size(width, height)
    stat = original.stat()
    body['source'].update(size=stat.st_size, duration=32, width=width, height=height,
                          generation=str(stat.st_mtime_ns))
    body['cropPlan'].update(sourceWidth=width, sourceHeight=height,
        frames=[{'x': x / width, 'y': 0, 'width': cw / width,
                 'height': ch / height, 'mode': 'crop'} for _ in range(900)])
    value = media.validate_request(body)
    monkeypatch.setattr(media, 'create_store', lambda: store)
    lock = threading.Lock()
    assert lock.acquire(blocking=False)
    session = media.RenderSession(lock, value, directory=tmp_path / 'render')
    try:
        session.encode()
        image = pixels(ffmpeg, session.output, 10)
        cx, cy = red_center(image)
        assert abs(cx - expected[0]) <= 2 and abs(cy - expected[1]) <= 2
        directory = os.getenv('TEST_MEDIA_RENDER_EVIDENCE')
        if directory:
            target = Path(directory)
            target.mkdir(parents=True, exist_ok=True)
            (target / (transform + '-source.mp4')).write_bytes(original.read_bytes())
            (target / (transform + '-output.mp4')).write_bytes(session.output.read_bytes())
            (target / (transform + '-plan.json')).write_text(json.dumps(body['cropPlan']), encoding='utf8')
            (target / (transform + '-geometry.json')).write_text(json.dumps({'displayDimensions': [width, height],
                'markerCenter': [cx, cy], 'independentExpectedCenter': expected,
                'outputViewport': [180, 320], 'displayRotation': 90 if transform == 'rotation90_sar2' else 0,
                'sourceSampleAspectRatio': '2:1'}, indent=2), encoding='utf8')
    finally:
        session.close()
    assert not lock.locked() and not session.directory.exists()

@pytest.mark.parametrize('rate,vfr', [(2, False), (5, False), (5, True)])
def test_native_presentation_time_precedes_output_fps_normalization(tmp_path, monkeypatch, tools, rate, vfr):
    ffmpeg, ffprobe = tools
    monkeypatch.setenv('FFMPEG_BINARY', ffmpeg)
    monkeypatch.setenv('FFPROBE_BINARY', ffprobe)
    store = LocalStore(tmp_path / 'store')
    body = automatic_payload()
    original = store.path(body['source']['objectKey'])
    original.parent.mkdir(parents=True, exist_ok=True)
    graph = ("[0:v]drawbox=x=0:y=0:w=iw:h=ih:color=0x102050:t=fill:enable='gte(t,15)'[bg];"
             "[bg][1:v]overlay=x='if(lt(t,15),80+8*t,470-5*(t-15))':y=130:shortest=1[marked]")
    graph += ";[marked]select='not(eq(mod(n,3),1))'[v]" if vfr else ';[marked]null[v]'
    native([ffmpeg, '-v', 'error', '-y', '-f', 'lavfi', '-i', f'color=c=0x303030:size=640x360:rate={rate}:duration=32',
            '-f', 'lavfi', '-i', f'color=c=red:size=40x80:rate={rate}:duration=32',
            '-filter_complex_threads', '1', '-filter_complex', graph, '-map', '[v]', '-fps_mode', 'vfr',
            '-c:v', 'libx264', '-threads', '1', '-crf', '16', '-pix_fmt', 'yuv420p',
            '-movflags', '+faststart', '-f', 'mp4', str(original)])
    stat = original.stat()
    body['source'].update(size=stat.st_size, duration=32, generation=str(stat.st_mtime_ns))
    body['cropPlan']['frames'] = frames_for(640, 360, .25, 30.25)
    value = media.validate_request(body)
    monkeypatch.setattr(media, 'create_store', lambda: store)
    lock = threading.Lock()
    assert lock.acquire(blocking=False)
    session = media.RenderSession(lock, value, directory=tmp_path / 'render')
    comparisons = []
    try:
        session.encode()
        for index in [0, 1, 7, 8, 14, 22, 23, 350, 352, 353, 440, 442, 443, 444, 457, 458, 459, 800]:
            source_frame = math.floor((.25 + index / 30) * rate + 1e-7)
            if vfr and source_frame % 3 == 1:
                source_frame -= 1
            source_time = source_frame / rate
            plan_index = max(0, min(899, math.ceil((source_time - .25) * 30 - .0001)))
            crop = body['cropPlan']['frames'][plan_index]
            marker = 80 + 8 * source_time if source_time < 15 else 470 - 5 * (source_time - 15)
            expected = ((marker + 19.5) / 640 * 180 if crop['mode'] == 'full'
                        else (marker + 19.5 - crop['x'] * 640) / (crop['width'] * 640) * 180)
            image = indexed_pixels(ffmpeg, session.output, index)
            actual_x, actual_y = red_center(image)
            assert abs(actual_x - expected) <= 1.8
            assert (max(image[:3]) < 10) == (crop['mode'] == 'full')
            comparisons.append({'outputFrameIndex': index, 'sourceFrameTime': source_time,
                'planFrameIndex': plan_index, 'mode': crop['mode'], 'observedMarkerX': actual_x,
                'independentExpectedMarkerX': expected})
        # Source cut at 15s is displayed by the first output sample after it.
        for index in [443, 444]:
            image = indexed_pixels(ffmpeg, session.output, index)
            assert image[2] - image[0] > 30
            cx, _ = red_center(image)
            assert abs(cx - 90) <= 1.8
        directory = os.getenv('TEST_MEDIA_RENDER_EVIDENCE')
        if directory:
            target = Path(directory)
            target.mkdir(parents=True, exist_ok=True)
            label = f'lowfps-{rate}' + ('-vfr' if vfr else '')
            (target / (label + '-source.mp4')).write_bytes(original.read_bytes())
            (target / (label + '-output.mp4')).write_bytes(session.output.read_bytes())
            (target / (label + '-plan.json')).write_text(json.dumps(body['cropPlan']), encoding='utf8')
            (target / (label + '-comparisons.json')).write_text(json.dumps(comparisons, indent=2), encoding='utf8')
    finally:
        session.close()
    assert not lock.locked() and not session.directory.exists()
