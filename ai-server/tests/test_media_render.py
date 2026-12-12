import asyncio
import sys
import threading
import time
from uuid import uuid4

import pytest
from fastapi import FastAPI, HTTPException
from fastapi.testclient import TestClient

import media_render as media


def payload():
    owner, project, upload, clip = [str(uuid4()) for _ in range(4)]
    return {"ownerId": owner, "projectId": project, "clipId": clip,
            "source": {"uploadId": upload, "filename": "original.mp4", "size": 100,
                       "duration": 100, "width": 1920, "height": 1080,
                       "objectKey": f"originals/{owner}/{project}/{upload}",
                       "generation": "123", "checksum": "crc32-fixture"},
            "edit": {"startSeconds": 0, "endSeconds": 30, "aspectRatio": "9:16",
                     "layout": "full", "cropX": 50, "cropY": 50, "scale": 1,
                     "subtitleVisible": False, "subtitleSrt": "", "subtitleSize": 26,
                     "subtitleColor": "#ffffff", "subtitleBold": True,
                     "subtitlePosition": "bottom", "subtitleHighlightKeywords": []}}


def test_default_disabled_and_exact_flag(monkeypatch):
    app = FastAPI()
    app.include_router(media.create_media_router(threading.Lock()))
    with TestClient(app) as client:
        for value in [None, "true", "0", "1"]:
            if value is None:
                monkeypatch.delenv("MEDIA_RENDER_ENABLED", raising=False)
            else:
                monkeypatch.setenv("MEDIA_RENDER_ENABLED", value)
            response = client.get("/api/media/config")
            assert response.json() == {"protocol": "mp4-v1", "enabled": value == "1", "mode": "cloud",
                                       "maxClipSeconds": 60, "maxOutputBytes": 134217728,
                                       "processingTimeoutSeconds": 120, "totalTimeoutSeconds": 180,
                                       "layouts": ["full", "speaker"], "wordHighlightVersion": 1, "autoCropVersion": 1, "informationLayoutVersion": 1,
                                       "manualCropVersion": 1,
                                       "assembly": {"version": 1, "maxClips": 20, "maxSeconds": 1200,
                                                    "maxOutputBytes": 134217728, "maxTemporaryBytes": 268435456,
                                                    "processingTimeoutSeconds": 900, "totalTimeoutSeconds": 960}}
        monkeypatch.delenv("MEDIA_RENDER_ENABLED")
        response = client.post("/api/media/render", json=payload())
        assert response.status_code == 503
        assert response.json()["detail"]["code"] == "MEDIA_RENDER_NOT_CONFIGURED"


@pytest.mark.parametrize("start,end", [(0, 30), (0, 60), (14.001, 44.001), (14.001, 74.001)])
def test_valid_decimal_boundaries(start, end):
    body = payload()
    body["edit"].update(startSeconds=start, endSeconds=end)
    value = media.validate_request(body)
    assert 30 <= value.duration <= 60


@pytest.mark.parametrize("changes,code", [
    ({"startSeconds": 0, "endSeconds": 29.999}, "MEDIA_RENDER_INVALID"),
    ({"startSeconds": 0, "endSeconds": 60.001}, "MEDIA_RENDER_INVALID"),
    ({"startSeconds": 99, "endSeconds": 129}, "MEDIA_RENDER_INVALID"),
    ({"startSeconds": -0.001, "endSeconds": 30}, "MEDIA_RENDER_INVALID"),
    ({"startSeconds": True}, "MEDIA_RENDER_INVALID"),
    ({"layout": "material"}, "UNSUPPORTED_RENDER_EDIT"),
    ({"cropX": 100.5}, "UNSUPPORTED_RENDER_EDIT"),
    ({"cropY": -0.5}, "UNSUPPORTED_RENDER_EDIT"),
    ({"scale": 2.01}, "UNSUPPORTED_RENDER_EDIT"),
    ({"scale": 0.99}, "UNSUPPORTED_RENDER_EDIT"),
    ({"subtitleVisible": True, "subtitleHighlightKeywords": ["goal"]}, "UNSUPPORTED_RENDER_EDIT"),
    ({"subtitleColor": "white:evil"}, "MEDIA_RENDER_INVALID"),
])
def test_reject_unsafe_or_unsupported_edit(changes, code):
    body = payload()
    body["edit"].update(changes)
    with pytest.raises(HTTPException) as error:
        media.validate_request(body)
    assert error.value.detail["code"] == code


