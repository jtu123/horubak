from uuid import uuid4
import threading

import pytest

import information_dispatch as queue
from full_tracking_job import JobInterrupted
from full_tracking_store import LocalStore


def test_one_durable_runner_drains_in_order_and_duplicate_enqueues_once(tmp_path):
    store=LocalStore(tmp_path);first,second=str(uuid4()),str(uuid4())
    runner=queue.enqueue(store,first);assert runner
    assert queue.enqueue(store,first) is None
    assert queue.enqueue(store,second) is None
    visited=[]
    def analyze(store,identity,external_guard):external_guard();visited.append(identity);return {'state':'completed'}
    queue.run_pending(store,runner,analyze=analyze)
    assert visited==[first,second]
    assert store.read_json(queue.QUEUE_KEY)[0]=={'pending':[],'current':None,'runner':None}


def test_pending_budget_and_cancellation_do_not_spawn_extra_runners(tmp_path):
    store=LocalStore(tmp_path);identities=[str(uuid4()) for _ in range(21)]
    runner=queue.enqueue(store,identities[0])
    for identity in identities[1:20]:assert queue.enqueue(store,identity) is None
    with pytest.raises(queue.QueueFull):queue.enqueue(store,identities[20])
    assert queue.drop_pending(store,identities[19])
    assert queue.next_job(store,runner)==identities[0]
    assert not queue.drop_pending(store,identities[0])


def test_interrupt_preserves_current_for_explicit_recovery(tmp_path):
    store=LocalStore(tmp_path);identity=str(uuid4());runner=queue.enqueue(store,identity)
    stop=threading.Event()
    def analyze(store,identity,external_guard):stop.set();external_guard()
    with pytest.raises(JobInterrupted):queue.run_pending(store,runner,analyze=analyze,interrupt=stop)
    assert store.read_json(queue.QUEUE_KEY)[0]['current']==identity
    # Cleanup has finished: a resume can elect a new runner immediately.
    assert queue.enqueue(store,identity) is not None


def test_late_acknowledgement_does_not_drop_concurrent_resume(tmp_path):
    store=LocalStore(tmp_path);identity=str(uuid4());runner=queue.enqueue(store,identity)
    assert queue.next_job(store,runner)==identity
    store.write_json(f'information-jobs/{identity}/state.json',{'state':'queued'})
    assert queue.enqueue(store,identity) is None
    queue.acknowledge(store,runner,identity)
    assert queue.next_job(store,runner)==identity
