"""Publication recovery cannot restart a durably rejected provider request."""
import copy
import signal
import time

import pytest

import recommendation_job as jobs
import recommendation_config as config
import recommendation_control as control
import recommendation_dispatch as queue
import recommendation_refinement as refinement
import recommendation_scan as scan
from full_tracking_job import JobInterrupted, LeaseLost
from test_recommendation_continuous_job import operator_env
from test_recommendation_review_p2 import _job_transport
from test_recommendation_scan import event_payload, matched_response, observation_payload
from tracking_worker import TrackingFailure


def rejected_job(monkeypatch, operator_env, selected, refined, earlier_retryable=False):
    selected_range = ({'startSeconds': 150, 'endSeconds': 650 if earlier_retryable else 200}
                      if selected else None)
    store, identity, calls = _job_transport(monkeypatch, operator_env, selected_range, refined,
                                           TrackingFailure('PROVIDER_REJECTED', 'offline permanent rejection'))
    if not earlier_retryable:
        return store, identity, calls
    transient_sent, targets = False, 0

    def request(store, plan, pack, schema, instruction, extra, fps, guard):
        nonlocal transient_sent, targets
        calls.append({'schema': schema, 'extra': copy.deepcopy(extra)})
        if schema in {scan.ScanResponse, refinement.LocalDiscoveryResponse}:
            if schema is scan.ScanResponse and not transient_sent:
                transient_sent = True
                raise TrackingFailure('PROVIDER_RETRYABLE', 'offline temporary rejection')
            left, right = extra['scanRange'].values()
            rows = [observation_payload(pack, start, end) for start, end in
                    [(160, 162), (178, 180), (460, 462), (478, 480), (610, 612)]
                    if left <= start < end <= right]
            return (schema(events=rows) if schema is scan.ScanResponse
                    else schema(status='observed', events=rows, reason='synthetic observation'))
        if schema is scan.MatchResponse:
            return matched_response(scan, extra)
        if schema is refinement.ActionGateResponse:
            return schema(status='direct', action={
                'eventStartSeconds': extra['anchorRange']['start'],
                'eventEndSeconds': extra['anchorRange']['end'],
                'observation': 'synthetic direct action in the supplied source AV',
                'evidenceIds': [ref['id'] for ref in pack['evidence'] if ref['id'].startswith('video-')]},
                reason='synthetic action gate passed')
        if schema is refinement.ContextResponse:
            interval = extra['actionRange']
        else:
            interval = extra['anchorRange'] if refined else extra['eventRange']
        if 300 <= interval['start'] < 600:
            targets += 1
            if targets == 2:
                raise TrackingFailure('PROVIDER_REJECTED', 'offline permanent rejection')
        if schema is refinement.ContextResponse:
            return schema(status='match', title='synthetic context-confirmed event',
                          reason='synthetic target AV and context',
                          evidenceIds=[item for item in pack['evidenceRoles']['target'] if item.startswith('video-')])
        event = event_payload(pack, interval['start'], interval['end'])
        if refined:
            event['evidenceIds'] = [item for item in pack['evidenceRoles']['target'] if item.startswith('video-')]
            return schema(status='match', event=event, reason='synthetic target AV')
        return schema(matchesPurpose=True, event=event)

    monkeypatch.setattr(scan, 'request', request)
    return store, identity, calls


def interrupt_publication(monkeypatch, store, identity, crash_at, stop):
    original_write, crashed = store.write_json, []

    def write(path, value, expected=None):
        version = original_write(path, value, expected)
        committed = ((crash_at == 'checkpoint' and path == jobs.key(identity, 'checkpoint.json')
                      and any(row['errorCode'] == 'PROVIDER_REJECTED' for row in value['manifest']))
                     or (crash_at == 'progress' and path == jobs.key(identity, 'state.json')
                         and any(row['code'] == 'PROVIDER_REJECTED' for row in value['failedRanges']))
                     or (crash_at == 'result' and path == jobs.key(identity, 'results/1.json')))
        if committed and not crashed:
            crashed.append(True)
            if stop == 'sigterm':
                # Invoke the handler installed by run_job on its real main-thread path.
                signal.getsignal(signal.SIGTERM)(signal.SIGTERM, None)
                pytest.fail('The installed SIGTERM handler must interrupt execution')
            raise {'keyboard': KeyboardInterrupt, 'lease': LeaseLost,
                   'storage': OSError, 'hard-exit': SystemExit}[stop]('interrupted durable write')
        return version

    monkeypatch.setattr(store, 'write_json', write)
    try:
        jobs.run_job(store, identity)
    except (KeyboardInterrupt, SystemExit):
        pass
    assert crashed
    monkeypatch.setattr(store, 'write_json', original_write)


