from concurrent.futures import ThreadPoolExecutor
from threading import Barrier
import time
from uuid import uuid4
import zlib

from fastapi import FastAPI
from fastapi.testclient import TestClient
import pytest

import full_tracking_control as control
from full_tracking_store import Conflict, LocalStore


@pytest.fixture
def setup(tmp_path, monkeypatch):
    store = LocalStore(tmp_path)
    monkeypatch.setenv("TRACKING_ALLOWED_ORIGINS", "http://127.0.0.1:5173")
    monkeypatch.setenv("TRACKING_LOCAL_PUBLIC_URL", "http://127.0.0.1:8000")
    monkeypatch.setattr(control, "configured_store", lambda: store)
    app = FastAPI()
    app.include_router(control.create_full_tracking_router())
    with TestClient(app) as client:
        yield client, store


def body(size=524288):
    return {"ownerId": str(uuid4()), "projectId": str(uuid4()), "uploadId": str(uuid4()),
            "filename": "original.mp4", "size": size, "contentType": "video/mp4", "origin": "http://127.0.0.1:5173"}


def path_from_session(value):
    return value["uploadUrl"].removeprefix("http://127.0.0.1:8000")


def completed_local_upload(client, store):
    data = b"0123456789"
    value = body(len(data))
    session = client.post("/api/full-tracking/uploads/init", json=value)
    assert session.status_code == 200
    key = f"uploads/{value['uploadId']}.json"
    record, version = store.read_json(key)
    path = store.path(record["objectKey"])
    path.parent.mkdir(parents=True)
    path.write_bytes(data)
    source = {"uploadId": value["uploadId"], "filename": value["filename"], "size": len(data),
              "objectKey": record["objectKey"], "generation": str(path.stat().st_mtime_ns),
              "checksum": "fixture", "duration": 60.0, "width": 1920, "height": 1080}
    record.update(source=source, offset=len(data))
    store.write_json(key, record, expected=version)
    return key, source, path_from_session(session.json()).replace("/resumable/", "/tracking-media/")


def test_concurrent_local_playback_renews_an_expired_record_once_and_reuses_the_lease(setup):
    client, store = setup
    key, source, media = completed_local_upload(client, store)
    record, version = store.read_json(key)
    record["expires"] = time.time() - 1
    expired_version = store.write_json(key, record, expected=version)
    assert client.get(media, headers={"Range": "bytes=0-1"}).status_code == 404

    start = Barrier(2, timeout=5)

    def playback():
        start.wait()
        return client.post("/api/full-tracking/source/playback", json={"source": source})

    with ThreadPoolExecutor(2) as pool:
        calls = [pool.submit(playback) for _ in range(2)]
        responses = [call.result(timeout=10) for call in calls]
    assert [response.status_code for response in responses] == [200, 200]
    renewed, renewed_version = store.read_json(key)
    assert renewed_version != expired_version
    assert responses[0].json() == responses[1].json() == {
        "url": "http://127.0.0.1:8000" + media, "expiresAt": control.iso(renewed["expires"])}

    repeated = client.post("/api/full-tracking/source/playback", json={"source": source})
    assert repeated.status_code == 200 and repeated.json() == responses[0].json()
    assert store.read_json(key) == (renewed, renewed_version)
    response = client.get(media, headers={"Range": "bytes=3-6", "Origin": record["origin"]})
    assert (response.status_code, response.headers["Content-Range"], response.content) == (206, "bytes 3-6/10", b"3456")


def test_local_playback_keeps_source_token_and_origin_checks(setup):
    client, store = setup
    _, source, media = completed_local_upload(client, store)
    assert client.post("/api/full-tracking/source/playback", json={"source": {**source, "generation": "1"}}).status_code == 404
    assert client.get(media + "invalid", headers={"Range": "bytes=0-1"}).status_code == 404
    assert client.get(media, headers={"Range": "bytes=0-1", "Origin": "https://foreign.invalid"}).status_code == 403
    missing = str(uuid4())
    assert client.get(media.replace(source["uploadId"], missing)).status_code == 404
    assert not (store.root / f".upload-{missing}.lock").exists()
    store.path(source["objectKey"]).unlink()
    response = client.get(media, headers={"Range": "bytes=0-1"})
    assert response.status_code == 409 and response.json()["detail"]["code"] == "SOURCE_CHANGED"


@pytest.mark.parametrize("error,status,code", [
    (Conflict("Local metadata lock timeout"), 409, "TRACKING_BUSY"),
    (PermissionError("Local metadata unavailable"), 503, "FULL_TRACKING_STORAGE_FAILED"),
])
def test_local_media_reports_metadata_lock_failure(setup, monkeypatch, error, status, code):
    client, store = setup
    _, _, media = completed_local_upload(client, store)

    def fail_lock(_):
        raise error

    monkeypatch.setattr(control, "file_lock", fail_lock)
    response = client.get(media, headers={"Range": "bytes=0-1"})
    assert response.status_code == status and response.json()["detail"]["code"] == code


