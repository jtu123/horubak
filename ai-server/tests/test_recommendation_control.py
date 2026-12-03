import copy
import time
import uuid

from fastapi.testclient import TestClient
import pytest

import main
import recommendation_control as control
import recommendation_dispatch as queue
import recommendation_job as jobs
from test_full_tracking_job import MemoryStore, source


@pytest.fixture
def setup(monkeypatch):
    store = MemoryStore()
    config = {'model': 'test-only-model', 'maxCalls': 100, 'maxCostUsd': 1, 'deadlineSeconds': 100}
    monkeypatch.setattr(jobs, 'configuration', lambda: config)
    monkeypatch.setattr(control, 'configured_store', lambda: store)
    monkeypatch.setattr(control, 'readiness', lambda: {'configured': True, 'reason': None})
    monkeypatch.setenv('ANALYSIS_SERVICE_TOKEN', 'test-only-recommendation-service-token-1234')
    client = TestClient(main.app)
    return store, client, {'Authorization': 'Bearer test-only-recommendation-service-token-1234'}


def create(store, original=None):
    identity = str(uuid.uuid4())
    jobs.create_job(store, identity, original or source(), {'purpose': '시험'})
    return identity


def test_control_requires_auth_and_bounds_settings_input(setup):
    _, client, headers = setup
    assert client.post('/api/recommendations/full/jobs/config', json={}).status_code == 401
    assert client.post('/api/recommendations/full/jobs/config', json={}, headers=headers).json() == {'configured': True, 'reason': None}
    assert client.post('/api/recommendations/full/jobs/config', json={'enabled': True}, headers=headers).status_code == 422


def test_create_cancel_and_explicit_resume(setup):
    store, client, headers = setup
    identity = str(uuid.uuid4())
    response = client.post('/api/recommendations/full/jobs/create', headers=headers,
                           json={'jobId': identity, 'source': source(), 'input': {'purpose': '핵심 장면'}})
    assert response.status_code == 200, response.text
    assert response.json()['state'] == 'queued'
    response = client.post('/api/recommendations/full/jobs/cancel', headers=headers, json={'jobId': identity})
    assert response.json()['state'] == 'cancelled'
    response = client.post('/api/recommendations/full/jobs/resume', headers=headers, json={'jobId': identity})
    assert response.json()['state'] == 'queued'


def test_queue_allows_one_pending_per_owner_and_one_runner(setup):
    store, _, _ = setup
    original = source()
    first = create(store, original)
    second = create(store, original)
    third = create(store, original)
    runner = queue.enqueue(store, first)
    assert runner and queue.enqueue(store, first) is None
    assert queue.next_job(store, runner) == first
    assert queue.enqueue(store, second) is None
    with pytest.raises(queue.QueueFull):
        queue.enqueue(store, third)


def test_unknown_dispatch_response_is_not_relaunched(setup, monkeypatch):
    store, _, _ = setup
    identity = create(store)
    calls = []
    def unknown(*_):
        calls.append(1)
        raise TimeoutError('test-only lost response')
    monkeypatch.setattr(control, 'launch_runner', unknown)
    with pytest.raises(TimeoutError):
        control.execute_job(store, identity)
    control.execute_job(store, identity)
    assert len(calls) == 1
    assert jobs.job_status(store, identity)['error']['code'] == 'DISPATCH_UNKNOWN'


@pytest.mark.parametrize('previous_execution', [False, True])
def test_expired_unknown_execution_is_interrupted_not_silently_restarted(setup, monkeypatch, previous_execution):
    store, _, _ = setup
    identity = create(store)
    queue.enqueue(store, identity)
    record, version = store.read_json(queue.QUEUE_KEY)
    record['runner']['expires'] = 0
    store.write_json(queue.QUEUE_KEY, record, expected=version)
    jobs.update_state(store, identity, {'_heartbeat': time.time() - 200})
    if previous_execution:
        store.write_json(jobs.key(identity, 'execution.json'), {'id': 'previous-running'})
    inspected = []
    monkeypatch.setattr(control, 'execution_active', lambda _store, execution: inspected.append(execution) or True)
    assert control.reconcile_job(store, identity)['state'] == 'interrupted'
    assert inspected == []


def test_live_pending_runner_does_not_fall_back_to_previous_execution(setup, monkeypatch):
    store, _, _ = setup
    identity = create(store)
    jobs.update_state(store, identity, {'_heartbeat': time.time() - 200})
    store.write_json(jobs.key(identity, 'execution.json'), {'id': 'previous-finished'})
    queue.enqueue(store, identity)
    inspected = []
    monkeypatch.setattr(control, 'execution_active', lambda _store, execution: inspected.append(execution) or False)
    assert control.reconcile_job(store, identity)['state'] == 'queued'
    assert inspected == []


def test_other_job_runner_is_not_used_to_reconcile_this_job(setup, monkeypatch):
    store, _, _ = setup
    identity, other = create(store), create(store)
    jobs.update_state(store, identity, {'_heartbeat': time.time() - 200})
    previous = {'id': 'previous-finished'}
    store.write_json(jobs.key(identity, 'execution.json'), previous)
    runner = queue.enqueue(store, other)
    queue.set_execution(store, runner, {'id': 'other-running'})
    inspected = []
    def active(_store, execution):
        inspected.append(execution)
        return execution['id'] == 'other-running'
    monkeypatch.setattr(control, 'execution_active', active)
    assert control.reconcile_job(store, identity)['state'] == 'interrupted'
    assert inspected == [previous]
    assert store.read_json(queue.QUEUE_KEY)[0]['runner']['expires'] > time.time()


def test_current_runner_finished_execution_still_interrupts_job(setup, monkeypatch):
    store, _, _ = setup
    identity = create(store)
    jobs.update_state(store, identity, {'_heartbeat': time.time() - 200})
    runner = queue.enqueue(store, identity)
    queue.set_execution(store, runner, {'id': 'current-finished'})
    monkeypatch.setattr(control, 'execution_active', lambda *_: False)
    assert control.reconcile_job(store, identity)['state'] == 'interrupted'
    assert store.read_json(queue.QUEUE_KEY)[0]['runner']['expires'] == 0