@pytest.mark.parametrize('selected', [False, True])
@pytest.mark.parametrize('refined', [False, True])
@pytest.mark.parametrize('earlier_retryable', [False, True])
@pytest.mark.parametrize('crash_at', ['checkpoint', 'progress', 'result'])
@pytest.mark.parametrize('stop', ['sigterm', 'keyboard', 'lease', 'storage', 'hard-exit'])
@pytest.mark.parametrize('recovery', ['redelivery', 'resume'])
def test_rejected_job_recovers_only_publication(operator_env, monkeypatch, selected, refined,
                                               earlier_retryable, crash_at, stop, recovery):
    store, identity, calls = rejected_job(monkeypatch, operator_env, selected, refined, earlier_retryable)
    interrupt_publication(monkeypatch, store, identity, crash_at, stop)
    before = len(calls)
    plan = jobs.plan_for(store, identity)
    checkpoint, _ = jobs.checkpoint_for(store, plan)
    durable = [candidate for row in checkpoint['manifest']
               for candidate in jobs._read_chunk(store, plan, checkpoint, row)['candidates']]
    assert durable
    if recovery == 'resume':
        # Running redelivery remains an active execution; terminal failures offer an explicit retry.
        if jobs.job_status(store, identity)['state'] != 'running':
            jobs.resume_job(store, identity)
    recovered = jobs.run_job(store, identity)
    assert len(calls) == before, 'Publication recovery must never call any model operation'
    assert recovered['state'] == 'partial' and recovered['error']['code'] == 'PROVIDER_REJECTED'
    if refined:
        assert any(row['schema'] is refinement.ActionGateResponse for row in calls)
        assert any(row['schema'] is refinement.ContextResponse for row in calls)
    assert recovered['resultVersion'] == 1 and recovered['candidateCount'] == len(durable)
    assert not recovered['resumeAllowed']
    assert recovered['completedChunks'] == 0 and recovered['analyzedRanges'] == []
    codes = {row['code'] for row in recovered['failedRanges']}
    assert codes == ({'PROVIDER_RETRYABLE', 'PROVIDER_REJECTED'} if earlier_retryable else {'PROVIDER_REJECTED'})
    result = jobs.read_result(store, identity, 1)
    assert result['candidates'] == sorted(durable, key=lambda row: (row['startSeconds'], row['id']))
    assert set(result) == {'jobId', 'inputHash', 'sourceSha256', 'resultVersion', 'candidates', 'emptyReason'}
    reference = (identity, 1, result['candidates'][0]['id'])
    assert (result['jobId'], result['resultVersion'], jobs.read_result(store, identity)['candidates'][0]['id']) == reference
    assert jobs.run_job(store, identity) == recovered
    assert jobs.read_result(store, identity, 1) == result and len(calls) == before
    with pytest.raises(ValueError, match='not resumable'):
        jobs.resume_job(store, identity)


@pytest.mark.parametrize('selected', [False, True])
@pytest.mark.parametrize('guard_failure', ['cancel', 'chunk', 'source', 'source-bytes', 'source-missing', 'source-timeout',
                                         'config', 'lease', 'range-disabled'])