def test_resumable_upload_offset_origin_token_and_completed_bytes(setup):
    client, store = setup
    value = body()
    response = client.post("/api/full-tracking/uploads/init", json=value)
    assert response.status_code == 200
    path = path_from_session(response.json())
    assert response.json()["chunkBytes"] == 8388608
    response = client.put(path, headers={"Content-Range": "bytes */524288"})
    assert response.status_code == 308 and "Range" not in response.headers
    assert client.put(path, headers={"Content-Range": "bytes */524288", "Origin": "https://foreign.invalid"}).status_code == 403
    first = b"a" * 262144
    response = client.put(path, content=first, headers={"Content-Range": "bytes 0-262143/524288"})
    assert response.status_code == 308 and response.headers["Range"] == "bytes=0-262143"
    assert client.put(path + "wrong", headers={"Content-Range": "bytes */524288"}).status_code == 404
    assert client.put(path, content=first, headers={"Content-Range": "bytes 0-262143/524288"}).status_code == 409
    second = b"b" * 262144
    response = client.put(path, content=second, headers={"Content-Range": "bytes 262144-524287/524288"})
    assert response.status_code == 200
    record, _ = store.read_json(f"uploads/{value['uploadId']}.json")
    assert store.path(record["objectKey"]).read_bytes() == first + second
    assert record["crc32"] == zlib.crc32(first + second)
    assert client.put(path, headers={"Content-Range": "bytes */524288"}).status_code == 200


def test_partial_uncommitted_file_tail_can_be_retried(setup):
    client, store = setup
    value = body()
    path = path_from_session(client.post("/api/full-tracking/uploads/init", json=value).json())
    first = b"a" * 262144
    client.put(path, content=first, headers={"Content-Range": "bytes 0-262143/524288"})
    record, _ = store.read_json(f"uploads/{value['uploadId']}.json")
    # Simulate process death after writing bytes but before committing offset.
    with store.path(record["objectKey"]).open("ab") as output:
        output.write(b"uncommitted")
    second = b"b" * 262144
    response = client.put(path, content=second, headers={"Content-Range": "bytes 262144-524287/524288"})
    assert response.status_code == 200
    assert store.path(record["objectKey"]).read_bytes() == first + second


@pytest.mark.parametrize("size,expected", [(4294967296, 200), (4294967297, 422), (0, 422)])
def test_upload_size_bound_is_4gib_without_allocating_the_file(setup, size, expected):
    client, _ = setup
    assert client.post("/api/full-tracking/uploads/init", json=body(size)).status_code == expected


def test_upload_identity_cannot_be_rebound(setup):
    client, _ = setup
    value = body()
    assert client.post("/api/full-tracking/uploads/init", json=value).status_code == 200
    value["ownerId"] = str(uuid4())
    assert client.post("/api/full-tracking/uploads/init", json=value).status_code == 409


def test_source_schema_accepts_10_hours_and_rejects_larger():
    source = {"uploadId": str(uuid4()), "filename": "original.mp4", "size": 1, "duration": 36000, "width": 1920,
              "height": 1080, "objectKey": "placeholder", "generation": "1", "checksum": "value"}
    assert control.Source.model_validate(source).duration == 36000
    source["duration"] = 36000.01
    with pytest.raises(ValueError):
        control.Source.model_validate(source)


def test_project_purge_removes_only_the_named_project_and_jobs(setup):
    client, store = setup
    owner, project, upload, job, other = (str(uuid4()) for _ in range(5))
    original = store.path(f"originals/{owner}/{project}/{upload}")
    original.parent.mkdir(parents=True)
    original.write_bytes(b"video")
    store.write_json(f"uploads/{upload}.json", {"uploadId": upload})
    store.write_json(f"stt-jobs/{job}/state.json", {"state": "completed"})
    store.write_json(f"information/{owner}/{project}/{uuid4()}/state.json", {})
    store.write_json(f"stt-jobs/{other}/state.json", {"state": "completed"})
    store.write_json("source-events/shared/state.json", {})
    response = client.post("/api/full-tracking/projects/purge", json={
        "ownerId": owner, "projectId": project, "uploadIds": [upload], "jobs": {"transcript": [job]}})
    assert response.status_code == 200 and response.json()["deleted"] == 4
    assert not original.exists() and not store.path(f"originals/{owner}/{project}").exists()
    assert store.read_json(f"uploads/{upload}.json") == (None, None)
    assert store.read_json(f"stt-jobs/{job}/state.json") == (None, None)
    assert not store.path(f"information/{owner}/{project}").exists()
    assert store.read_json(f"stt-jobs/{other}/state.json")[0] == {"state": "completed"}
    assert store.read_json("source-events/shared/state.json")[0] == {}
    # Purging again is harmless, and identities are validated.
    assert client.post("/api/full-tracking/projects/purge", json={"ownerId": owner, "projectId": project}).status_code == 200
    assert client.post("/api/full-tracking/projects/purge", json={"ownerId": "../x", "projectId": project}).status_code == 422
