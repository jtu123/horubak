"""Durable bounded recommendation windows with immutable result versions."""
from datetime import datetime, timezone
import math
import signal
import threading
import time
import uuid

from full_tracking_job import JobCancelled, JobInterrupted, Lease, LeaseLost, digest, validate_source
from full_tracking_store import Conflict
from recommendation_budget import usage
from recommendation_config import analysis_range_enabled, compatible_configuration, configuration
from recommendation_contract import RecommendationInput
from recommendation_media import collect_media, dependency_evidence, speech_clock_offset
from recommendation_model import generate, is_rate_limited
from recommendation_evaluation import evaluated_result, run_evaluation, retryable_work
from recommendation_evaluation_media import preserve_media
from recommendation_scan import BUDGET_STOP_CODES, generate_chunk
from recommendation_range import CHUNK_SECONDS, analysis_bounds, analysis_windows, range_configuration, validate_range_evidence
from tracking_worker import TrackingFailure

ACTIVE = {'queued', 'running', 'cancelling'}
RETRYABLE = {'PROVIDER_RETRYABLE', 'RESOURCE_BUSY', 'EXECUTION_INTERRUPTED', 'MODEL_RESPONSE_INVALID', 'EVALUATION_INCOMPLETE'}
PUBLIC = ('id', 'state', 'source', 'input', 'inputHash', 'transcript', 'tracking', 'processedSeconds', 'duration',
          'chunkSeconds', 'completedChunks', 'totalChunks', 'sourceSha256', 'error', 'createdAt', 'updatedAt',
          'candidateCount', 'resultVersion', 'phase', 'scanRanges', 'analyzedRanges', 'failedRanges')


def now():
    return datetime.now(timezone.utc).isoformat()


def key(job_id, name):
    if str(uuid.UUID(job_id)) != job_id:
        raise ValueError('Invalid recommendation identity')
    return f'recommendation-jobs/{job_id}/{name}'


def create_job(store, job_id, source, input_value, transcript=None, tracking=None):
    validate_source(source)
    if source['duration'] < 30:
        raise ValueError('Recommendations require at least 30 seconds')
    normalized = RecommendationInput.model_validate(input_value).model_dump(exclude_none=True)
    analysis_bounds(source, normalized)
    if 'analysisRange' in normalized and not analysis_range_enabled():
        raise TrackingFailure('RECOMMENDATION_RANGE_UNSUPPORTED', '지정 구간 추천이 아직 활성화되지 않았습니다.')
    if 'speech' not in normalized['signals']:
        transcript = None
    plan = {'id': job_id, 'source': source, 'input': normalized, 'transcript': transcript, 'tracking': tracking,
            'configuration': range_configuration(configuration(), normalized), 'createdAt': now()}
    plan['inputHash'] = digest({name: plan[name] for name in ('source', 'input', 'transcript', 'tracking', 'configuration')})
    try:
        store.write_json(key(job_id, 'plan.json'), plan, expected='0')
    except Conflict:
        original, _ = store.read_json(key(job_id, 'plan.json'))
        if not original or original.get('inputHash') != plan['inputHash']:
            raise ValueError('Recommendation identity changed')
        plan = original
    initial = {'id': job_id, **{name: plan[name] for name in ('source', 'input', 'inputHash', 'transcript', 'tracking')},
               'state': 'queued', 'processedSeconds': 0, 'duration': source['duration'], 'chunkSeconds': CHUNK_SECONDS,
               'completedChunks': 0, 'totalChunks': len(analysis_windows(source, normalized)), 'sourceSha256': None,
               'error': None, 'createdAt': plan['createdAt'], 'updatedAt': plan['createdAt'], 'candidateCount': 0,
               'resultVersion': 0, 'phase': 'queued', 'scanRanges': [], 'analyzedRanges': [], 'failedRanges': [], '_publishedVersions': []}
    try:
        store.write_json(key(job_id, 'state.json'), initial, expected='0')
    except Conflict:
        pass
    return job_status(store, job_id)