def test_publication_recovery_keeps_existing_guards(operator_env, monkeypatch, selected, guard_failure):
    store, identity, calls = rejected_job(monkeypatch, operator_env, selected, True)
    interrupt_publication(monkeypatch, store, identity, 'checkpoint', 'sigterm')
    before = len(calls)
    plan = jobs.plan_for(store, identity)
    checkpoint, version = jobs.checkpoint_for(store, plan)
    external_guard = None
    if guard_failure == 'cancel':
        store.write_json(jobs.key(identity, 'command.json'), {'cancelRequested': True})
    elif guard_failure == 'chunk':
        entry = checkpoint['manifest'][-1]
        value, chunk_version = store.read_json(entry['key'])
        value['candidates'][0]['title'] = 'corrupted immutable candidate'
        store.write_json(entry['key'], value, expected=chunk_version)
    elif guard_failure == 'source':
        checkpoint['sourceSha256'] = 'b' * 64
        store.write_json(jobs.key(identity, 'checkpoint.json'), checkpoint, expected=version)
    elif guard_failure == 'source-bytes':
        monkeypatch.setattr(store, 'source_sha256', lambda source, guard: 'b' * 64)
    elif guard_failure == 'source-missing':
        def missing_source(source, guard):
            raise FileNotFoundError('pinned source generation no longer available')
        monkeypatch.setattr(store, 'source_sha256', missing_source)
    elif guard_failure == 'source-timeout':
        def expired_source_check(source, guard):
            raise TrackingFailure('EXECUTION_INTERRUPTED', 'bounded source verification expired')
        monkeypatch.setattr(store, 'source_sha256', expired_source_check)
    elif guard_failure == 'config':
        monkeypatch.setattr(config, 'REFINEMENT_POLICY_VERSION', 'unsupported-frozen-policy')
    elif guard_failure == 'range-disabled':
        monkeypatch.setenv('RECOMMENDATION_ANALYSIS_RANGE_ENABLED', 'false')
    elif guard_failure == 'lease':
        def external_guard():
            raise LeaseLost('external execution lease lost')
    try:
        recovered = jobs.run_job(store, identity, external_guard=external_guard)
    except ValueError:
        assert guard_failure in {'source', 'source-bytes', 'config', 'chunk'}
    else:
        if guard_failure == 'range-disabled' and not selected:
            assert recovered['state'] == 'partial' and recovered['resultVersion'] == 1
            assert jobs.read_result(store, identity)['candidates'] and len(calls) == before
            return  # Disabling selected ranges must not disable an omitted-range recovery.
        assert recovered['resultVersion'] == recovered['candidateCount'] == 0
        if guard_failure != 'source-timeout':
            assert recovered['state'] != 'partial'
    assert len(calls) == before
    with pytest.raises(TrackingFailure) as unavailable:
        jobs.read_result(store, identity)
    assert unavailable.value.code == 'RESULT_NOT_READY'


@pytest.mark.parametrize('limit', ['calls', 'cost'])
def test_publication_recovery_does_not_require_unused_provider_budget(operator_env, monkeypatch, limit):
    store, identity, calls = rejected_job(monkeypatch, operator_env, True, True)
    interrupt_publication(monkeypatch, store, identity, 'checkpoint', 'sigterm')
    plan = jobs.plan_for(store, identity)
    ledger = {'calls': plan['configuration']['maxCalls'] if limit == 'calls' else 0,
              'reservedUsd': plan['configuration']['maxCostUsd'] if limit == 'cost' else 0,
              'inputTokens': 100, 'outputTokens': 30}
    store.write_json(jobs.key(identity, 'budget.json'), ledger)
    before = len(calls)
    assert jobs.job_status(store, identity)['resumeAllowed']
    jobs.resume_job(store, identity)
    recovered = jobs.run_job(store, identity)
    assert recovered['state'] == 'partial' and recovered['resultVersion'] == 1
    assert jobs.job_status(store, identity)['usage'] == ledger and len(calls) == before


@pytest.mark.parametrize('legacy_marker', [False, True])
def test_matching_published_result_restores_terminal_state_without_another_version(operator_env, monkeypatch, legacy_marker):
    store, identity, calls = rejected_job(monkeypatch, operator_env, True, True)
    published = jobs.run_job(store, identity)
    original = jobs.read_result(store, identity, 1)
    checkpoint, _ = jobs.checkpoint_for(store, jobs.plan_for(store, identity))
    state, version = store.read_json(jobs.key(identity, 'state.json'))
    assert state['_publishedCheckpointHash'] == jobs.digest(checkpoint)
    if legacy_marker:
        state.pop('_publishedCheckpointHash')
    else:
        state.update(state='interrupted', error={'code': 'EXECUTION_INTERRUPTED', 'message': 'pointer committed'})
    store.write_json(jobs.key(identity, 'state.json'), state, expected=version)
    before = len(calls)
    recovered = jobs.run_job(store, identity)
    assert {key: value for key, value in recovered.items() if key not in {'updatedAt', 'error'}} == {
        key: value for key, value in published.items() if key not in {'updatedAt', 'error'}}
    assert recovered['error']['code'] == published['error']['code'] == 'PROVIDER_REJECTED'
    assert jobs.read_result(store, identity, 1) == original and len(calls) == before
    assert store.read_json(jobs.key(identity, 'results/2.json'))[0] is None
    assert '_publishedCheckpointHash' not in recovered
    reads = []
    original_read = store.read_json
    def counted_read(path):
        reads.append(path)
        return original_read(path)
    monkeypatch.setattr(store, 'read_json', counted_read)
    assert not jobs.job_status(store, identity)['resumeAllowed']
    assert not any('/chunks/' in path or '/results/' in path for path in reads), 'Normal polling must not load result/chunk bodies'


