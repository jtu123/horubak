"""Background MP4 render jobs: durable state, queue, cancellation, stored output and purge."""
import json
import os
import subprocess
import threading
from uuid import uuid4

from fastapi import FastAPI
from fastapi.testclient import TestClient
import pytest

import media_render as media
import media_render_jobs as jobs
from full_tracking_control import purge_keys, PurgeInput
from full_tracking_store import LocalStore
from test_media_render import payload


@pytest.fixture
def harness(tmp_path, monkeypatch):
    store = LocalStore(tmp_path / "store")
    monkeypatch.setenv("MEDIA_RENDER_ENABLED", "1")
    monkeypatch.setattr(jobs, "create_store", lambda: store)
    monkeypatch.setattr(media, "create_store", lambda: store)
    launches = []
    monkeypatch.setattr(jobs, "launch_runner", lambda _store, identity: launches.append(identity))
    app = FastAPI()
    app.include_router(jobs.create_render_jobs_router())
    return store, TestClient(app), launches


def identity(body, job=None):
    return {"jobId": job or str(uuid4()), "ownerId": body["ownerId"], "projectId": body["projectId"]}


def test_create_is_validated_idempotent_and_launches_one_runner(harness):
    store, client, launches = harness
    body = payload()
    ids = identity(body)
    created = client.post("/api/media/render-jobs", json={**ids, "kind": "single", "request": body})
    assert created.status_code == 200, created.text
    assert created.json()["state"] == "queued" and created.json()["progress"] == 0
    again = client.post("/api/media/render-jobs", json={**ids, "kind": "single", "request": body})
    assert again.json()["state"] == "queued"
    queue, _ = store.read_json(jobs.QUEUE_KEY)
    assert [item["jobId"] for item in queue["pending"]] == [ids["jobId"]]
    assert len(launches) == 1  # The live lease prevents a second runner.
    other = identity(body)
    client.post("/api/media/render-jobs", json={**other, "kind": "single", "request": body})
    assert len(launches) == 1 and len(store.read_json(jobs.QUEUE_KEY)[0]["pending"]) == 2
    # An invalid edit or another owner's payload never becomes a job.
    bad = {**body, "edit": {**body["edit"], "scale": 3}}
    assert client.post("/api/media/render-jobs", json={**identity(body), "kind": "single", "request": bad}).status_code == 422
    assert client.post("/api/media/render-jobs", json={**identity(body), "ownerId": str(uuid4()), "kind": "single", "request": body}).status_code == 422


def test_cancel_queued_job_drops_it_and_terminal_state_is_final(harness):
    store, client, _ = harness
    body = payload()
    ids = identity(body)
    client.post("/api/media/render-jobs", json={**ids, "kind": "single", "request": body})
    cancelled = client.post("/api/media/render-jobs/cancel", json=ids).json()
    assert cancelled["state"] == "cancelled"
    assert store.read_json(jobs.QUEUE_KEY)[0]["pending"] == []
    assert jobs.update_state(store, ids, state="completed")["state"] == "cancelled"
    assert client.post("/api/media/render-jobs/output", json=ids).status_code == 409
    assert client.post("/api/media/render-jobs/status", json=identity(body)).status_code == 404


def test_runner_executes_queue_in_order_and_relaunches_after_expired_lease(harness):
    store, client, launches = harness
    body = payload()
    first, second = identity(body), identity(body)
    for ids in (first, second):
        client.post("/api/media/render-jobs", json={**ids, "kind": "single", "request": body})
    seen = []

    def execute(store_, entry, guard):
        seen.append(entry["jobId"])
        return jobs.update_state(store_, entry, state="failed", stage="failed", error={"code": "X", "message": "x"})
    jobs.run_pending(store, launches[0], execute=execute)
    assert seen == [first["jobId"], second["jobId"]]
    queue, _ = store.read_json(jobs.QUEUE_KEY)
    assert queue == {"pending": [], "current": None, "runner": None}
    # A job left running by a crashed runner is relaunched from status.
    third = identity(body)
    client.post("/api/media/render-jobs", json={**third, "kind": "single", "request": body})
    jobs.abandon(store, launches[-1])
    client.post("/api/media/render-jobs/status", json=third)
    assert len(launches) == 3


def test_failed_render_records_cause_and_discard_removes_files(harness):
    store, client, launches = harness
    body = payload()  # Its original does not exist in the store.
    ids = identity(body)
    client.post("/api/media/render-jobs", json={**ids, "kind": "single", "request": body})
    jobs.run_pending(store, launches[0])
    state = client.post("/api/media/render-jobs/status", json=ids).json()
    assert state["state"] == "failed" and state["error"]["code"] == "SOURCE_NOT_FOUND" and state["error"]["message"]
    assert client.post("/api/media/render-jobs/discard", json=ids).json()["discarded"] is True
    assert not store.path(jobs.entry_prefix(ids)).exists()