@pytest.mark.parametrize("field", ["ownerId", "projectId"])
def test_canonical_ownership_is_checked(field):
    body = payload()
    body[field] = str(uuid4())
    with pytest.raises(HTTPException) as error:
        media.validate_request(body)
    assert error.value.detail["code"] == "MEDIA_RENDER_INVALID"


def test_subtitle_off_ignores_srt_but_on_validates_relative_times():
    body = payload()
    body["edit"]["subtitleSrt"] = "invalid text {\\evil}"
    media.validate_request(body)
    body["edit"]["subtitleVisible"] = True
    with pytest.raises(HTTPException):
        media.validate_request(body)
    body["edit"]["subtitleSrt"] = "1\n00:00:00,000 --> 00:00:30,000\n한국어 자막\n"
    media.validate_request(body)
    body["edit"]["subtitleSrt"] = "1\n00:00:00,000 --> 00:00:30,001\n한국어 자막\n"
    with pytest.raises(HTTPException):
        media.validate_request(body)


def test_invalid_request_never_reaches_storage(monkeypatch):
    monkeypatch.setenv("MEDIA_RENDER_ENABLED", "1")
    monkeypatch.setattr(media, "create_store", lambda: pytest.fail("storage must not start"))
    app = FastAPI()
    app.include_router(media.create_media_router(threading.Lock()))
    with TestClient(app) as client:
        response = client.post("/api/media/render", json={"ownerId": "invalid"})
    assert response.status_code == 422
    assert response.json()["detail"]["code"] == "MEDIA_RENDER_INVALID"
    assert "input" not in response.text


def prepared_session(tmp_path, size=1024):
    lock = threading.Lock()
    lock.acquire()
    session = media.RenderSession(lock, media.validate_request(payload()), directory=tmp_path / "render")
    session.output.write_bytes(b"x" * min(size, 1024))
    with session.output.open("r+b") as stream:
        stream.truncate(size)
    return session, lock


def test_streams_33mib_without_content_length_and_cleans(tmp_path):
    session, lock = prepared_session(tmp_path, 33 * 1024 ** 2)
    response = media.RenderResponse(session)
    assert "content-length" not in response.headers
    assert response.headers["x-horubak-render-bytes"] == str(33 * 1024 ** 2)
    sizes, total = [], 0

    async def receive():
        await asyncio.Future()

    async def send(message):
        nonlocal total
        if message["type"] == "http.response.body":
            sizes.append(len(message["body"]))
            total += len(message["body"])
            await asyncio.sleep(0.0001)  # Yield while the client consumes bounded blocks.

    asyncio.run(response({"type": "http"}, receive, send))
    assert total == 33 * 1024 ** 2
    assert max(sizes) <= 65536
    assert not session.directory.exists() and not lock.locked()


@pytest.mark.parametrize("failure", ["disconnect", "before-first-body", "cancel", "timeout"])
def test_response_owns_cleanup_even_before_first_iteration(tmp_path, failure):
    session, lock = prepared_session(tmp_path)
    if failure == "timeout":
        session.deadline = time.monotonic() - 1
    response = media.RenderResponse(session)

    async def receive():
        if failure == "disconnect":
            return {"type": "http.disconnect"}
        await asyncio.Future()

    async def send(message):
        if failure == "before-first-body":
            raise OSError("client closed before headers")
        if failure == "cancel":
            await asyncio.Future()

    async def run():
        task = asyncio.create_task(response({"type": "http"}, receive, send))
        if failure == "cancel":
            await asyncio.sleep(.02)
            task.cancel()
        try:
            await task
        except (OSError, asyncio.CancelledError, HTTPException):
            pass

    asyncio.run(run())
    assert not lock.locked()
    assert not session.directory.exists()


def test_process_timeout_and_cancellation_are_reaped(tmp_path):
    for cancel in [False, True]:
        session, lock = prepared_session(tmp_path / str(cancel))
        timer = threading.Timer(.1, session.cancel.set) if cancel else None
        if timer:
            timer.start()
        started = time.monotonic()
        try:
            with pytest.raises(HTTPException) as error:
                session.run([sys.executable, "-c", "import time; time.sleep(30)"],
                            deadline=time.monotonic() + .25)
            assert error.value.detail["code"] == "MEDIA_RENDER_TIMEOUT"
            assert time.monotonic() - started < 8
            assert session.process is None
        finally:
            if timer:
                timer.join()
            session.close()
        assert not lock.locked()