def test_interrupted_pointer_commit_reuses_existing_result(operator_env, monkeypatch):
    store, identity, calls = rejected_job(monkeypatch, operator_env, True, True)
    original_write, crashed = store.write_json, []
    def write(path, value, expected=None):
        version = original_write(path, value, expected)
        if path == jobs.key(identity, 'state.json') and value['resultVersion'] == 1 and not crashed:
            crashed.append(True)
            raise JobInterrupted('publication pointer committed before terminal state')
        return version
    monkeypatch.setattr(store, 'write_json', write)
    first = jobs.run_job(store, identity)
    assert crashed and first['state'] == 'interrupted' and first['resultVersion'] == 1
    original = jobs.read_result(store, identity, 1)
    before = len(calls)
    recovered = jobs.run_job(store, identity)
    assert recovered['state'] == 'partial' and recovered['resultVersion'] == 1
    assert jobs.read_result(store, identity, 1) == original and len(calls) == before
    assert store.read_json(jobs.key(identity, 'results/2.json'))[0] is None


@pytest.mark.parametrize('marker', ['wrong-hash', 'forged-current-hash'])
def test_private_publication_marker_never_bypasses_unpublished_or_corrupted_data(operator_env, monkeypatch, marker):
    store, identity, calls = rejected_job(monkeypatch, operator_env, True, True)
    interrupt_publication(monkeypatch, store, identity, 'result', 'storage')
    checkpoint, _ = jobs.checkpoint_for(store, jobs.plan_for(store, identity))
    state, version = store.read_json(jobs.key(identity, 'state.json'))
    state.update(state='partial', _publishedCheckpointHash=(jobs.digest(checkpoint) if marker == 'forged-current-hash' else marker))
    store.write_json(jobs.key(identity, 'state.json'), state, expected=version)
    before = len(calls)
    recovered = jobs.run_job(store, identity)
    assert recovered['state'] == 'partial' and recovered['resultVersion'] == 1 and len(calls) == before
    original = jobs.read_result(store, identity, 1)
    state, version = store.read_json(jobs.key(identity, 'state.json'))
    state.update(state='interrupted', _publishedCheckpointHash=jobs.digest(checkpoint))
    store.write_json(jobs.key(identity, 'state.json'), state, expected=version)
    entry = checkpoint['manifest'][-1]
    corrupted, version = store.read_json(entry['key'])
    corrupted['candidates'][0]['title'] = 'invalid immutable content'
    store.write_json(entry['key'], corrupted, expected=version)
    failed = jobs.run_job(store, identity)
    assert failed['state'] == 'failed' and failed['resultVersion'] == 1
    assert jobs.read_result(store, identity, 1) == original and len(calls) == before
    assert store.read_json(jobs.key(identity, 'results/2.json'))[0] is None


@pytest.mark.parametrize('selected', [False, True])
@pytest.mark.parametrize('refined', [False, True])
def test_recovery_preserves_an_older_published_version(operator_env, monkeypatch, selected, refined):
    store, identity, calls = rejected_job(monkeypatch, operator_env, selected, refined)
    plan = jobs.plan_for(store, identity)
    checkpoint, _ = jobs.checkpoint_for(store, plan)
    checkpoint['sourceSha256'] = store.source_sha256(plan['source'], lambda: None)
    store.write_json(jobs.key(identity, 'checkpoint.json'), checkpoint)
    jobs.update_state(store, identity, {'state': 'running', 'sourceSha256': checkpoint['sourceSha256'], '_runId': 'prior-run'})
    jobs.publish(store, plan, checkpoint, 'prior-run', lambda: None)
    original = jobs.read_result(store, identity, 1)
    jobs.update_state(store, identity, {'state': 'partial', 'error': {'code': 'PROVIDER_RETRYABLE', 'message': 'previous partial'}})
    jobs.resume_job(store, identity)
    interrupt_publication(monkeypatch, store, identity, 'checkpoint', 'sigterm')
    before = len(calls)
    recovered = jobs.run_job(store, identity)
    assert recovered['state'] == 'partial' and recovered['resultVersion'] == 2 and recovered['candidateCount'] == 1
    assert jobs.read_result(store, identity, 1) == original and len(calls) == before
    assert jobs.read_result(store, identity, 2)['candidates'][0]['id'].startswith('candidate-')
    assert not recovered['resumeAllowed']


