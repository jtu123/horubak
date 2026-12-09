"""SFR-007 publication recovery must coexist with kjh's stored v2 evaluation."""
import copy
import uuid

import pytest

import recommendation_job as jobs
from full_tracking_job import JobInterrupted
from test_full_tracking_job import MemoryStore, source
from test_recommendation_evaluation import candidate, plan as evaluation_plan


def rejected_evaluation_job(monkeypatch, selected, interrupt_at=None):
    config = {'model': 'offline-integration', 'maxCalls': 100, 'maxCostUsd': 1,
              'deadlineSeconds': 100, 'coverage': {'version': 'continuous-facts-v2'},
              'evaluation': evaluation_plan()['configuration']['evaluation']}
    monkeypatch.setattr(jobs, 'configuration', lambda: config)
    monkeypatch.setenv('RECOMMENDATION_ANALYSIS_RANGE_ENABLED', 'true')
    store, identity = MemoryStore(), str(uuid.uuid4())
    request = {'purpose': '검증한 사건', 'signals': ['visual']}
    if selected:
        request['analysisRange'] = {'startSeconds': 150, 'endSeconds': 200}
    jobs.create_job(store, identity, source(600), request)
    expected = candidate('candidate-' + 'b' * 64, 160)
    calls = []

    def generate(*_):
        calls.append('generation')
        return {'candidates': [copy.deepcopy(expected)], 'observations': [],
                'errorCode': 'PROVIDER_REJECTED', 'stopReason': 'PROVIDER_REJECTED',
                'evaluationMedia': []}

    monkeypatch.setattr(jobs, 'generate_chunk', generate)
    monkeypatch.setattr(jobs, 'run_evaluation', lambda *_args, **_kwargs:
                        pytest.fail('Permanent generation rejection must fence evaluation requests'))
    write = store.write_json
    interrupted = []

    def interrupted_write(path, value, expected=None):
        version = write(path, value, expected)
        at_boundary = ((interrupt_at == 'checkpoint' and path == jobs.key(identity, 'checkpoint.json')
                        and value.get('manifest'))
                       or (interrupt_at == 'result' and path == jobs.key(identity, 'results/1.json'))
                       or (interrupt_at == 'pointer' and path == jobs.key(identity, 'state.json')
                           and value['resultVersion'] == 1))
        if at_boundary and not interrupted:
            interrupted.append(True)
            raise JobInterrupted('offline integration write boundary')
        return version

    monkeypatch.setattr(store, 'write_json', interrupted_write)
    initial = jobs.run_job(store, identity)
    monkeypatch.setattr(store, 'write_json', write)
    assert calls == ['generation']
    assert bool(interrupted) == bool(interrupt_at)
    return store, identity, calls, initial, config


@pytest.mark.parametrize('selected', [False, True])
@pytest.mark.parametrize('interrupt_at', [None, 'checkpoint', 'result', 'pointer'])
def test_permanent_rejection_preserves_v2_without_generation_or_evaluation_retry(monkeypatch, selected, interrupt_at):
    store, identity, calls, initial, _ = rejected_evaluation_job(monkeypatch, selected, interrupt_at)
    if interrupt_at:
        assert initial['state'] == 'interrupted' and initial['resumeAllowed']
        assert jobs.resume_job(store, identity)['state'] == 'queued'
    status = jobs.run_job(store, identity)
    public = jobs.read_result(store, identity)
    assert status['state'] == 'partial' and status['error']['code'] == 'PROVIDER_REJECTED'
    assert status['resultVersion'] == status['candidateCount'] == 1
    assert not status['resumeAllowed'] and status['usage']['calls'] == 0
    assert status['completedChunks'] == 0 and status['analyzedRanges'] == []
    assert calls == ['generation']
    assert public['schemaVersion'] == 2 and public['evaluation']['state'] == 'unevaluated'
    assert public['evaluation']['coverage']['total'] == 1
    assert public['candidates'][0]['id'] == 'candidate-' + 'b' * 64
    assert all('_evaluationMedia' not in item for item in public['candidates'])
    before = copy.deepcopy(public)
    assert jobs.run_job(store, identity) == status
    assert jobs.read_result(store, identity) == before
    assert store.read_json(jobs.key(identity, 'results/2.json'))[0] is None
    with pytest.raises(ValueError, match='not resumable'):
        jobs.resume_job(store, identity)


@pytest.mark.parametrize('selected', [False, True])
@pytest.mark.parametrize('guard', ['source', 'chunk', 'cancel', 'config'])
def test_v2_publication_recovery_checks_existing_guards_before_publishing(monkeypatch, selected, guard):
    store, identity, calls, initial, config = rejected_evaluation_job(monkeypatch, selected, 'checkpoint')
    assert initial['state'] == 'interrupted' and initial['resultVersion'] == 0
    plan = jobs.plan_for(store, identity)
    if guard == 'source':
        monkeypatch.setattr(store, 'source_sha256', lambda *_: 'c' * 64)
    elif guard == 'chunk':
        checkpoint, _ = jobs.checkpoint_for(store, plan)
        path = checkpoint['manifest'][0]['key']
        value, version = store.read_json(path)
        value['candidates'] = []
        store.write_json(path, value, expected=version)
    elif guard == 'cancel':
        store.write_json(jobs.key(identity, 'command.json'), {'cancelRequested': True})
    else:
        monkeypatch.setattr(jobs, 'configuration', lambda: {**config, 'model': 'different-model'})
    status = jobs.run_job(store, identity)
    assert status['state'] == ('cancelled' if guard == 'cancel' else 'failed')
    if guard == 'config':
        assert status['error']['code'] == 'CONFIG_CHANGED'
    assert status['resultVersion'] == status['candidateCount'] == 0
    assert store.read_json(jobs.key(identity, 'results/1.json'))[0] is None
    assert jobs.plan_for(store, identity) == plan and calls == ['generation']
