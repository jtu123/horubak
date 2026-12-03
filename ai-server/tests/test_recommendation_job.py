import uuid

import pytest

import recommendation_job as jobs
from full_tracking_job import JobInterrupted, LeaseLost, digest
from recommendation_model import validated_candidates
from test_full_tracking_job import MemoryStore, source
from tracking_worker import TrackingFailure


@pytest.fixture
def configured(monkeypatch):
    config = {'model': 'unit-test-model', 'maxCalls': 50, 'maxCostUsd': 1, 'deadlineSeconds': 100,
              'framesPerWindow': 12, 'capabilities': ['images'], 'audioSeconds': 20}
    monkeypatch.setattr(jobs, 'configuration', lambda: config)
    return config


def collect(store, source, start, end, config, heartbeat):
    heartbeat()
    return {'parts': [{'id': 'frame', 'mimeType': 'image/jpeg', 'data': b'fake-only'}],
            'evidence': [{'id': f'frame-{start}', 'kind': 'scene', 'start': max(start, end - 15), 'end': end - 14.999,
                          'description': '고정 시험 프레임'}], 'observations': [{'id': f'frame-{start}', 'kind': 'scene', 'start': start, 'end': end}]}


def recommend(store, plan, pack, start, end, heartbeat):
    heartbeat()
    payload = {'candidates': [{'startSeconds': max(0, end - 35), 'durationSeconds': min(35, end),
                'title': '시험 후보', 'reason': '고정 시험 근거', 'evidenceIds': [pack['evidence'][0]['id']], 'claimKind': 'observable'}]}
    return validated_candidates(payload, pack['evidence'], plan['source'], plan['id'], start, end)


def initialize(store, duration=625):
    identity = str(uuid.uuid4())
    jobs.create_job(store, identity, source(duration), {'purpose': '시연', 'targetCount': 5})
    return identity


def test_entire_timeline_tail_and_immutable_results(configured):
    store = MemoryStore()
    identity = initialize(store)
    result = jobs.run_job(store, identity, collect=collect, recommend=recommend)
    assert result['state'] == 'completed'
    assert result['processedSeconds'] == 625
    assert result['completedChunks'] == 3
    assert result['analyzedRanges'][-1] == {'start': 600, 'end': 625}
    candidates = jobs.read_result(store, identity)['candidates']
    assert len(candidates) == 3
    assert candidates[-1]['endSeconds'] == 625
    record, version = store.read_json(jobs.key(identity, 'results/1.json'))
    record['result']['candidates'][0]['title'] = '변조'
    store.write_json(jobs.key(identity, 'results/1.json'), record, expected=version)
    with pytest.raises(ValueError, match='result changed'):
        jobs.read_result(store, identity)


@pytest.mark.parametrize('failed_start', [0, 300])
def test_partial_retry_preserves_published_version_and_ids(configured, failed_start):
    store = MemoryStore()
    identity = initialize(store)
    def fail_once(store, plan, pack, start, end, heartbeat):
        if start == failed_start:
            raise TrackingFailure('PROVIDER_RETRYABLE', '시험용 일시 오류')
        return recommend(store, plan, pack, start, end, heartbeat)
    first = jobs.run_job(store, identity, collect=collect, recommend=fail_once)
    assert first['state'] == 'partial' and first['resumeAllowed']
    original = jobs.read_result(store, identity, 1)
    assert first['completedChunks'] == 2
    jobs.resume_job(store, identity)
    second = jobs.run_job(store, identity, collect=collect, recommend=recommend)
    assert second['state'] == 'completed' and second['resultVersion'] == 2
    assert second['processedSeconds'] == 625
    assert jobs.read_result(store, identity, 1) == original
    assert all(item in jobs.read_result(store, identity, 2)['candidates'] for item in original['candidates'])


def test_cancel_before_publication_drops_late_response(configured):
    store = MemoryStore()
    identity = initialize(store, 100)
    def cancelled(store, plan, pack, start, end, heartbeat):
        jobs.cancel_job(store, identity)
        return recommend(store, plan, pack, start, end, lambda: None)
    result = jobs.run_job(store, identity, collect=collect, recommend=cancelled)
    assert result['state'] == 'cancelled' and result['resultVersion'] == 0
    with pytest.raises(TrackingFailure):
        jobs.read_result(store, identity)


def test_changed_profile_rejects_resume(configured, monkeypatch):
    store = MemoryStore()
    identity = initialize(store)
    jobs.cancel_job(store, identity)
    monkeypatch.setattr(jobs, 'configuration', lambda: {**configured, 'model': 'changed'})
    with pytest.raises(ValueError):
        jobs.resume_job(store, identity)


def test_create_joins_only_identical_snapshot(configured):
    store = MemoryStore()
    identity = initialize(store)
    plan = jobs.plan_for(store, identity)
    assert jobs.create_job(store, identity, plan['source'], plan['input'])['id'] == identity
    with pytest.raises(ValueError):
        jobs.create_job(store, identity, plan['source'], {'purpose': '다른 목적'})