def test_transient_storage_failure_before_result_write_is_recoverable(operator_env, monkeypatch):
    store, identity, calls = rejected_job(monkeypatch, operator_env, True, True)
    original_write, failed = store.write_json, []
    def write(path, value, expected=None):
        if path == jobs.key(identity, 'results/1.json') and not failed:
            failed.append(True)
            raise OSError('temporary storage failure before immutable result was written')
        return original_write(path, value, expected)
    monkeypatch.setattr(store, 'write_json', write)
    first = jobs.run_job(store, identity)
    assert failed and first['resultVersion'] == 0 and first['resumeAllowed']
    assert store.read_json(jobs.key(identity, 'results/1.json'))[0] is None
    before = len(calls)
    jobs.resume_job(store, identity)
    recovered = jobs.run_job(store, identity)
    assert recovered['state'] == 'partial' and recovered['resultVersion'] == 1
    assert recovered['candidateCount'] == 1 and len(calls) == before


@pytest.mark.parametrize('selected', [False, True])
@pytest.mark.parametrize('refined', [False, True])
@pytest.mark.parametrize('route', ['cpu-lease', 'queue-full'])
def test_resource_pause_during_publication_recovery_remains_resumable(operator_env, monkeypatch, selected, refined, route):
    store, identity, calls = rejected_job(monkeypatch, operator_env, selected, refined)
    interrupt_publication(monkeypatch, store, identity, 'checkpoint', 'sigterm')
    before = len(calls)
    budget = jobs.job_status(store, identity)['usage']
    if route == 'cpu-lease':
        store.write_json('locks/tracking.json', {'jobId': 'active-tracking', 'runId': 'other-run',
                                              'expiresAt': time.time() + 3600})
        tick = 10000
        def clock():
            nonlocal tick
            tick += 31
            return tick
        with monkeypatch.context() as timer:
            timer.setattr(jobs.time, 'monotonic', clock)
            timer.setattr(jobs.time, 'sleep', lambda _: None)
            paused = jobs.run_job(store, identity)
        assert store.read_json('locks/tracking.json')[0]['runId'] == 'other-run'
        store.write_json('locks/tracking.json', {'jobId': None, 'runId': None, 'expiresAt': 0})
    else:
        jobs.resume_job(store, identity)
        def full(*_):
            raise queue.QueueFull()
        with monkeypatch.context() as dispatcher:
            dispatcher.setattr(queue, 'enqueue', full)
            with pytest.raises(Exception) as busy:
                control.execute_job(store, identity)
            assert busy.value.status_code == 409
        paused = jobs.job_status(store, identity)
    checkpoint, _ = jobs.checkpoint_for(store, jobs.plan_for(store, identity))
    durable = [candidate for entry in checkpoint['manifest']
               for candidate in jobs._read_chunk(store, jobs.plan_for(store, identity), checkpoint, entry)['candidates']]
    assert paused['state'] == 'paused' and paused['error']['code'] == 'RESOURCE_BUSY'
    assert paused['resultVersion'] == 0 and durable and len(calls) == before
    assert paused['resumeAllowed'], 'Temporary resource exhaustion must retain publication-only recovery'
    jobs.resume_job(store, identity)
    recovered = jobs.run_job(store, identity)
    assert recovered['state'] == 'partial' and recovered['resultVersion'] == 1
    assert jobs.read_result(store, identity)['candidates'] == durable and len(calls) == before
    assert recovered['usage'] == budget and not recovered['resumeAllowed']


@pytest.mark.parametrize('state,error_code', [('paused', 'CONFIG_CHANGED'), ('paused', 'BUDGET_EXHAUSTED'),
                                             ('paused', None), ('cancelled', 'RESOURCE_BUSY'),
                                             ('queued', 'RESOURCE_BUSY'), ('running', 'RESOURCE_BUSY'),
                                             ('cancelling', 'RESOURCE_BUSY')])
def test_only_inactive_resource_pause_can_offer_publication_recovery(operator_env, monkeypatch, state, error_code):
    store, identity, calls = rejected_job(monkeypatch, operator_env, True, True)
    interrupt_publication(monkeypatch, store, identity, 'checkpoint', 'sigterm')
    before = len(calls)
    jobs.update_state(store, identity, {'state': state, 'error': (
        {'code': error_code, 'message': 'excluded recovery state'} if error_code else None)})
    current = jobs.job_status(store, identity)
    assert not current['resumeAllowed'] and current['resultVersion'] == 0
    with pytest.raises(ValueError, match='not resumable'):
        jobs.resume_job(store, identity)
    if state == 'cancelling':
        stopped = jobs.run_job(store, identity)
        assert stopped['state'] == 'cancelled' and stopped['error'] is None
        assert stopped['resultVersion'] == 0 and not stopped['resumeAllowed']
        assert len(calls) == before
    elif state in {'paused', 'cancelled'}:
        assert jobs.run_job(store, identity) == current
    assert len(calls) == before
