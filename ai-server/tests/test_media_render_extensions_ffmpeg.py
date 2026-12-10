"""Local-only native evidence for clip assembly and actual libass highlighting."""
import json
import hashlib
import os
from pathlib import Path
import struct
import subprocess
import threading
import socket
import time

import pytest
from fastapi import HTTPException
from fastapi import FastAPI
from fastapi.testclient import TestClient

import media_render as media
from media_render_captions import build_ass
from full_tracking_store import LocalStore
from test_media_render_extensions import assembly_payload, canonical_payload
from test_media_render_ffmpeg import tools


@pytest.fixture(autouse=True)
def local_native_only(monkeypatch, tools):
    for name in ["GOOGLE_API_KEY", "GEMINI_API_KEY", "OPENAI_API_KEY", "ANTHROPIC_API_KEY", "GOOGLE_APPLICATION_CREDENTIALS"]:
        monkeypatch.delenv(name, raising=False)
    actual_popen, actual_connect = subprocess.Popen, socket.socket.connect

    def popen(arguments, *args, **kwargs):
        assert arguments[0] in tools or str(arguments[0]).lower() == "taskkill"
        return actual_popen(arguments, *args, **kwargs)

    def connect(sock, address):
        assert address[0] in {"127.0.0.1", "::1", "localhost"}, "external connections forbidden"
        return actual_connect(sock, address)

    monkeypatch.setattr(subprocess, "Popen", popen)
    monkeypatch.setattr(socket.socket, "connect", connect)


def native(arguments, *, cwd=None):
    return subprocess.run(arguments, cwd=cwd, check=True, capture_output=True, timeout=180).stdout


def frame(ffmpeg, output, seconds, size="384:288"):
    return native([ffmpeg, "-v", "error", "-ss", str(seconds), "-i", str(output), "-vf", f"scale={size}",
                   "-frames:v", "1", "-pix_fmt", "rgb24", "-f", "rawvideo", "-"])


def evidence(name, value):
    directory = os.getenv("TEST_MEDIA_RENDER_EVIDENCE")
    if directory:
        target = Path(directory)
        target.mkdir(parents=True, exist_ok=True)
        (target / name).write_bytes(value)


