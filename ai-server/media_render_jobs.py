"""Durable MP4 render jobs: one queue runner encodes, stores the output and records progress.

The synchronous /api/media/render routes stay for older backends. Job state, input and the
finished MP4 live below renders/{owner}/{project}/jobs/{job}/ so a project purge removes them.
"""
import copy
from datetime import datetime, timezone
import os
from pathlib import Path
import re
import subprocess
import sys
import threading
import time
import uuid

from fastapi import APIRouter, HTTPException
from fastapi.responses import StreamingResponse
from pydantic import BaseModel, ConfigDict, Field

from full_tracking_engine_process import process_options
from full_tracking_store import Conflict, LocalStore, create_store
import media_render as media

QUEUE_KEY = "queues/render.json"
LEASE_SECONDS = 180
MAX_PENDING = 20
TERMINAL = {"completed", "failed", "cancelled"}
RUNNER_ENV = "HORUBAK_RENDER_RUNNER_ID"
JOB_MESSAGES = {
    "RENDER_JOB_NOT_FOUND": (404, "출력 작업을 찾을 수 없습니다."),
    "RENDER_QUEUE_FULL": (503, "출력 대기열이 가득 찼습니다. 잠시 후 다시 시도해 주세요."),
    "RENDER_OUTPUT_UNAVAILABLE": (409, "완료된 출력 영상이 없습니다."),
    "RENDER_RUNNER_INTERRUPTED": (503, "출력 작업이 중단됐습니다. 다시 시도해 주세요."),
}


def now():
    return datetime.now(timezone.utc).isoformat().replace("+00:00", "Z")


def job_fail(code):
    status, message = JOB_MESSAGES[code]
    raise HTTPException(status, {"code": code, "message": message})


def uuid_text(value):
    text = str(value)
    if str(uuid.UUID(text)) != text:
        raise ValueError("Invalid identity")
    return text


def prefix(owner, project, job):
    return f"renders/{uuid_text(owner)}/{uuid_text(project)}/jobs/{uuid_text(job)}"


def entry_prefix(entry):
    return prefix(entry["ownerId"], entry["projectId"], entry["jobId"])


def edit_json(store, key, initial, mutate):
    """Compare-and-swap edit of one small JSON object."""
    for _ in range(30):
        value, version = store.read_json(key)
        value = copy.deepcopy(value) if value is not None else initial()
        if value is None:
            return None
        outcome = mutate(value)
        try:
            store.write_json(key, value, expected=version or "0")
            return outcome if outcome is not None else value
        except Conflict:
            continue
    raise Conflict("Render state changed concurrently")


def read_state(store, entry):
    state, _ = store.read_json(entry_prefix(entry) + "/state.json")
    return state


def update_state(store, entry, **changes):
    def mutate(state):
        if state["state"] in TERMINAL and changes.get("state") not in (None, state["state"]):
            return state  # A finished job never changes outcome.
        state.update(changes, updatedAt=now())
        return state
    return edit_json(store, entry_prefix(entry) + "/state.json", lambda: None, mutate)


def public_state(state, entry):
    return {"jobId": entry["jobId"], "kind": state["kind"], "state": state["state"], "stage": state["stage"],
            "progress": round(state["progress"], 4), "error": state.get("error"), "outputBytes": state.get("outputBytes"),
            "createdAt": state["createdAt"], "updatedAt": state["updatedAt"]}


# ---- queue: one runner at a time, renewed by heartbeat --------------------------------------

def edit_queue(store, transform):
    for _ in range(20):
        queue, version = store.read_json(QUEUE_KEY)
        queue = copy.deepcopy(queue or {"pending": [], "current": None, "runner": None})
        outcome = transform(queue)
        try:
            store.write_json(QUEUE_KEY, queue, expected=version or "0")
            return outcome
        except Conflict:
            continue
    raise Conflict("Render queue changed concurrently")


def same(left, right):
    return bool(left) and bool(right) and left["jobId"] == right["jobId"]


def enqueue(store, entry):
    """Queue the job and return a new runner identity when no live runner holds the lease."""
    def update(queue):
        if not same(queue["current"], entry) and not any(same(item, entry) for item in queue["pending"]):
            if len(queue["pending"]) >= MAX_PENDING:
                job_fail("RENDER_QUEUE_FULL")
            queue["pending"].append(entry)
        runner = queue["runner"]
        if runner and runner["expires"] > time.time():
            return None
        identity = str(uuid.uuid4())
        queue["runner"] = {"id": identity, "expires": time.time() + LEASE_SECONDS}
        return identity
    return edit_queue(store, update)


def drop_pending(store, entry):
    def update(queue):
        queue["pending"] = [item for item in queue["pending"] if not same(item, entry)]
    edit_queue(store, update)


def abandon(store, identity):
    def update(queue):
        if queue["runner"] and queue["runner"]["id"] == identity:
            queue["runner"]["expires"] = 0
    edit_queue(store, update)