def plan_for(store, job_id):
    plan, _ = store.read_json(key(job_id, 'plan.json'))
    if not plan or plan.get('id') != job_id:
        raise ValueError('Recommendation not found')
    validate_source(plan['source'])
    expected = digest({name: plan[name] for name in ('source', 'input', 'transcript', 'tracking', 'configuration')})
    if expected != plan['inputHash']:
        raise ValueError('Recommendation snapshot changed')
    return plan


def checkpoint_for(store, plan):
    checkpoint, version = store.read_json(key(plan['id'], 'checkpoint.json'))
    if not checkpoint:
        return {'inputHash': plan['inputHash'], 'sourceSha256': None, 'manifest': []}, version
    entries = checkpoint.get('manifest')
    windows = {index: (start, end) for index, start, end in analysis_windows(plan['source'], plan['input'])}
    if (checkpoint.get('inputHash') != plan['inputHash'] or not isinstance(entries, list)
            or len(entries) > len(windows)):
        raise ValueError('Recommendation checkpoint changed')
    previous = -1
    for entry in entries:
        index = entry.get('index')
        if (not isinstance(index, int) or isinstance(index, bool) or not previous < index or index not in windows
                or (entry['start'], entry['end']) != windows[index]
                or entry['key'] != key(plan['id'], f'chunks/{index}-{entry["sha256"]}.json')):
            raise ValueError('Invalid recommendation manifest')
        previous = index
    return checkpoint, version


def _publication_recovery_pending(plan, state, checkpoint):
    return (bool(plan['configuration'].get('coverage'))
            and (state['state'] in {'interrupted', 'failed', 'partial'}
                 or state['state'] == 'paused' and (state['error'] or {}).get('code') == 'RESOURCE_BUSY')
            and any(entry.get('errorCode') == 'PROVIDER_REJECTED' for entry in checkpoint['manifest'])
            and (state['state'] != 'partial' or not state['resultVersion']
                 or state.get('_publishedCheckpointHash') != digest(checkpoint)))


def _configuration_supported(plan):
    try:
        if 'analysisRange' in plan['input'] and not analysis_range_enabled():
            return False
        return compatible_configuration(plan['configuration'], range_configuration(configuration(), plan['input']))
    except TrackingFailure:
        return False


def update_state(store, job_id, changes, run_id=None, allowed=None):
    for _ in range(30):
        state, version = store.read_json(key(job_id, 'state.json'))
        if not state:
            raise ValueError('Recommendation state missing')
        if run_id and state.get('_runId') != run_id:
            raise LeaseLost('Recommendation runner replaced')
        if allowed and state['state'] not in allowed:
            return state
        if state['state'] == 'cancelling' and changes.get('state') in {'completed', 'partial', 'paused', 'failed', 'interrupted'}:
            changes = {**changes, 'state': 'cancelled', 'error': None}
        state.update(changes, updatedAt=now())
        try:
            store.write_json(key(job_id, 'state.json'), state, expected=version)
            return state
        except Conflict:
            continue
    raise LeaseLost('Recommendation state changed concurrently')