def test_visual_only_discards_unused_transcript_reference(configured):
    store = MemoryStore()
    identity = str(uuid.uuid4())
    job = jobs.create_job(store, identity, source(60), {'purpose': '장면', 'signals': ['visual']},
                          {'jobId': str(uuid.uuid4()), 'sourceSha256': 'a' * 64})
    assert job['transcript'] is None
    assert jobs.run_job(store, identity, collect=collect, recommend=recommend)['state'] == 'completed'


def test_cancellation_wins_over_late_terminal_updates(configured):
    store = MemoryStore()
    identity = initialize(store)
    jobs.update_state(store, identity, {'state': 'running', '_runId': 'test-run'})
    assert jobs.cancel_job(store, identity)['state'] == 'cancelling'
    jobs.update_state(store, identity, {'state': 'completed'}, run_id='test-run')
    assert jobs.job_status(store, identity)['state'] == 'cancelled'


def test_resume_fences_late_previous_execution_state(configured):
    store = MemoryStore()
    identity = initialize(store)
    jobs.update_state(store, identity, {'state': 'interrupted', '_runId': 'previous-run', '_heartbeat': jobs.time.time() - 200})
    resumed_at = jobs.time.time()
    jobs.resume_job(store, identity)
    with pytest.raises(LeaseLost):
        jobs.update_state(store, identity, {'state': 'failed'}, run_id='previous-run')
    assert jobs.job_status(store, identity)['state'] == 'queued'
    assert store.read_json(jobs.key(identity, 'state.json'))[0]['_heartbeat'] >= resumed_at


@pytest.mark.parametrize('duration,stopped_index', [(100, 0), (625, 1), (625, 2)])
@pytest.mark.parametrize('stop', ['interrupt', 'cancel'])
def test_resume_rebuilds_progress_after_checkpoint_state_write_gap(configured, monkeypatch, duration, stopped_index, stop):
    store = MemoryStore()
    identity = initialize(store, duration)
    original_write = store.write_json
    stopped = []
    recommended = []
    def write(key, value, expected=None):
        version = original_write(key, value, expected)
        if (key == jobs.key(identity, 'checkpoint.json') and value.get('manifest')
                and value['manifest'][-1]['index'] == stopped_index and not stopped):
            stopped.append(True)
            if stop == 'cancel':
                jobs.cancel_job(store, identity)
            raise JobInterrupted()
        return version
    def record(store, plan, pack, start, end, heartbeat):
        recommended.append(start)
        return recommend(store, plan, pack, start, end, heartbeat)
    monkeypatch.setattr(store, 'write_json', write)
    initial = jobs.run_job(store, identity, collect=collect, recommend=record)
    assert initial['state'] == ('cancelled' if stop == 'cancel' else 'interrupted')
    jobs.resume_job(store, identity)
    result = jobs.run_job(store, identity, collect=collect, recommend=record)
    count = jobs.math.ceil(duration / jobs.CHUNK_SECONDS)
    expected = [{'start': index * 300, 'end': min((index + 1) * 300, duration)} for index in range(count)]
    assert result['state'] == 'completed'
    assert result['processedSeconds'] == duration and result['completedChunks'] == count
    assert result['scanRanges'] == result['analyzedRanges'] == expected
    assert result['failedRanges'] == []
    assert len(recommended) == len(set(recommended)) == count
    assert jobs.read_result(store, identity)['resultVersion'] == result['resultVersion']


def test_resume_rebuilds_failed_ranges_from_durable_checkpoint(configured, monkeypatch):
    store = MemoryStore()
    identity = initialize(store)
    original_write = store.write_json
    stopped = []
    def write(key, value, expected=None):
        version = original_write(key, value, expected)
        if key == jobs.key(identity, 'checkpoint.json') and len(value.get('manifest', [])) == 3 and not stopped:
            stopped.append(True)
            raise JobInterrupted()
        return version
    def permanent_failure(store, plan, pack, start, end, heartbeat):
        if start == 0:
            raise TrackingFailure('PROVIDER_REJECTED', '시험용 거부')
        return recommend(store, plan, pack, start, end, heartbeat)
    monkeypatch.setattr(store, 'write_json', write)
    assert jobs.run_job(store, identity, collect=collect, recommend=permanent_failure)['state'] == 'interrupted'
    jobs.resume_job(store, identity)
    result = jobs.run_job(store, identity, collect=collect, recommend=recommend)
    assert result['state'] == 'partial' and result['processedSeconds'] == 625
    assert result['completedChunks'] == 2 and len(result['scanRanges']) == 3
    assert result['analyzedRanges'] == [{'start': 300, 'end': 600}, {'start': 600, 'end': 625}]
    assert result['failedRanges'] == [{'start': 0, 'end': 300, 'code': 'PROVIDER_REJECTED'}]
    assert len(jobs.read_result(store, identity)['candidates']) == 2


