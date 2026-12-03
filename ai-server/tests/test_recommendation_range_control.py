import uuid

import pytest

import recommendation_control as control
import recommendation_job as jobs
from test_full_tracking_job import source
from test_recommendation_control import setup


@pytest.mark.parametrize('selected', [None, {'startSeconds': 150, 'endSeconds': 170},
    {'startSeconds': 200, 'endSeconds': 150}, {'startSeconds': 240, 'endSeconds': 280}])
def test_invalid_range_is_rejected_before_storage_or_dispatch(setup, monkeypatch, selected):
    _, client, headers = setup
    calls = []
    monkeypatch.setattr(control, 'configured_store', lambda: calls.append('store'))
    response = client.post('/api/recommendations/full/jobs/create', headers=headers,
        json={'jobId': str(uuid.uuid4()), 'source': source(262.757007),
              'input': {'purpose': '실제 플레이', 'analysisRange': selected}})
    assert response.status_code == 422 and calls == []


@pytest.mark.parametrize('readiness', [{'configured': True, 'reason': None},
                                     {'configured': True, 'reason': None, 'analysisRangeVersion': 0}])
def test_range_unsupported_control_refuses_before_job_write(setup, monkeypatch, readiness):
    store, client, headers = setup
    monkeypatch.setenv('RECOMMENDATION_ANALYSIS_RANGE_ENABLED', 'true')
    monkeypatch.setattr(control, 'readiness', lambda: readiness)
    response = client.post('/api/recommendations/full/jobs/create', headers=headers,
        json={'jobId': str(uuid.uuid4()), 'source': source(262.757007),
              'input': {'purpose': '실제 플레이', 'analysisRange': {'startSeconds': 150, 'endSeconds': 200}}})
    assert response.status_code == 503 and response.json()['detail']['code'] == 'RECOMMENDATION_RANGE_UNSUPPORTED'
    assert store.objects == {}


def test_supported_range_control_echoes_original_source_and_fixed_input(setup, monkeypatch):
    store, client, headers = setup
    monkeypatch.setenv('RECOMMENDATION_ANALYSIS_RANGE_ENABLED', 'true')
    monkeypatch.setattr(control, 'readiness', lambda: {'configured': True, 'reason': None, 'analysisRangeVersion': 1})
    identity = str(uuid.uuid4())
    selected = {'startSeconds': 150, 'endSeconds': 200}
    response = client.post('/api/recommendations/full/jobs/create', headers=headers,
        json={'jobId': identity, 'source': source(262.757007), 'input': {'purpose': '실제 플레이', 'analysisRange': selected}})
    assert response.status_code == 200
    assert response.json()['duration'] == 262.757007 and response.json()['processedSeconds'] == 0
    assert response.json()['totalChunks'] == 1 and response.json()['input']['analysisRange'] == selected
    assert jobs.plan_for(store, identity)['configuration']['analysisRangeVersion'] == 1
