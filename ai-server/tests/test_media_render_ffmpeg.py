"""Real local FFmpeg outputs; transport-only stress tests live separately."""
import json
import os
from pathlib import Path
import subprocess
import threading

from fastapi import FastAPI
from fastapi.testclient import TestClient
import pytest

import media_render as media
from full_tracking_store import LocalStore
from test_media_render import payload


@pytest.fixture
def tools():
    # Tools are opt-in, explicit local paths; never download binaries during tests.
    ffmpeg, ffprobe = os.getenv("TEST_FFMPEG_BINARY"), os.getenv("TEST_FFPROBE_BINARY")
    if not ffmpeg or not ffprobe:
        pytest.skip("Set TEST_FFMPEG_BINARY and TEST_FFPROBE_BINARY for actual local output verification")
    assert Path(ffmpeg).is_file() and Path(ffprobe).is_file()
    return ffmpeg, ffprobe


@pytest.mark.parametrize("layout,subtitles,audio,transform", [("full", False, True, "none"), ("speaker", True, True, "none"),
                         ("full", False, False, "none"), ("full", False, False, "rotate90"), ("full", False, False, "sar2")])
def test_actual_local_output(tmp_path, monkeypatch, tools, layout, subtitles, audio, transform):
    ffmpeg, ffprobe = tools
    monkeypatch.setenv("MEDIA_RENDER_ENABLED", "1")
    monkeypatch.setenv("FFMPEG_BINARY", ffmpeg)
    monkeypatch.setenv("FFPROBE_BINARY", ffprobe)
    store = LocalStore(tmp_path / "originals")
    body = payload()
    key = body["source"]["objectKey"]
    original = store.path(key)
    original.parent.mkdir(parents=True, exist_ok=True)
    arguments = [ffmpeg, "-v", "error", "-y", "-f", "lavfi", "-i", "testsrc2=size=256x144:rate=2:duration=32"]
    if audio:
        arguments += ["-f", "lavfi", "-i", "sine=frequency=440:sample_rate=48000:duration=32"]
    arguments += ["-c:v", "libx264", "-threads", "1", "-pix_fmt", "yuv420p"]
    if transform == "sar2":
        arguments += ["-vf", "setsar=2"]
    if audio:
        arguments += ["-c:a", "aac"]
    arguments += ["-movflags", "+faststart", "-f", "mp4", str(original)]
    subprocess.run(arguments, check=True, capture_output=True, timeout=30)
    if transform == "rotate90":
        rotated = original.with_suffix(".rotated.mp4")
        subprocess.run([ffmpeg, "-v", "error", "-y", "-display_rotation:v:0", "90", "-i", str(original), "-c", "copy",
                        "-f", "mp4", str(rotated)], check=True, capture_output=True, timeout=15)
        rotated.replace(original)
    stat = original.stat()
    body["source"].update(size=stat.st_size, duration=32, width=256, height=144, generation=str(stat.st_mtime_ns))
    if transform == "rotate90":
        body["source"].update(width=144, height=256)
    if transform == "sar2":
        body["source"].update(width=512, height=144)
    body["edit"].update(startSeconds=1, endSeconds=31, layout=layout, subtitleVisible=subtitles,
                        subtitleSrt="1\n00:00:01,000 --> 00:00:28,000\n로컬 한국어 자막 QA\n")
    if not audio and transform == "none":
        body["edit"]["aspectRatio"] = "16:9"
    monkeypatch.setattr(media, "create_store", lambda: store)
    actual_popen = media.subprocess.Popen
    commands = []

    def checked_popen(arguments, *args, **kwargs):
        commands.append(arguments[0])
        assert arguments[0] in {ffmpeg, ffprobe}  # No model process or background Job launch.
        return actual_popen(arguments, *args, **kwargs)

    monkeypatch.setattr(media.subprocess, "Popen", checked_popen)
    lock = threading.Lock()
    app = FastAPI()
    app.include_router(media.create_media_router(lock))
    with TestClient(app) as client:
        response = client.post("/api/media/render", json=body)
    assert response.status_code == 200, response.text[:500] if response.status_code != 200 else ""
    assert response.headers["content-type"] == "video/mp4"
    assert "content-length" not in response.headers
    assert int(response.headers["x-horubak-render-bytes"]) == len(response.content)
    assert not lock.locked()
    output = tmp_path / f"{layout}-{subtitles}-{audio}-{transform}.mp4"
    output.write_bytes(response.content)
    data = json.loads(subprocess.check_output([ffprobe, "-v", "error", "-show_streams", "-show_format", "-of", "json", str(output)], timeout=10))
    video = next(stream for stream in data["streams"] if stream["codec_type"] == "video")
    assert video["codec_name"] == "h264"
    assert (video["width"], video["height"]) == media.RATIOS[body["edit"]["aspectRatio"]]
    assert abs(float(video["duration"]) - 30) <= .2
    assert any(stream["codec_type"] == "audio" for stream in data["streams"]) == audio
    assert commands.count(ffmpeg) == 1 and commands.count(ffprobe) == 3
    # Preserve real output/probe evidence only when explicitly requested by the harness.
    evidence = os.getenv("TEST_MEDIA_RENDER_EVIDENCE")
    if evidence:
        target = Path(evidence)
        target.mkdir(parents=True, exist_ok=True)
        (target / output.name).write_bytes(response.content)
        (target / (output.stem + ".json")).write_text(json.dumps(data, ensure_ascii=False, indent=2), encoding="utf-8")