def job_status(store, job_id):
    plan = plan_for(store, job_id)
    state, _ = store.read_json(key(job_id, 'state.json'))
    checkpoint, _ = checkpoint_for(store, plan)
    result = {name: state[name] for name in PUBLIC}
    result['usage'] = usage(store, job_id)
    result['resumeAllowed'] = (state['state'] in {'paused', 'interrupted', 'cancelled'}
                               or state['state'] in {'partial', 'failed'} and (
                                   (state['error'] or {}).get('code') in RETRYABLE - {'EVALUATION_INCOMPLETE'}
                                   or any(item['code'] in RETRYABLE - {'EVALUATION_INCOMPLETE'} for item in state['failedRanges'])))
    if (state['state'] in {'completed', 'partial', 'failed'} and state['resultVersion']
            and plan['configuration'].get('evaluation')):
        published = read_result(store, job_id, state['resultVersion'])
        if published.get('evaluation', {}).get('state') in {'partial', 'unevaluated'}:
            if retryable_work(store, plan, checkpoint['sourceSha256'], candidate_pool(store, plan, checkpoint)):
                result['resumeAllowed'] = True
    publication_recovery = _publication_recovery_pending(plan, state, checkpoint)
    # A permanent generation rejection also forbids new evaluation requests.
    # Reading a stored evaluation for publication does not contact the provider.
    if plan['configuration'].get('coverage') and (
            (state['error'] or {}).get('code') == 'PROVIDER_REJECTED'
            or any(entry.get('errorCode') == 'PROVIDER_REJECTED' for entry in checkpoint['manifest'])):
        result['resumeAllowed'] = publication_recovery
    if not publication_recovery and (result['usage']['calls'] >= plan['configuration']['maxCalls']
                                     or result['usage']['reservedUsd'] >= plan['configuration']['maxCostUsd']):
        result['resumeAllowed'] = False
    if not _configuration_supported(plan):
        result['resumeAllowed'] = False
    if checkpoint['sourceSha256'] is not None and result['sourceSha256'] not in (None, checkpoint['sourceSha256']):
        raise ValueError('Recommendation original fingerprint changed')
    if result['state'] == 'completed':
        windows = analysis_windows(plan['source'], plan['input'])
        expected_ranges = [{'start': start, 'end': end} for _, start, end in windows]
        actual = checkpoint_progress(checkpoint['manifest'])
        if (result['totalChunks'] != len(windows) or result['completedChunks'] != len(windows)
                or actual['completedChunks'] != len(windows) or result['failedRanges'] or actual['failedRanges']
                or result['scanRanges'] != expected_ranges or result['analyzedRanges'] != expected_ranges
                or actual['scanRanges'] != expected_ranges or actual['analyzedRanges'] != expected_ranges
                or result['processedSeconds'] != actual['processedSeconds']):
            raise ValueError('Incomplete recommendation marked completed')
    return result


def cancel_job(store, job_id):
    current = job_status(store, job_id)
    if current['state'] in ACTIVE:
        store.write_json(key(job_id, 'command.json'), {'cancelRequested': True})
        update_state(store, job_id, {'state': 'cancelled' if current['state'] == 'queued' else 'cancelling'}, allowed=ACTIVE)
    return job_status(store, job_id)


def resume_job(store, job_id):
    current = job_status(store, job_id)
    plan = plan_for(store, job_id)
    if not current['resumeAllowed'] or not _configuration_supported(plan):
        raise ValueError('Recommendation input, budget, or configuration is not resumable')
    store.write_json(key(job_id, 'command.json'), {'cancelRequested': False})
    update_state(store, job_id, {'state': 'queued', 'phase': 'queued', 'error': None,
                 '_runId': str(uuid.uuid4()), '_heartbeat': time.time()})
    return job_status(store, job_id)


def read_result(store, job_id, version=None):
    plan = plan_for(store, job_id)
    state, _ = store.read_json(key(job_id, 'state.json'))
    version = state['resultVersion'] if version is None else version
    if (not isinstance(version, int) or isinstance(version, bool) or not 1 <= version <= state['resultVersion']
            or version not in state.get('_publishedVersions', [])):
        raise TrackingFailure('RESULT_NOT_READY', '아직 게시된 추천 결과가 없습니다.')
    record, _ = store.read_json(key(job_id, f'results/{version}.json'))
    if not record or record.get('sha256') != digest(record.get('result')):
        raise ValueError('Recommendation result changed')
    result = record['result']
    if result['jobId'] != job_id or result['inputHash'] != plan['inputHash'] or result['sourceSha256'] != state['sourceSha256']:
        raise ValueError('Recommendation result identity changed')
    return result