def test_busy_and_storage_errors_release_lock(monkeypatch):
    monkeypatch.setenv("MEDIA_RENDER_ENABLED", "1")
    lock = threading.Lock()
    app = FastAPI()
    app.include_router(media.create_media_router(lock))
    lock.acquire()
    with TestClient(app) as client:
        response = client.post("/api/media/render", json=payload())
        assert response.status_code == 503
        assert response.json()["detail"]["code"] == "MEDIA_RENDER_BUSY"
        assert response.headers["retry-after"] == "5"
        lock.release()
        monkeypatch.setattr(media, "create_store", lambda: (_ for _ in ()).throw(ValueError("secret path")))
        response = client.post("/api/media/render", json=payload())
        assert response.status_code == 503
        assert "secret path" not in response.text
        assert not lock.locked()


def test_output_size_cap_never_publishes_partial_success(tmp_path, monkeypatch):
    session, lock = prepared_session(tmp_path, 1025)
    monkeypatch.setattr(media, "MAX_OUTPUT_BYTES", 1024)
    try:
        with pytest.raises(HTTPException) as error:
            media.RenderResponse(session)
        assert error.value.detail["code"] == "MEDIA_RENDER_TOO_LARGE"
    finally:
        session.close()
    assert not lock.locked()


@pytest.mark.parametrize("kind,code", [(FileNotFoundError, "SOURCE_NOT_FOUND"), (ValueError, "SOURCE_CHANGED")])
def test_source_version_and_missing_original_fail_before_native_process(monkeypatch, kind, code):
    from contextlib import contextmanager

    class BrokenStore:
        @contextmanager
        def open_source(self, *args):
            raise kind("private storage path or credentials")
            yield

    monkeypatch.setenv("MEDIA_RENDER_ENABLED", "1")
    monkeypatch.setattr(media, "create_store", BrokenStore)
    monkeypatch.setattr(media.subprocess, "Popen", lambda *a, **k: pytest.fail("native process must not run"))
    lock = threading.Lock()
    app = FastAPI()
    app.include_router(media.create_media_router(lock))
    with TestClient(app) as client:
        response = client.post("/api/media/render", json=payload())
    assert response.json()["detail"]["code"] == code
    assert "private storage" not in response.text
    assert not lock.locked()


def test_encoding_disconnect_awaits_thread_cleanup_before_releasing_slot(monkeypatch):
    monkeypatch.setenv("MEDIA_RENDER_ENABLED", "1")
    lock = threading.Lock()
    started, finished = threading.Event(), threading.Event()
    sessions = []

    def encode(session):
        sessions.append(session)
        started.set()
        assert session.cancel.wait(3)
        assert lock.locked()
        time.sleep(.05)
        finished.set()

    monkeypatch.setattr(media.RenderSession, "encode", encode)

    class Client:
        async def json(self):
            return payload()

        async def is_disconnected(self):
            return started.is_set()

    endpoint = next(route.endpoint for route in media.create_media_router(lock).routes if route.path.endswith("/render"))
    with pytest.raises(asyncio.CancelledError):
        asyncio.run(endpoint(Client()))
    assert finished.is_set() and not lock.locked()
    assert not sessions[0].directory.exists()


def test_partial_or_replaced_stream_is_not_success(tmp_path):
    session, lock = prepared_session(tmp_path, 1024)
    response = media.RenderResponse(session)
    session.output.write_bytes(b"partial")

    async def receive():
        await asyncio.Future()

    async def send(message):
        pass

    with pytest.raises(HTTPException):
        asyncio.run(response({"type": "http"}, receive, send))
    assert not lock.locked() and not session.directory.exists()


def test_runtime_legacy_clip_id_is_safe_and_fixed_filename(tmp_path):
    body = payload()
    body["clipId"] = "legacy-" + body["projectId"]
    value = media.validate_request(body)
    assert value.clipId.startswith("legacy-")
    session, _ = prepared_session(tmp_path)
    session.value = value
    try:
        assert media.RenderResponse(session).headers["content-disposition"] == 'attachment; filename="output.mp4"'
    finally:
        session.close()


def test_total_deadline_includes_reading_request_body(monkeypatch):
    monkeypatch.setenv("MEDIA_RENDER_ENABLED", "1")
    monkeypatch.setattr(media, "TOTAL_TIMEOUT", .02)
    monkeypatch.setattr(media, "create_store", lambda: pytest.fail("slow request must time out before storage"))
    lock = threading.Lock()

    class SlowClient:
        async def json(self):
            await asyncio.sleep(.2)
            return payload()

    endpoint = next(route.endpoint for route in media.create_media_router(lock).routes if route.path.endswith("/render"))
    with pytest.raises(HTTPException) as error:
        asyncio.run(endpoint(SlowClient()))
    assert error.value.detail["code"] == "MEDIA_RENDER_TIMEOUT"
    assert not lock.locked()