@pytest.mark.parametrize('changed', ['chunk', 'manifest-error', 'manifest-source'])
def test_progress_recovery_rejects_changed_checkpoint_evidence(configured, monkeypatch, changed):
    store = MemoryStore()
    identity = initialize(store, 100)
    original_write = store.write_json
    def interrupted_write(key, value, expected=None):
        version = original_write(key, value, expected)
        if key == jobs.key(identity, 'checkpoint.json') and value.get('manifest'):
            raise JobInterrupted()
        return version
    monkeypatch.setattr(store, 'write_json', interrupted_write)
    assert jobs.run_job(store, identity, collect=collect, recommend=recommend)['state'] == 'interrupted'
    monkeypatch.setattr(store, 'write_json', original_write)
    checkpoint, version = store.read_json(jobs.key(identity, 'checkpoint.json'))
    if changed == 'chunk':
        entry = checkpoint['manifest'][0]
        chunk, chunk_version = store.read_json(entry['key'])
        chunk['candidates'] = []
        store.write_json(entry['key'], chunk, expected=chunk_version)
    else:
        if changed == 'manifest-error':
            checkpoint['manifest'][0]['errorCode'] = 'PROVIDER_REJECTED'
        else:
            checkpoint['sourceSha256'] = 'b' * 64
        store.write_json(jobs.key(identity, 'checkpoint.json'), checkpoint, expected=version)
    if changed == 'manifest-source':
        with pytest.raises(ValueError, match='fingerprint changed'):
            jobs.resume_job(store, identity)
    else:
        jobs.resume_job(store, identity)
        assert jobs.run_job(store, identity, collect=collect, recommend=recommend)['state'] == 'failed'
    state, _ = store.read_json(jobs.key(identity, 'state.json'))
    assert state['processedSeconds'] == state['completedChunks'] == state['resultVersion'] == 0
    assert state['scanRanges'] == state['analyzedRanges'] == state['failedRanges'] == []


@pytest.mark.parametrize('stop', ['cancel', 'interrupt'])
def test_orphan_result_is_reused_after_cancel_or_interrupt(configured, monkeypatch, stop):
    store = MemoryStore()
    identity = initialize(store, 100)
    original_write = store.write_json
    stopped = []
    def write(key, value, expected=None):
        version = original_write(key, value, expected)
        if key == jobs.key(identity, 'results/1.json') and not stopped:
            stopped.append(True)
            if stop == 'cancel':
                jobs.cancel_job(store, identity)
            else:
                raise JobInterrupted()
        return version
    monkeypatch.setattr(store, 'write_json', write)
    initial = jobs.run_job(store, identity, collect=collect, recommend=recommend)
    assert initial['state'] == ('cancelled' if stop == 'cancel' else 'interrupted')
    assert initial['resultVersion'] == 0
    with pytest.raises(TrackingFailure):
        jobs.read_result(store, identity, 1)
    orphan, _ = store.read_json(jobs.key(identity, 'results/1.json'))
    jobs.resume_job(store, identity)
    recovered = jobs.run_job(store, identity, collect=collect, recommend=recommend)
    assert recovered['state'] == 'completed' and recovered['resultVersion'] == 1
    assert jobs.read_result(store, identity, 1) == orphan['result']


def test_different_orphan_is_preserved_but_never_implicitly_published(configured, monkeypatch):
    store = MemoryStore()
    identity = initialize(store)
    original_write = store.write_json
    stopped = []
    def write(key, value, expected=None):
        version = original_write(key, value, expected)
        if key == jobs.key(identity, 'results/1.json') and not stopped:
            stopped.append(True)
            raise JobInterrupted()
        return version
    def first_fail(store, plan, pack, start, end, heartbeat):
        if start == 0:
            raise TrackingFailure('PROVIDER_RETRYABLE', '시험 일시 오류')
        return recommend(store, plan, pack, start, end, heartbeat)
    monkeypatch.setattr(store, 'write_json', write)
    initial = jobs.run_job(store, identity, collect=collect, recommend=first_fail)
    assert initial['state'] == 'interrupted' and initial['resultVersion'] == 0
    orphan, _ = store.read_json(jobs.key(identity, 'results/1.json'))
    jobs.resume_job(store, identity)
    recovered = jobs.run_job(store, identity, collect=collect, recommend=recommend)
    assert recovered['state'] == 'completed' and recovered['resultVersion'] == 2
    assert len(jobs.read_result(store, identity, 2)['candidates']) == 3
    with pytest.raises(TrackingFailure):
        jobs.read_result(store, identity, 1)
    assert store.read_json(jobs.key(identity, 'results/1.json'))[0] == orphan


def test_deadline_still_publishes_safe_partial_and_commits_terminal_state(configured, monkeypatch):
    store = MemoryStore()
    identity = initialize(store)
    clock = [0.]
    monkeypatch.setattr(jobs.time, 'monotonic', lambda: clock[0])
    def expired(store, source, start, end, config, heartbeat):
        if start == 300:
            clock[0] = 101.
        return collect(store, source, start, end, config, heartbeat)
    result = jobs.run_job(store, identity, collect=expired, recommend=recommend)
    assert result['state'] == 'partial' and result['resumeAllowed']
    assert result['error']['code'] == 'EXECUTION_INTERRUPTED'
    assert result['processedSeconds'] == 300 and result['resultVersion'] == 1
    assert len(jobs.read_result(store, identity)['candidates']) == 1