def _read_chunk(store, plan, checkpoint, entry):
    value, _ = store.read_json(entry['key'])
    if (not value or digest(value) != entry['sha256'] or value['inputHash'] != plan['inputHash']
            or value['sourceSha256'] != checkpoint['sourceSha256'] or value['index'] != entry['index']
            or value.get('start') != entry['start'] or value.get('end') != entry['end']
            or value.get('errorCode') != entry.get('errorCode')):
        raise ValueError('Recommendation window integrity failed')
    return value


def checkpoint_progress(manifest):
    good = [entry for entry in manifest if entry['errorCode'] is None]
    scanned = []
    for entry in manifest:
        if scanned and scanned[-1][1] == entry['start']:
            scanned[-1] = (scanned[-1][0], entry['end'])
        else:
            scanned.append((entry['start'], entry['end']))
    return {
        'processedSeconds': math.fsum(end - start for start, end in scanned),
        'completedChunks': len(good),
        'scanRanges': [{'start': entry['start'], 'end': entry['end']} for entry in manifest],
        'analyzedRanges': [{'start': entry['start'], 'end': entry['end']} for entry in good],
        'failedRanges': [{'start': entry['start'], 'end': entry['end'], 'code': entry['errorCode']}
                         for entry in manifest if entry['errorCode']],
    }


def candidate_pool(store, plan, checkpoint):
    candidates = {}
    for entry in checkpoint['manifest']:
        value = _read_chunk(store, plan, checkpoint, entry)
        for candidate in value['candidates']:
            if 'analysisRange' in plan['input']:
                left, right = analysis_bounds(plan['source'], plan['input'])
                validate_range_evidence(candidate['evidence'], left, right)
                if (not left <= candidate['startSeconds'] < candidate['endSeconds'] <= right
                        or not 30 - 1e-9 <= candidate['endSeconds'] - candidate['startSeconds'] <= 60 + 1e-9):
                    raise ValueError('Candidate exceeds the analysis range')
            candidate = dict(candidate)
            if plan['configuration'].get('evaluation'):
                evidence_ids = {ref['id'] for ref in candidate['evidence']}
                candidate['_evaluationMedia'] = [part for part in value.get('evaluationMedia', []) if part['id'] in evidence_ids]
            candidates.setdefault(candidate['id'], candidate)
    return sorted(candidates.values(), key=lambda item: (item['startSeconds'], item['id']))


def publish(store, plan, checkpoint, run_id, guard):
    ordered = candidate_pool(store, plan, checkpoint)
    evaluation = None
    if plan['configuration'].get('evaluation'):
        ordered, evaluation = evaluated_result(store, plan, checkpoint['sourceSha256'], ordered)
        ordered = [{name: value for name, value in item.items() if name != '_evaluationMedia'} for item in ordered]
    target = plan['input']['targetCount']
    if len(ordered) > target:
        # Temporal coverage is deterministic, not a quality/virality ranking.
        ordered = [ordered[round(index * (len(ordered) - 1) / max(1, target - 1))] for index in range(target)]
    state, _ = store.read_json(key(plan['id'], 'state.json'))
    checkpoint_hash = digest(checkpoint)
    content = {'jobId': plan['id'], 'inputHash': plan['inputHash'], 'sourceSha256': checkpoint['sourceSha256'],
               'candidates': ordered,
               'emptyReason': None if ordered else '관측한 근거에서 목적·길이 조건을 충족하는 후보를 찾지 못했습니다.'}
    if evaluation is not None:
        content.update(schemaVersion=2, evaluation=evaluation)
    if state['resultVersion']:
        previous = read_result(store, plan['id'], state['resultVersion'])
        if {name: value for name, value in previous.items() if name != 'resultVersion'} == content:
            guard()
            if (plan['configuration'].get('coverage')
                    and any(entry.get('errorCode') == 'PROVIDER_REJECTED' for entry in checkpoint['manifest'])):
                update_state(store, plan['id'], {'_publishedCheckpointHash': checkpoint_hash},
                             run_id=run_id, allowed={'running'})
            return
    version = state['resultVersion'] + 1
    for _ in range(50):
        if version > 10000:
            raise TrackingFailure('RESULT_LIMIT', '추천 결과 버전 한도를 초과했습니다.')
        result = {**content, 'resultVersion': version}
        guard()
        target = key(plan['id'], f'results/{version}.json')
        record = {'sha256': digest(result), 'result': result}
        try:
            store.write_json(target, record, expected='0')
            break
        except Conflict:
            existing, _ = store.read_json(target)
            previous = (existing or {}).get('result')
            if (not isinstance(previous, dict) or existing.get('sha256') != digest(previous)
                    or previous.get('jobId') != plan['id'] or previous.get('inputHash') != plan['inputHash']
                    or previous.get('sourceSha256') != checkpoint['sourceSha256'] or previous.get('resultVersion') != version):
                raise ValueError('Orphan recommendation result failed integrity checks')
            if existing == record:
                break  # Crash between immutable write and pointer commit.
            version += 1  # Preserve a different orphan; never publish it implicitly.
    else:
        raise TrackingFailure('RESULT_LIMIT', '추천 결과 게시 복구 한도를 초과했습니다.')
    guard()
    update_state(store, plan['id'], {'resultVersion': version, 'candidateCount': len(ordered),
                 '_publishedCheckpointHash': checkpoint_hash,
                 '_publishedVersions': sorted(set(state.get('_publishedVersions', []) + [version]))}, run_id=run_id, allowed={'running'})