def test_cleanup_failure_releases_slot_and_retries_before_next_render(tmp_path, monkeypatch):
    session, lock = prepared_session(tmp_path)
    backlog = []
    session.cleanup_backlog = backlog
    real_rmtree = media.shutil.rmtree

    def failed_delete(path):
        raise PermissionError("temporary virus scanner lock")

    monkeypatch.setattr(media.shutil, "rmtree", failed_delete)
    session.close()
    assert not lock.locked()
    assert backlog == [session.directory]
    with pytest.raises(HTTPException) as error:
        media.retry_cleanup(backlog)
    assert error.value.detail["code"] == "MEDIA_RENDER_FAILED"
    monkeypatch.setattr(media.shutil, "rmtree", real_rmtree)
    media.retry_cleanup(backlog)
    assert not backlog and not session.directory.exists()


@pytest.mark.parametrize("sar,rotation,width,height", [("1:1", 90, 1080, 1920), ("2:1", 0, 3840, 1080)])
def test_source_probe_compares_display_dimensions(tmp_path, monkeypatch, sar, rotation, width, height):
    import json
    session, _ = prepared_session(tmp_path)
    session.value.source.width, session.value.source.height = width, height
    metadata = {"format": {"duration": "100"}, "streams": [{"codec_type": "video", "codec_name": "h264",
                "duration": "100", "width": 1920, "height": 1080, "sample_aspect_ratio": sar,
                "side_data_list": [{"rotation": rotation}]}]}
    monkeypatch.setattr(session, "run", lambda *a, **k: json.dumps(metadata).encode())
    try:
        assert session.probe("http://127.0.0.1/source", original=True)
    finally:
        session.close()


@pytest.mark.parametrize("size", [8, 96])
def test_subtitle_size_matches_public_contract(size):
    body = payload()
    body["edit"]["subtitleSize"] = size
    media.validate_request(body)


def test_private_router_uses_existing_service_auth(monkeypatch):
    from main import app
    monkeypatch.setenv("ANALYSIS_SERVICE_TOKEN", "x" * 32)
    monkeypatch.delenv("MEDIA_RENDER_ENABLED", raising=False)
    with TestClient(app) as client:
        assert client.get("/api/media/config").status_code == 401
        response = client.get("/api/media/config", headers={"Authorization": "Bearer " + "x" * 32})
        assert response.status_code == 200 and response.json()["enabled"] is False
        response = client.post("/api/media/render", json=payload(), headers={"Authorization": "Bearer " + "x" * 32})
        assert response.status_code == 503
        assert response.json()["detail"]["code"] == "MEDIA_RENDER_NOT_CONFIGURED"


@pytest.mark.parametrize("layout", ["full", "speaker"])
def test_manual_position_and_zoom_are_accepted_for_plain_layouts(layout):
    body = payload()
    body["edit"].update(layout=layout, cropX=0, cropY=100, scale=2)
    value = media.validate_request(body)
    assert (value.edit.cropX, value.edit.cropY, value.edit.scale) == (0, 100, 2)


def test_manual_frame_filter_matches_preview_geometry():
    edit = media.Edit.model_validate({**payload()["edit"], "layout": "speaker"})
    # The former centered output is unchanged by the default position and zoom.
    assert media.manual_frame_filter(edit, 1080, 1920) == (
        "scale=1080:1920:force_original_aspect_ratio=increase,crop=1080:1920:(iw-ow)*0.5:(ih-oh)*0.5,setsar=1")
    full = edit.model_copy(update={"layout": "full"})
    assert media.manual_frame_filter(full, 1080, 1920) == (
        "scale=1080:1920:force_original_aspect_ratio=decrease,pad=1080:1920:(ow-iw)*0.5:(oh-ih)*0.5:color=black,setsar=1")
    moved = edit.model_copy(update={"cropX": 25.0, "cropY": 80.0, "scale": 1.5})
    assert media.manual_frame_filter(moved, 1080, 1920) == (
        "scale=1080:1920:force_original_aspect_ratio=increase,scale=ceil(iw*1.5/2)*2:ceil(ih*1.5/2)*2,"
        "crop=1080:1920:(iw-ow)*0.25:(ih-oh)*0.8,setsar=1")
    automatic = moved.model_copy(update={"autoCrop": {"version": 1}})
    assert "*0.5" in media.manual_frame_filter(automatic, 1080, 1920)