@pytest.mark.parametrize("layout,crop_x,scale,expected", [
    ("speaker", 0, 1, "red"), ("speaker", 100, 1, "blue"), ("speaker", 50, 2, "mixed"),
    ("full", 0, 2, "red"), ("full", 100, 2, "blue")])
def test_actual_manual_position_and_zoom_follow_preview(tmp_path, monkeypatch, tools, layout, crop_x, scale, expected):
    """A red-left/blue-right source shows the same side the editor preview shows."""
    ffmpeg, ffprobe = tools
    monkeypatch.setenv("MEDIA_RENDER_ENABLED", "1")
    monkeypatch.setenv("FFMPEG_BINARY", ffmpeg)
    monkeypatch.setenv("FFPROBE_BINARY", ffprobe)
    store = LocalStore(tmp_path / "originals")
    body = payload()
    original = store.path(body["source"]["objectKey"])
    original.parent.mkdir(parents=True, exist_ok=True)
    subprocess.run([ffmpeg, "-v", "error", "-y", "-f", "lavfi", "-i",
                    "color=c=blue:s=256x144:r=2:d=32,drawbox=x=0:y=0:w=128:h=144:color=red:t=fill",
                    "-c:v", "libx264", "-threads", "1", "-pix_fmt", "yuv420p", "-f", "mp4", str(original)],
                   check=True, capture_output=True, timeout=30)
    stat = original.stat()
    body["source"].update(size=stat.st_size, duration=32, width=256, height=144, generation=str(stat.st_mtime_ns))
    body["edit"].update(startSeconds=1, endSeconds=31, layout=layout, subtitleVisible=False,
                        cropX=crop_x, cropY=50, scale=scale)
    monkeypatch.setattr(media, "create_store", lambda: store)
    app = FastAPI()
    app.include_router(media.create_media_router(threading.Lock()))
    with TestClient(app) as client:
        response = client.post("/api/media/render", json=body)
    assert response.status_code == 200, response.text[:500]
    output = tmp_path / "manual.mp4"
    output.write_bytes(response.content)
    pixels = subprocess.check_output([ffmpeg, "-v", "error", "-ss", "5", "-i", str(output), "-vf", "scale=9:16",
                                      "-frames:v", "1", "-pix_fmt", "rgb24", "-f", "rawvideo", "-"], timeout=15)
    row = [pixels[(8 * 9 + column) * 3:(8 * 9 + column) * 3 + 3] for column in (1, 7)]
    red = [pixel[0] > 150 and pixel[2] < 100 for pixel in row]
    blue = [pixel[2] > 150 and pixel[0] < 100 for pixel in row]
    assert {"red": all(red), "blue": all(blue), "mixed": red[0] and blue[1]}[expected], row