def test_project_purge_includes_render_outputs():
    owner, project = str(uuid4()), str(uuid4())
    value = PurgeInput.model_validate({"ownerId": owner, "projectId": project})
    assert f"renders/{owner}/{project}" in purge_keys(value)


@pytest.fixture
def tools():
    ffmpeg, ffprobe = os.getenv("TEST_FFMPEG_BINARY"), os.getenv("TEST_FFPROBE_BINARY")
    if not ffmpeg or not ffprobe:
        pytest.skip("Set TEST_FFMPEG_BINARY and TEST_FFPROBE_BINARY for actual local output verification")
    return ffmpeg, ffprobe


def test_actual_job_reports_progress_stores_and_streams_the_mp4(harness, tools, monkeypatch):
    store, client, launches = harness
    ffmpeg, ffprobe = tools
    monkeypatch.setenv("FFMPEG_BINARY", ffmpeg)
    monkeypatch.setenv("FFPROBE_BINARY", ffprobe)
    body = payload()
    original = store.path(body["source"]["objectKey"])
    original.parent.mkdir(parents=True, exist_ok=True)
    subprocess.run([ffmpeg, "-v", "error", "-y", "-f", "lavfi", "-i", "testsrc2=size=256x144:rate=10:duration=32",
                    "-c:v", "libx264", "-threads", "1", "-pix_fmt", "yuv420p", "-f", "mp4", str(original)],
                   check=True, capture_output=True, timeout=30)
    stat = original.stat()
    body["source"].update(size=stat.st_size, duration=32, width=256, height=144, generation=str(stat.st_mtime_ns))
    body["edit"].update(startSeconds=1, endSeconds=31)
    ids = identity(body)
    client.post("/api/media/render-jobs", json={**ids, "kind": "single", "request": body})
    progress = []
    original_update = jobs.update_state

    def record(store_, entry, **changes):
        if "progress" in changes:
            progress.append(changes["progress"])
        return original_update(store_, entry, **changes)
    monkeypatch.setattr(jobs, "update_state", record)
    jobs.run_pending(store, launches[0])
    state = client.post("/api/media/render-jobs/status", json=ids).json()
    assert state["state"] == "completed" and state["progress"] == 1 and state["outputBytes"] > 0, state
    assert progress == sorted(progress) and progress[-1] == 1.0
    response = client.post("/api/media/render-jobs/output", json=ids)
    assert response.status_code == 200 and int(response.headers["x-horubak-render-bytes"]) == len(response.content) == state["outputBytes"]
    output = store.path(jobs.entry_prefix(ids)) / "check.mp4"
    output.write_bytes(response.content)
    data = json.loads(subprocess.check_output([ffprobe, "-v", "error", "-show_streams", "-of", "json", str(output)], timeout=10))
    video = next(stream for stream in data["streams"] if stream["codec_type"] == "video")
    assert (video["width"], video["height"]) == (1080, 1920) and abs(float(video["duration"]) - 30) <= .2


def test_cancel_during_encoding_stops_the_native_child(harness, tools, monkeypatch):
    store, client, launches = harness
    ffmpeg, ffprobe = tools
    monkeypatch.setenv("FFMPEG_BINARY", ffmpeg)
    monkeypatch.setenv("FFPROBE_BINARY", ffprobe)
    body = payload()
    original = store.path(body["source"]["objectKey"])
    original.parent.mkdir(parents=True, exist_ok=True)
    subprocess.run([ffmpeg, "-v", "error", "-y", "-f", "lavfi", "-i", "testsrc2=size=1280x720:rate=30:duration=62",
                    "-c:v", "libx264", "-preset", "ultrafast", "-threads", "1", "-pix_fmt", "yuv420p", "-f", "mp4", str(original)],
                   check=True, capture_output=True, timeout=60)
    stat = original.stat()
    body["source"].update(size=stat.st_size, duration=62, width=1280, height=720, generation=str(stat.st_mtime_ns))
    body["edit"].update(startSeconds=1, endSeconds=61)
    ids = identity(body)
    client.post("/api/media/render-jobs", json={**ids, "kind": "single", "request": body})
    runner = threading.Thread(target=jobs.run_pending, args=(store, launches[0]))
    runner.start()
    for _ in range(200):
        if client.post("/api/media/render-jobs/status", json=ids).json()["state"] == "running":
            break
        threading.Event().wait(.05)
    client.post("/api/media/render-jobs/cancel", json=ids)
    runner.join(timeout=60)
    assert not runner.is_alive()
    assert client.post("/api/media/render-jobs/status", json=ids).json()["state"] == "cancelled"
