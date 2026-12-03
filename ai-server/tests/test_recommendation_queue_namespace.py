import pytest

import recommendation_dispatch as dispatch
from test_full_tracking_job import MemoryStore


def test_staging_queue_does_not_consume_the_default_runner(monkeypatch):
    store = MemoryStore()
    monkeypatch.delenv('RECOMMENDATION_QUEUE_NAMESPACE', raising=False)
    dispatch.edit_queue(store, lambda queue: queue.update(current='production-job'))
    monkeypatch.setenv('RECOMMENDATION_QUEUE_NAMESPACE', 't10-stage')
    dispatch.edit_queue(store, lambda queue: queue.update(current='staging-job'))
    assert store.read_json('queues/recommendations.json')[0]['current'] == 'production-job'
    assert store.read_json('queues/recommendations-t10-stage.json')[0]['current'] == 'staging-job'
    assert dispatch.execution_for(store, 'production-job') is None
    monkeypatch.delenv('RECOMMENDATION_QUEUE_NAMESPACE')
    assert dispatch.queue_key() == dispatch.QUEUE_KEY


@pytest.mark.parametrize('namespace', ['../production', 'Upper', 'a/b', 'x' * 51])
def test_invalid_queue_names_are_rejected_before_storage(monkeypatch, namespace):
    monkeypatch.setenv('RECOMMENDATION_QUEUE_NAMESPACE', namespace)
    with pytest.raises(ValueError, match='namespace'):
        dispatch.edit_queue(MemoryStore(), lambda queue: None)