def next_job(store, identity):
    def update(queue):
        if not queue["runner"] or queue["runner"]["id"] != identity:
            raise Conflict("The render runner was replaced")
        if queue["current"]:
            return queue["current"]  # A platform retry resumes the interrupted job.
        if queue["pending"]:
            queue["current"] = queue["pending"].pop(0)
            return queue["current"]
        queue["runner"] = None
        return None
    return edit_queue(store, update)


def acknowledge(store, identity, entry):
    def update(queue):
        if not queue["runner"] or queue["runner"]["id"] != identity or not same(queue["current"], entry):
            raise Conflict("The render runner was replaced")
        queue["current"] = None
    edit_queue(store, update)


def runner_alive(store):
    queue, _ = store.read_json(QUEUE_KEY)
    runner = (queue or {}).get("runner")
    return bool(runner and runner["expires"] > time.time())


def launch_runner(store, identity):
    if isinstance(store, LocalStore):
        subprocess.Popen([sys.executable, str(Path(__file__).resolve())], cwd=Path(__file__).parent,
                         env={**os.environ, RUNNER_ENV: identity, "PYTHONUNBUFFERED": "1"},
                         stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, **process_options())
        return
    from google.auth.transport.requests import AuthorizedSession
    resource = os.getenv("TRACKING_JOB_RESOURCE", "")
    if not re.fullmatch(r"projects/[A-Za-z0-9_-]+/locations/[a-z0-9-]+/jobs/[a-z0-9-]+", resource):
        media.fail("MEDIA_RENDER_NOT_CONFIGURED")
    response = AuthorizedSession(store.client._credentials).post(
        "https://run.googleapis.com/v2/" + resource + ":run",
        json={"overrides": {"taskCount": 1, "containerOverrides": [{"args": ["media_render_jobs.py"],
              "env": [{"name": RUNNER_ENV, "value": identity}]}]}}, timeout=30, allow_redirects=False)
    response.raise_for_status()


def dispatch(store, entry):
    identity = enqueue(store, entry)
    if identity is None:
        return
    try:
        launch_runner(store, identity)
    except Exception:
        abandon(store, identity)
        raise


# ---- execution ----------------------------------------------------------------------------

def error_detail(error):
    if isinstance(error, HTTPException) and isinstance(error.detail, dict):
        return {"code": error.detail.get("code", "MEDIA_RENDER_FAILED"), "message": error.detail.get("message", "")}
    status, message = media.MESSAGES["MEDIA_RENDER_FAILED"]
    return {"code": "MEDIA_RENDER_FAILED", "message": message}


def run_job(store, entry, guard=lambda: None):
    state = read_state(store, entry)
    if state is None or state["state"] in TERMINAL:
        return state
    if state.get("cancelRequested"):
        return update_state(store, entry, state="cancelled", stage="cancelled")
    data, _ = store.read_json(entry_prefix(entry) + "/input.json")
    try:
        value = media.validate_assembly(data["request"]) if state["kind"] == "assembly" else media.validate_request(data["request"])
    except HTTPException as error:
        return update_state(store, entry, state="failed", stage="failed", error=error_detail(error))
    update_state(store, entry, state="running", stage="encoding", progress=0.0, error=None)
    lock = threading.Lock()
    lock.acquire()  # RenderSession releases the slot it owns on close().
    session = (media.AssemblySession if state["kind"] == "assembly" else media.RenderSession)(lock, value)
    last = {"progress": 0.0}

    def progress(fraction):
        if fraction - last["progress"] >= .02:
            last["progress"] = fraction
            update_state(store, entry, progress=fraction)
    session.on_progress = progress
    stop = threading.Event()
    cancelled = threading.Event()

    def watch():
        while not stop.wait(1):
            try:
                guard()
                current = read_state(store, entry)
                if current and current.get("cancelRequested"):
                    cancelled.set()
                    session.cancel.set()
                    return
            except Exception:
                session.cancel.set()
                return
    watcher = threading.Thread(target=watch, daemon=True)
    watcher.start()
    try:
        session.encode()
        update_state(store, entry, stage="storing", progress=.99)
        size = store.put_file(entry_prefix(entry) + "/output.mp4", session.output)
        return update_state(store, entry, state="completed", stage="completed", progress=1.0, outputBytes=size)
    except Exception as error:
        if cancelled.is_set():
            return update_state(store, entry, state="cancelled", stage="cancelled")
        guard()  # A lost lease leaves the job current for the platform retry.
        return update_state(store, entry, state="failed", stage="failed", error=error_detail(error))
    finally:
        stop.set()
        watcher.join(timeout=2)
        session.close()