def run_job(store, job_id, external_guard=None, collect=None, recommend=None, evaluate=None):
    plan = plan_for(store, job_id)
    state, _ = store.read_json(key(job_id, 'state.json'))
    checkpoint, version = checkpoint_for(store, plan)
    publication_recovery = _publication_recovery_pending(plan, state, checkpoint)
    current = job_status(store, job_id)
    if current['state'] == 'cancelling':
        update_state(store, job_id, {'state': 'cancelled', 'error': None}, allowed={'cancelling'})
        return job_status(store, job_id)
    if current['state'] not in {'queued', 'running'} and not publication_recovery:
        return current
    if 'analysisRange' in plan['input'] and not analysis_range_enabled():
        update_state(store, job_id, {'state': 'failed', 'error': {'code': 'RECOMMENDATION_RANGE_UNSUPPORTED',
                     'message': '이 실행기는 지정 구간 추천이 활성화되지 않았습니다.'}},
                     allowed=ACTIVE | {'interrupted', 'partial', 'failed', 'paused'})
        return job_status(store, job_id)
    if not _configuration_supported(plan):
        update_state(store, job_id, {'state': 'failed', 'error': {'code': 'CONFIG_CHANGED',
                     'message': '추천 설정이 변경되어 기존 작업을 실행할 수 없습니다.'}},
                     allowed=ACTIVE | {'interrupted', 'partial', 'failed', 'paused'})
        return job_status(store, job_id)
    collect = collect or collect_media
    recommend = recommend or generate
    run_id = str(uuid.uuid4())
    lease = Lease(store, 'recommendation:' + job_id)
    owns = False
    checkpoint_verified = False
    deadline = time.monotonic() + plan['configuration']['deadlineSeconds']
    last_beat = 0
    old_handler = None
    generation_exhausted = False
    generation_stop = None
    def interrupt(*_):
        raise JobInterrupted()
    if threading.current_thread() is threading.main_thread():
        old_handler = signal.signal(signal.SIGTERM, interrupt)
    def guard(check_deadline=True):
        nonlocal last_beat
        if external_guard:
            external_guard()
        command, _ = store.read_json(key(job_id, 'command.json'))
        if command and command.get('cancelRequested'):
            raise JobCancelled()
        state, _ = store.read_json(key(job_id, 'state.json'))
        if state.get('_runId') != run_id:
            raise LeaseLost('Recommendation runner replaced')
        if state['state'] != 'running':
            raise JobCancelled()
        if check_deadline and time.monotonic() >= deadline:
            raise TrackingFailure('EXECUTION_INTERRUPTED', '추천 실행 기한에 도달했습니다. 저장된 지점부터 재개해 주세요.')
        if owns:
            lease.heartbeat()
        if time.monotonic() - last_beat >= 10:
            update_state(store, job_id, {'_heartbeat': time.time()}, run_id=run_id)
            last_beat = time.monotonic()
    def acquire():
        nonlocal owns
        until = time.monotonic() + 60
        while not lease.acquire():
            guard()
            if time.monotonic() >= until:
                raise TrackingFailure('RESOURCE_BUSY', '다른 연산을 기다리는 상한에 도달했습니다. 이후 재개해 주세요.')
            time.sleep(.2)
        owns = True
    def release():
        nonlocal owns
        if owns:
            lease.release()
            owns = False
    try:
        update_state(store, job_id, {'state': 'running', 'phase': 'evidence', 'error': None, '_runId': run_id})
        guard()
        acquire()
        if (plan['configuration'].get('coverage')
                and any(entry.get('errorCode') == 'PROVIDER_REJECTED' for entry in checkpoint['manifest'])
                and store.source_sha256(plan['source'], guard) != checkpoint['sourceSha256']):
            raise ValueError('Recommendation original fingerprint changed')
        if checkpoint['sourceSha256'] is None:
            checkpoint['sourceSha256'] = store.source_sha256(plan['source'], guard)
            for reference in (plan['transcript'], plan['tracking']):
                if reference and reference['sourceSha256'] != checkpoint['sourceSha256']:
                    raise TrackingFailure('DEPENDENCY_CHANGED', '전사·추적 결과가 현재 원본과 다릅니다.')
            version = store.write_json(key(job_id, 'checkpoint.json'), checkpoint, expected=version or '0')
        verified_chunks = {}
        for entry in checkpoint['manifest']:
            guard()
            verified_chunks[entry['index']] = _read_chunk(store, plan, checkpoint, entry)
        guard()
        checkpoint_verified = True
        # A durable checkpoint may have committed immediately before its public
        # progress state. Rebuild that state before skipping completed windows.
        update_state(store, job_id, {'sourceSha256': checkpoint['sourceSha256'],
                     **checkpoint_progress(checkpoint['manifest'])}, run_id=run_id)
        if plan['configuration'].get('coverage') and any(
                chunk['errorCode'] == 'PROVIDER_REJECTED' for chunk in verified_chunks.values()):
            raise TrackingFailure('PROVIDER_REJECTED', '공급자의 영구 거부로 중단된 후보와 처리 지점을 복원했습니다.')
        lease.release(); owns = False
        for index, start, end in analysis_windows(plan['source'], plan['input']):
            existing = next((entry for entry in checkpoint['manifest'] if entry['index'] == index), None)
            if existing and verified_chunks[index]['errorCode'] not in RETRYABLE:
                continue
            guard()
            error_code, stop_error = None, None
            if plan['configuration'].get('coverage'):
                update_state(store, job_id, {'phase': 'generating'}, run_id=run_id)
                try:
                    chunk_result = generate_chunk(store, plan, checkpoint['sourceSha256'], index, start, end, guard, acquire, release)
                except TrackingFailure as error:
                    if error.code in BUDGET_STOP_CODES and plan['configuration'].get('evaluation'):
                        generation_exhausted = True
                        generation_stop = error.code
                        break
                    raise
                candidates = chunk_result['candidates']
                generation_stop = chunk_result.get('stopReason') or (chunk_result['errorCode']
                                  if chunk_result['errorCode'] in BUDGET_STOP_CODES | {'INPUT_TOKEN_LIMIT'} else None)
                error_code = generation_stop or chunk_result['errorCode']
                observations = chunk_result['observations']
                if chunk_result.get('rateLimited'):
                    stop_error = TrackingFailure('PROVIDER_RETRYABLE', '공급자 요청 한도에 도달했습니다. 확인한 후보와 처리 지점을 보존했습니다.')
                elif error_code == 'PROVIDER_REJECTED':
                    stop_error = TrackingFailure(error_code, '공급자가 후속 검증 요청을 거부했습니다. 확인한 후보와 중단 지점을 보존했습니다.')
                elif generation_stop is not None:
                    if plan['configuration'].get('evaluation'):
                        # Generation has a separate allowance; an already reserved
                        # evaluation stage may still rate the verified candidates.
                        generation_exhausted = True
                    else:
                        stop_error = TrackingFailure(error_code, '추천 입력·호출·예산 상한에 도달했습니다. 확인한 후보와 처리 지점을 보존했습니다.')
            else:
                acquire()
                selected = plan['input'].get('analysisRange')
                config = {**plan['configuration'], 'selectedSignals': plan['input']['signals']}
                if selected is not None:
                    config['analysisRange'] = selected
                    config['_needsSpeechClock'] = plan['transcript'] is not None and 'speech' in plan['input']['signals']
                pack = collect(store, plan['source'], start, end, config, guard)
                extra = {'analysis_range': selected} if selected is not None else {}
                if 'speech' in plan['input']['signals']:
                    speech_clock = {'speech_offset': speech_clock_offset(pack.get('_audioTimeline'))} if selected is not None else {}
                    pack['evidence'].extend(dependency_evidence(store, plan['source'], plan['transcript'], 'speech', start, end, **extra, **speech_clock))
                pack['evidence'].extend(dependency_evidence(store, plan['source'], plan['tracking'], 'track', start, end, **extra))
                if selected is not None:
                    left, right = analysis_bounds(plan['source'], plan['input'])
                    validate_range_evidence([*pack['evidence'], *pack['observations']], left, right)
                guard(); release()
                update_state(store, job_id, {'phase': 'generating'}, run_id=run_id)
                try:
                    try:
                        candidates = recommend(store, plan, pack, start, end, guard)
                    except TrackingFailure as first:
                        # 모델이 가끔 시간·근거 규칙을 어긴 후보만 돌려준다. 같은 근거로 한 번만 다시 묻는다.
                        if first.code != 'MODEL_RESPONSE_INVALID':
                            raise
                        guard()
                        candidates = recommend(store, plan, pack, start, end, guard)
                except TrackingFailure as error:
                    if is_rate_limited(error):
                        stop_error = error
                    if error.code == 'GENERATION_BUDGET_EXHAUSTED':
                        generation_exhausted = True
                        generation_stop = error.code
                        break
                    if error.code in {'BUDGET_EXHAUSTED', 'DAILY_BUDGET_EXHAUSTED', 'INPUT_TOKEN_LIMIT'}:
                        if selected is None:
                            raise
                        stop_error = error
                    error_code = error.code
                    candidates = []
                observations = pack['observations']
            guard()
            result = {'index': index, 'inputHash': plan['inputHash'], 'sourceSha256': checkpoint['sourceSha256'],
                      'start': start, 'end': end, 'observations': observations, 'candidates': candidates, 'errorCode': error_code}
            if plan['configuration'].get('evaluation'):
                result['evaluationMedia'] = chunk_result['evaluationMedia'] if plan['configuration'].get('coverage') else preserve_media(store, plan, checkpoint['sourceSha256'], pack, candidates, guard)
            checksum = digest(result)
            result_key = key(job_id, f'chunks/{index}-{checksum}.json')
            try:
                store.write_json(result_key, result, expected='0')
            except Conflict:
                original, _ = store.read_json(result_key)
                if digest(original) != checksum:
                    raise ValueError('Immutable recommendation changed')
            entry = {'index': index, 'start': start, 'end': end, 'key': result_key, 'sha256': checksum, 'errorCode': error_code}
            next_checkpoint = {**checkpoint, 'manifest': sorted([row for row in checkpoint['manifest'] if row['index'] != index] + [entry], key=lambda row: row['index'])}
            guard()
            version = store.write_json(key(job_id, 'checkpoint.json'), next_checkpoint, expected=version)
            checkpoint = next_checkpoint
            update_state(store, job_id, {'phase': 'evidence', **checkpoint_progress(checkpoint['manifest'])}, run_id=run_id)
            if stop_error is not None:
                raise stop_error
            if generation_exhausted:
                break
        guard()
        evaluation_incomplete = False
        if plan['configuration'].get('evaluation'):
            pool = candidate_pool(store, plan, checkpoint)
            run_evaluation(store, plan, checkpoint['sourceSha256'], pool, guard, request=evaluate)
            _, assessment = evaluated_result(store, plan, checkpoint['sourceSha256'], pool)
            evaluation_incomplete = assessment['state'] != 'completed'
        publish(store, plan, checkpoint, run_id, guard)
        current = job_status(store, job_id)
        update_state(store, job_id, {'state': 'partial' if current['failedRanges'] or generation_exhausted or evaluation_incomplete else 'completed',
                     'phase': 'completed', 'error': {'code': generation_stop, 'message': '후보 생성 예산에 도달했습니다. 확인한 구간의 후보를 보존했습니다.'}
                     if generation_exhausted else {'code': 'EVALUATION_INCOMPLETE', 'message': '일부 후보의 평가·중복 판정이 남아 있습니다. 저장된 결과에서 재개할 수 있습니다.'}
                     if evaluation_incomplete else None}, run_id=run_id)
    except JobCancelled:
        update_state(store, job_id, {'state': 'cancelled', 'error': None}, run_id=run_id, allowed=ACTIVE)
    except (JobInterrupted, KeyboardInterrupt):
        update_state(store, job_id, {'state': 'interrupted', 'error': {'code': 'EXECUTION_INTERRUPTED', 'message': '실행이 중단됐습니다. 저장된 지점부터 재개해 주세요.'}}, run_id=run_id, allowed=ACTIVE)
    except LeaseLost:
        pass
    except TrackingFailure as error:
        if checkpoint_verified and checkpoint['manifest']:
            try:
                publish(store, plan, checkpoint, run_id, lambda: guard(check_deadline=False))
            except JobCancelled:
                update_state(store, job_id, {'state': 'cancelled', 'error': None}, run_id=run_id, allowed=ACTIVE)
                return job_status(store, job_id)
            except (JobInterrupted, KeyboardInterrupt):
                update_state(store, job_id, {'state': 'interrupted', 'error': {'code': 'EXECUTION_INTERRUPTED', 'message': '실행이 중단됐습니다. 저장된 지점부터 재개해 주세요.'}}, run_id=run_id, allowed=ACTIVE)
                return job_status(store, job_id)
            except LeaseLost:
                return job_status(store, job_id)
            except Exception:
                pass
        analyzed = any(entry['errorCode'] is None for entry in checkpoint['manifest'])
        published, _ = store.read_json(key(job_id, 'state.json'))
        has_candidates = bool(published and published.get('candidateCount', 0) > 0)
        partial = (analyzed or has_candidates) if 'analysisRange' in plan['input'] else bool(checkpoint['manifest'])
        if error.code == 'RESOURCE_BUSY':
            terminal = 'paused'
        elif partial:
            terminal = 'partial'
        else:
            terminal = 'failed'
        update_state(store, job_id, {'state': terminal, 'error': {'code': error.code, 'message': error.message}}, run_id=run_id, allowed=ACTIVE)
    except Exception:
        update_state(store, job_id, {'state': 'failed', 'error': {'code': 'RECOMMENDATION_FAILED', 'message': '추천 원본·근거·결과를 처리하지 못했습니다.'}}, run_id=run_id, allowed=ACTIVE)
    finally:
        if owns:
            lease.release()
        if old_handler is not None:
            signal.signal(signal.SIGTERM, old_handler)
    return job_status(store, job_id)