def test_actual_assembly_b_then_a_scene_and_audio_junction(tmp_path, monkeypatch, tools):
    ffmpeg, ffprobe = tools
    monkeypatch.setenv("MEDIA_RENDER_ENABLED", "1")
    monkeypatch.setenv("FFMPEG_BINARY", ffmpeg)
    monkeypatch.setenv("FFPROBE_BINARY", ffprobe)
    store = LocalStore(tmp_path / "originals")
    body = assembly_payload()
    original = store.path(body["source"]["objectKey"])
    original.parent.mkdir(parents=True, exist_ok=True)
    native([ffmpeg, "-v", "error", "-y", "-f", "lavfi", "-i", "color=c=red:size=256x144:rate=5:duration=60",
            "-f", "lavfi", "-i", "sine=frequency=440:sample_rate=48000:duration=60",
            "-f", "lavfi", "-i", "color=c=blue:size=256x144:rate=5:duration=60",
            "-f", "lavfi", "-i", "sine=frequency=880:sample_rate=48000:duration=60",
            "-filter_complex", "[0:v][1:a][2:v][3:a]concat=n=2:v=1:a=1[v][a]", "-map", "[v]", "-map", "[a]",
            "-c:v", "libx264", "-threads", "1", "-pix_fmt", "yuv420p", "-c:a", "aac", "-movflags", "+faststart", "-f", "mp4", str(original)])
    stat = original.stat()
    body["source"].update(size=stat.st_size, duration=120, width=256, height=144, generation=str(stat.st_mtime_ns))
    body["clips"][0]["edit"].update(startSeconds=80, endSeconds=110)
    body["clips"][1]["edit"].update(startSeconds=20, endSeconds=50)
    monkeypatch.setattr(media, "create_store", lambda: store)
    sessions = []
    original_close = media.AssemblySession.close

    def close(session):
        sessions.append(session)
        original_close(session)

    monkeypatch.setattr(media.AssemblySession, "close", close)
    lock = threading.Lock()
    app = FastAPI()
    app.include_router(media.create_media_router(lock))
    with TestClient(app) as client:
        response = client.post("/api/media/render-assembly", json=body)
    assert response.status_code == 200, response.text[:500] if response.status_code != 200 else ""
    assert len(response.content) == int(response.headers["x-horubak-render-bytes"])
    assert not lock.locked() and sessions and not sessions[0].directory.exists()
    output = tmp_path / "assembly-b80-110-a20-50.mp4"
    output.write_bytes(response.content)
    metadata = json.loads(native([ffprobe, "-v", "error", "-show_streams", "-show_format", "-of", "json", str(output)]))
    video = next(stream for stream in metadata["streams"] if stream["codec_type"] == "video")
    audio = next(stream for stream in metadata["streams"] if stream["codec_type"] == "audio")
    assert video["codec_name"] == "h264" and video["r_frame_rate"] == "30/1"
    assert (video["width"], video["height"]) == (1920, 1080)
    assert abs(float(video["duration"]) - 60) <= .1
    assert audio["codec_name"] == "aac" and audio["sample_rate"] == "48000" and audio["channels"] == 2
    for seconds, blue in [(1, True), (29.9, True), (30.1, False), (59, False)]:
        red, green, actual_blue = frame(ffmpeg, output, seconds, "1:1")
        assert (actual_blue > 200 and red < 30) if blue else (red > 200 and actual_blue < 30)
    frequencies = []
    for seconds in [1, 29.8, 30.2, 59]:
        pcm = native([ffmpeg, "-v", "error", "-ss", str(seconds), "-i", str(output), "-t", "0.1", "-vn", "-ac", "1",
                      "-ar", "48000", "-f", "s16le", "-"])
        samples = struct.unpack("<" + "h" * (len(pcm) // 2), pcm)
        frequency = sum(left <= 0 < right for left, right in zip(samples, samples[1:])) / (len(samples) / 48000)
        frequencies.append(frequency)
    assert all(abs(actual - expected) < 20 for actual, expected in zip(frequencies, [880, 880, 440, 440]))
    evidence(output.name, response.content)
    evidence("assembly-probe.json", json.dumps({"metadata": metadata, "toneHz": frequencies}, indent=2).encode())
    evidence("assembly-source-sha256.txt", hashlib.sha256(original.read_bytes()).hexdigest().encode())


def test_actual_ass_active_gaps_short_words_keyword_and_literal_commands(tmp_path, tools):
    ffmpeg, _ = tools
    body = canonical_payload()
    body["edit"].update(subtitleSize=22, subtitleBold=False, subtitleHighlightKeywords=["한국어"],
                        subtitleHighlightColor="#ff0000")
    body["edit"]["captionSegments"] = [
        {"startSeconds": .2, "endSeconds": 2.7, "text": "한국어 어절",
         "words": [{"startSeconds": .6, "endSeconds": 1.4, "text": "한국어"},
                   {"startSeconds": 2.001, "endSeconds": 2.005, "text": "어절"}]},
        {"startSeconds": 2.8, "endSeconds": 3.9, "text": "중괄호 {\\pos(1,2)} \\N \\n \\h 끝\n둘째 줄 한국어", "words": []}]
    edit = media.validate_request(body).edit
    outputs = []
    for enabled in [True, False]:
        edit.subtitleWordHighlight = enabled
        ass = build_ass(edit)
        name = f"caption-{enabled}.ass"
        (tmp_path / name).write_text(ass, encoding="utf-8")
        output = tmp_path / f"highlight-{enabled}.mp4"
        filters = (f"subtitles=filename={name}:force_style='FontName=Noto Sans CJK KR,FontSize=22,"
                   "PrimaryColour=&H00ffffff,Bold=0,Alignment=2,MarginV=40'")
        native([ffmpeg, "-v", "error", "-y", "-f", "lavfi", "-i", "color=c=black:size=384x288:rate=30:duration=4",
                "-vf", filters, "-c:v", "libx264", "-crf", "0", "-threads", "1", "-pix_fmt", "yuv444p", str(output)], cwd=tmp_path)
        outputs.append(output)
        evidence(name, ass.encode("utf-8"))
        evidence(output.name, output.read_bytes())
    on, off = outputs
    for second in [.4, 1.8, 2.03, 3.2]:
        assert frame(ffmpeg, on, second) == frame(ffmpeg, off, second)
    assert frame(ffmpeg, on, .9) != frame(ffmpeg, off, .9)
    # Red keyword pixels persist during the gap, while actual underline changes.
    pixels = frame(ffmpeg, off, 1.8)
    assert sum(red > 100 and green < 50 and blue < 50 for red, green, blue in zip(pixels[::3], pixels[1::3], pixels[2::3])) > 20
    # The unsafe command string remains visible at the bottom instead of moving
    # to (1,2), hiding the following text, or introducing literal \N newlines.
    pixels = frame(ffmpeg, on, 3.2)
    top = pixels[:384 * 100 * 3]
    bottom = pixels[384 * 100 * 3:]
    assert max(top) < 10 and max(bottom) > 100
    visible_rows = [row for row in range(288) if max(pixels[row * 384 * 3:(row + 1) * 384 * 3]) > 100]
    assert sum(right > left + 1 for left, right in zip(visible_rows, visible_rows[1:])) >= 1
    evidence("highlight-active.ppm", b"P6\n384 288\n255\n" + frame(ffmpeg, on, .9))
    evidence("highlight-gap.ppm", b"P6\n384 288\n255\n" + frame(ffmpeg, on, 1.8))
    evidence("highlight-literals.ppm", b"P6\n384 288\n255\n" + pixels)
    for name, second in [("active", .9), ("gap", 1.8), ("literals", 3.2)]:
        evidence(f"highlight-{name}.png", native([ffmpeg, "-v", "error", "-ss", str(second), "-i", str(on),
                                                "-frames:v", "1", "-c:v", "png", "-f", "image2pipe", "-"]))


def test_actual_ass_base_font_size_and_position_match_legacy_srt(tmp_path, tools):
    ffmpeg, _ = tools
    body = canonical_payload()
    body["edit"].update(subtitleWordHighlight=False, subtitleBold=False, subtitleSize=22,
                        subtitleColor="#ffffff", subtitlePosition="top")
    edit = media.validate_request(body).edit
    (tmp_path / "canonical.ass").write_text(build_ass(edit), encoding="utf-8")
    (tmp_path / "legacy.srt").write_text("1\n00:00:01,000 --> 00:00:03,000\n고정 응답\n", encoding="utf-8")
    frames = []
    for filters in ["subtitles=filename=canonical.ass:force_style='FontName=Noto Sans CJK KR,FontSize=22,PrimaryColour=&H00ffffff,Bold=0,Alignment=8,MarginV=40'",
                    "subtitles=filename=legacy.srt:force_style='FontName=Noto Sans CJK KR,FontSize=22,PrimaryColour=&H00ffffff,Bold=0,Alignment=8,MarginV=40'"]:
        frames.append(native([ffmpeg, "-v", "error", "-f", "lavfi", "-i", "color=c=black:size=384x288:rate=30:duration=4",
                              "-vf", filters, "-ss", "1.5", "-frames:v", "1", "-pix_fmt", "rgb24", "-f", "rawvideo", "-"], cwd=tmp_path))
    for index, pixels in enumerate(frames):
        evidence(f"legacy-font-{index}.ppm", b"P6\n384 288\n255\n" + pixels)
    assert frames[0] == frames[1]


def test_actual_assembly_canonical_captions_and_silent_source(tmp_path, monkeypatch, tools):
    ffmpeg, ffprobe = tools
    monkeypatch.setenv("MEDIA_RENDER_ENABLED", "1")
    monkeypatch.setenv("FFMPEG_BINARY", ffmpeg)
    monkeypatch.setenv("FFPROBE_BINARY", ffprobe)
    body = assembly_payload(1)
    body["clips"][0]["edit"] = canonical_payload()["edit"]
    body["clips"][0]["edit"].update(subtitleHighlightKeywords=["고정"], subtitleHighlightColor="#ff0000")
    store = LocalStore(tmp_path / "originals")
    original = store.path(body["source"]["objectKey"])
    original.parent.mkdir(parents=True, exist_ok=True)
    native([ffmpeg, "-v", "error", "-y", "-f", "lavfi", "-i", "color=c=black:size=256x144:rate=2:duration=32",
            "-c:v", "libx264", "-threads", "1", "-pix_fmt", "yuv420p", "-movflags", "+faststart", "-f", "mp4", str(original)])
    stat = original.stat()
    body["source"].update(size=stat.st_size, duration=32, width=256, height=144, generation=str(stat.st_mtime_ns))
    monkeypatch.setattr(media, "create_store", lambda: store)
    lock = threading.Lock()
    app = FastAPI()
    app.include_router(media.create_media_router(lock))
    with TestClient(app) as client:
        response = client.post("/api/media/render-assembly", json=body)
    assert response.status_code == 200, response.text[:500] if response.status_code != 200 else ""
    assert not lock.locked()
    output = tmp_path / "assembly-canonical-silent.mp4"
    output.write_bytes(response.content)
    assert frame(ffmpeg, output, 1.2) != frame(ffmpeg, output, 1.7)
    # A 2-FPS source must be normalized before ASS evaluation: at 1.4s the
    # first word has ended, so the highlighted and plain renders must match.
    plain_body = assembly_payload(1)
    plain_body["clips"][0]["edit"] = canonical_payload()["edit"]
    plain_body["clips"][0]["edit"].update(subtitleHighlightKeywords=["고정"], subtitleHighlightColor="#ff0000",
                                                   subtitleWordHighlight=False)
    with TestClient(app) as client:
        plain_response = client.post("/api/media/render-assembly", json=plain_body)
    assert plain_response.status_code == 200, plain_response.text[:500] if plain_response.status_code != 200 else ""
    plain_output = tmp_path / "assembly-canonical-plain.mp4"
    plain_output.write_bytes(plain_response.content)
    assert frame(ffmpeg, output, 1.4) == frame(ffmpeg, plain_output, 1.4)
    assert frame(ffmpeg, output, 1.7) != frame(ffmpeg, plain_output, 1.7)
    metadata = json.loads(native([ffprobe, "-v", "error", "-show_streams", "-of", "json", str(output)]))
    assert all(stream["codec_type"] != "audio" for stream in metadata["streams"])
    evidence(output.name, response.content)


def test_actual_assembly_preserves_short_audio_then_pads_eof_and_junction(tmp_path, monkeypatch, tools):
    ffmpeg, ffprobe = tools
    monkeypatch.setenv("MEDIA_RENDER_ENABLED", "1")
    monkeypatch.setenv("FFMPEG_BINARY", ffmpeg)
    monkeypatch.setenv("FFPROBE_BINARY", ffprobe)
    body = assembly_payload(2)
    body["clips"][0]["edit"].update(startSeconds=30, endSeconds=60)
    body["clips"][1]["edit"].update(startSeconds=5, endSeconds=35)
    store = LocalStore(tmp_path / "originals")
    original = store.path(body["source"]["objectKey"])
    original.parent.mkdir(parents=True, exist_ok=True)
    native([ffmpeg, "-v", "error", "-y", "-f", "lavfi", "-i", "color=c=blue:size=256x144:rate=2:duration=64",
            "-f", "lavfi", "-i", "sine=frequency=440:sample_rate=48000:duration=10",
            "-c:v", "libx264", "-threads", "1", "-pix_fmt", "yuv420p", "-c:a", "aac",
            "-movflags", "+faststart", "-f", "mp4", str(original)])
    stat = original.stat()
    body["source"].update(size=stat.st_size, duration=64, width=256, height=144, generation=str(stat.st_mtime_ns))
    monkeypatch.setattr(media, "create_store", lambda: store)
    lock = threading.Lock()
    app = FastAPI()
    app.include_router(media.create_media_router(lock))
    with TestClient(app) as client:
        response = client.post("/api/media/render-assembly", json=body)
    assert response.status_code == 200, response.text[:500] if response.status_code != 200 else ""
    assert not lock.locked()
    output = tmp_path / "assembly-short-audio-eof-junction.mp4"
    output.write_bytes(response.content)
    metadata = json.loads(native([ffprobe, "-v", "error", "-show_streams", "-of", "json", str(output)]))
    audio = next(stream for stream in metadata["streams"] if stream["codec_type"] == "audio")
    assert audio["codec_name"] == "aac" and audio["sample_rate"] == "48000" and audio["channels"] == 2
    assert abs(float(audio["duration"]) - 60) <= .1
    measurements = []
    for second, audible in [(1, False), (29.8, False), (30.2, True), (34.8, True), (35.2, False), (59, False)]:
        pcm = native([ffmpeg, "-v", "error", "-ss", str(second), "-i", str(output), "-t", "0.1", "-vn",
                      "-ac", "1", "-ar", "48000", "-f", "s16le", "-"])
        samples = struct.unpack("<" + "h" * (len(pcm) // 2), pcm)
        peak = max(abs(value) for value in samples)
        frequency = sum(left <= 0 < right for left, right in zip(samples, samples[1:])) / (len(samples) / 48000)
        # The 0.125-amplitude sine remains at the normal stereo conversion
        # level; a default amix normalization would incorrectly halve it.
        assert (peak > 2500 and abs(frequency - 440) < 20) if audible else peak == 0
        measurements.append({"second": second, "peak": peak, "toneHz": frequency})
    for second in [1, 29.8, 30.2, 59]:
        red, green, blue = frame(ffmpeg, output, second, "1:1")
        assert blue > 200 and red < 30 and green < 30
    evidence(output.name, response.content)
    evidence("short-audio-eof-probe.json", json.dumps({"metadata": metadata, "measurements": measurements,
             "sourceSha256": hashlib.sha256(original.read_bytes()).hexdigest(),
             "sourceVideoSeconds": 64, "sourceAudioSeconds": 10,
             "sourceClipSeconds": [[30, 60], [5, 35]]}, indent=2).encode())


def test_actual_overlapping_keywords_match_nonoverlap_reference_frame(tmp_path, tools):
    ffmpeg, _ = tools
    body = canonical_payload()
    body["edit"].update(subtitleWordHighlight=False, subtitleBold=False, subtitleHighlightColor="#ff0000",
                        captionSegments=[{"startSeconds": 1, "endSeconds": 3, "text": "축구장", "words": []}])
    frames = []
    for index, keywords in enumerate([["축구", "구장"], ["축구"]]):
        body["edit"]["subtitleHighlightKeywords"] = keywords
        name = f"overlap-{index}.ass"
        (tmp_path / name).write_text(build_ass(media.validate_request(body).edit), encoding="utf-8")
        frames.append(native([ffmpeg, "-v", "error", "-f", "lavfi", "-i", "color=c=black:size=384x288:rate=30:duration=4",
                              "-vf", f"subtitles=filename={name}:force_style='FontName=Noto Sans CJK KR,FontSize=26,Bold=0,Alignment=2,MarginV=40'",
                              "-ss", "1.5", "-frames:v", "1", "-pix_fmt", "rgb24", "-f", "rawvideo", "-"], cwd=tmp_path))
    assert frames[0] == frames[1]
    pixels = frames[0]
    colors = list(zip(pixels[::3], pixels[1::3], pixels[2::3]))
    assert sum(red > 100 and green < 50 and blue < 50 for red, green, blue in colors) > 20
    assert sum(min(red, green, blue) > 150 for red, green, blue in colors) > 20
    evidence("keyword-overlap-reference.ppm", b"P6\n384 288\n255\n" + pixels)


@pytest.mark.parametrize("failure", ["timeout", "cancel", "oversize"])
def test_actual_assembly_native_failure_reaps_child_slot_and_files(tmp_path, monkeypatch, tools, failure):
    ffmpeg, _ = tools
    lock = threading.Lock()
    lock.acquire()
    session = media.AssemblySession(lock, media.validate_assembly(assembly_payload()), directory=tmp_path / failure)
    actual_popen, children = media.subprocess.Popen, []

    def record(arguments, *args, **kwargs):
        child = actual_popen(arguments, *args, **kwargs)
        children.append(child)
        return child

    monkeypatch.setattr(media.subprocess, "Popen", record)
    if failure == "oversize":
        monkeypatch.setattr(media, "MAX_OUTPUT_BYTES", 32)
    timer = threading.Timer(.3, session.cancel.set) if failure == "cancel" else None
    if timer:
        timer.start()
    started = time.monotonic()
    try:
        with pytest.raises(HTTPException) as error:
            session.run([ffmpeg, "-v", "error", "-y", "-re", "-f", "lavfi", "-i", "color=c=black:size=64x64:rate=30:duration=30",
                         "-c:v", "libx264", "-threads", "1", "-pix_fmt", "yuv420p", "output.mp4"],
                        deadline=time.monotonic() + (3 if failure == "oversize" else .6))
        assert error.value.detail["code"] == ("MEDIA_RENDER_TOO_LARGE" if failure == "oversize" else "MEDIA_RENDER_TIMEOUT")
        assert children and all(child.poll() is not None for child in children)
        assert session.process is None and time.monotonic() - started < 8
    finally:
        if timer:
            timer.join()
        session.close()
    assert not lock.locked() and not session.directory.exists()

   plain_body = assembly_payload(1)
plain_body["source"] = body["source"].copy()
plain_body["clips"][0]["edit"] = canonical_payload()["edit"]