def run_pending(store, identity, execute=run_job):
    stopped, lost = threading.Event(), threading.Event()

    def refresh():
        def update(queue):
            if not queue["runner"] or queue["runner"]["id"] != identity:
                raise Conflict("The render runner was replaced")
            queue["runner"]["expires"] = time.time() + LEASE_SECONDS
        edit_queue(store, update)

    def heartbeat():
        while not stopped.wait(5):
            try:
                refresh()
            except Exception:
                lost.set()
                return

    def guard():
        if lost.is_set():
            raise RuntimeError("The render runner lost its lease")

    refresh()
    thread = threading.Thread(target=heartbeat, daemon=True)
    thread.start()
    try:
        while True:
            guard()
            entry = next_job(store, identity)
            if entry is None:
                return
            result = execute(store, entry, guard)
            guard()
            if result is not None and result["state"] not in TERMINAL:
                raise RuntimeError("The render execution was interrupted")
            acknowledge(store, identity, entry)
    finally:
        stopped.set()
        thread.join(timeout=2)


# ---- internal API (service-token protected by main.ServiceBoundary) ----------------------

class Identity(BaseModel):
    model_config = ConfigDict(extra="forbid")
    jobId: uuid.UUID
    ownerId: uuid.UUID
    projectId: uuid.UUID

    def entry(self):
        return {"jobId": str(self.jobId), "ownerId": str(self.ownerId), "projectId": str(self.projectId)}


class CreateInput(Identity):
    kind: str = Field(pattern="^(single|assembly)$")
    request: dict


def configured_store():
    if os.getenv("MEDIA_RENDER_ENABLED") != "1":
        media.fail("MEDIA_RENDER_NOT_CONFIGURED")
    try:
        return create_store()
    except (ImportError, ValueError):
        media.fail("MEDIA_RENDER_NOT_CONFIGURED")


def create_render_jobs_router():
    router = APIRouter(prefix="/api/media/render-jobs")

    def existing(store, entry):
        state = read_state(store, entry)
        if state is None:
            job_fail("RENDER_JOB_NOT_FOUND")
        return state

    @router.post("")
    def create(value: CreateInput):
        store = configured_store()
        entry = value.entry()
        request = value.request
        if str(request.get("ownerId")) != entry["ownerId"] or str(request.get("projectId")) != entry["projectId"]:
            media.fail("MEDIA_RENDER_INVALID")
        # Validate before persisting: an invalid edit never becomes a queued job.
        media.validate_assembly(request) if value.kind == "assembly" else media.validate_request(request)
        key = entry_prefix(entry)
        state = read_state(store, entry)
        if state is None:
            store.write_json(key + "/input.json", {"request": request})
            try:
                store.write_json(key + "/state.json", {"kind": value.kind, "state": "queued", "stage": "queued", "progress": 0.0,
                                                       "error": None, "createdAt": now(), "updatedAt": now()}, expected="0")
            except Conflict:
                pass  # The same job id was created concurrently: idempotent.
            state = read_state(store, entry)
        if state["state"] not in TERMINAL:
            dispatch(store, entry)
        return public_state(read_state(store, entry), entry)

    @router.post("/status")
    def status(value: Identity):
        store = configured_store()
        entry = value.entry()
        state = existing(store, entry)
        if state["state"] not in TERMINAL and not runner_alive(store):
            dispatch(store, entry)  # Relaunch after a crashed or expired runner; the job resumes from the start.
            state = existing(store, entry)
        return public_state(state, entry)

    @router.post("/cancel")
    def cancel(value: Identity):
        store = configured_store()
        entry = value.entry()
        state = existing(store, entry)
        if state["state"] == "queued":
            drop_pending(store, entry)
            state = update_state(store, entry, state="cancelled", stage="cancelled", cancelRequested=True)
        elif state["state"] not in TERMINAL:
            state = update_state(store, entry, cancelRequested=True)
        return public_state(state, entry)

    @router.post("/output")
    def output(value: Identity):
        store = configured_store()
        entry = value.entry()
        if existing(store, entry)["state"] != "completed":
            job_fail("RENDER_OUTPUT_UNAVAILABLE")
        try:
            context = store.open_object(entry_prefix(entry) + "/output.mp4")
            stream, size = context.__enter__()
        except FileNotFoundError:
            job_fail("RENDER_OUTPUT_UNAVAILABLE")
        if not 0 < size <= media.MAX_OUTPUT_BYTES:
            context.__exit__(None, None, None)
            job_fail("RENDER_OUTPUT_UNAVAILABLE")

        def blocks():
            try:
                remaining = size
                while remaining:
                    block = stream.read(min(media.CHUNK_BYTES, remaining))
                    if not block:
                        raise RuntimeError("Stored output ended early")
                    remaining -= len(block)
                    yield block
            finally:
                context.__exit__(None, None, None)
        return StreamingResponse(blocks(), media_type="video/mp4", headers={
            "X-Horubak-Render-Protocol": "mp4-v1", "X-Horubak-Render-Bytes": str(size), "Cache-Control": "no-store"})

    @router.post("/discard")
    def discard(value: Identity):
        store = configured_store()
        entry = value.entry()
        state = read_state(store, entry)
        if state is not None and state["state"] not in TERMINAL:
            media.fail("MEDIA_RENDER_BUSY")
        store.delete(entry_prefix(entry))
        return {"jobId": entry["jobId"], "discarded": True}

    return router


if __name__ == "__main__":
    run_pending(create_store(), os.environ[RUNNER_ENV])
