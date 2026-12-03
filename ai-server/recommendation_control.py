"""Authenticated control plane; feature settings cannot be changed by API inputs."""
from datetime import datetime
import os
from pathlib import Path
import re
import subprocess
import sys
import time

from fastapi import APIRouter, HTTPException

from full_tracking_control import Input, JobInput, execution_active, failure, iso, process_info
from full_tracking_store import Conflict, LocalStore, create_store
from recommendation_config import readiness
from recommendation_contract import CreateInput, ResultInput
import recommendation_dispatch as queue
import recommendation_job as jobs
from tracking_worker import TrackingFailure


def configured_store():
    try:
        return create_store()
    except (ValueError, ImportError):
        failure('RECOMMENDATION_NOT_CONFIGURED', '추천 결과 저장소가 준비되지 않았습니다.')


def launch_runner(store, identity):
    if isinstance(store, LocalStore):
        from full_tracking_engine_process import process_options
        environment = {**os.environ, 'HORUBAK_RECOMMENDATION_RUNNER_ID': identity, 'PYTHONUNBUFFERED': '1'}
        process = subprocess.Popen([sys.executable, str(Path(__file__).with_name('recommendation_dispatch.py'))],
                                   cwd=Path(__file__).parent, env=environment, stdin=subprocess.DEVNULL,
                                   stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, **process_options())
        return {'id': f'local-{process.pid}-{identity}', 'pid': process.pid, 'birth': process_info(process.pid)[1], 'startedAt': iso()}
    from google.auth.transport.requests import AuthorizedSession
    resource = os.getenv('TRACKING_JOB_RESOURCE', '')
    if not re.fullmatch(r'projects/[A-Za-z0-9_-]+/locations/[a-z0-9-]+/jobs/[a-z0-9-]+', resource):
        failure('RECOMMENDATION_NOT_CONFIGURED', '추천 작업 실행 대상이 설정되지 않았습니다.')
    response = AuthorizedSession(store.client._credentials).post('https://run.googleapis.com/v2/' + resource + ':run',
        json={'overrides': {'taskCount': 1, 'containerOverrides': [{'args': ['recommendation_dispatch.py'],
              'env': [{'name': 'HORUBAK_RECOMMENDATION_RUNNER_ID', 'value': identity}]}]}}, timeout=30, allow_redirects=False)
    response.raise_for_status()
    operation = response.json()
    return {'id': operation.get('metadata', {}).get('name') or operation['name'], 'startedAt': iso()}


def execute_job(store, job_id):
    current = jobs.job_status(store, job_id)
    if current['state'] not in {'queued', 'running'}:
        return {'executionId': 'terminal-' + job_id}
    try:
        identity = queue.enqueue(store, job_id)
    except queue.QueueFull:
        jobs.update_state(store, job_id, {'state': 'paused', 'error': {'code': 'RESOURCE_BUSY', 'message': '추천 대기열이 가득 찼습니다. 이후 재개해 주세요.'}}, allowed={'queued'})
        failure('RECOMMENDATION_BUSY', '추천 대기열이 가득 찼습니다. 이후 재개해 주세요.', 409)
    if identity is None:
        execution = queue.execution_for(store, job_id)
        return {'executionId': execution['id'] if execution else 'queued-' + job_id}
    try:
        execution = launch_runner(store, identity)
    except Exception:
        # A timeout does not establish that Cloud Run rejected the run. Keep
        # the runner reservation until reconciliation, rather than launch again.
        jobs.update_state(store, job_id, {'error': {'code': 'DISPATCH_UNKNOWN', 'message': '작업 실행 응답이 불명확합니다. 상태 확인 후 재개해 주세요.'}}, allowed={'queued'})
        raise
    store.write_json(jobs.key(job_id, 'execution.json'), execution)
    queue.set_execution(store, identity, execution)
    return {'executionId': execution['id']}


def reconcile_job(store, job_id):
    current = jobs.job_status(store, job_id)
    if current['state'] not in jobs.ACTIVE:
        return current
    state, _ = store.read_json(jobs.key(job_id, 'state.json'))
    updated = state.get('_heartbeat') or datetime.fromisoformat(current['updatedAt'].replace('Z', '+00:00')).timestamp()
    if time.time() - updated < 30:
        return current
    pending, _ = store.read_json(queue.QUEUE_KEY)
    reserved = pending and (pending['current'] == job_id or job_id in pending['pending'])
    runner = pending.get('runner') if reserved else None
    execution = (runner or {}).get('execution')
    # A new runner may be live while its launch response is still pending. Its
    # predecessor's completed execution cannot describe that new reservation.
    if reserved and runner and runner['expires'] > time.time() and execution is None:
        return current
    if not reserved and execution is None:
        execution, _ = store.read_json(jobs.key(job_id, 'execution.json'))
    expired = not runner or runner['expires'] <= time.time()
    if execution and execution_active(store, execution) is False or execution is None and expired:
        terminal = 'cancelled' if current['state'] == 'cancelling' else 'interrupted'
        jobs.update_state(store, job_id, {'state': terminal, 'error': None if terminal == 'cancelled' else {
            'code': 'EXECUTION_INTERRUPTED', 'message': '추천 실행이 중단됐습니다. 저장된 지점부터 재개해 주세요.'}}, allowed=jobs.ACTIVE)
        if runner and runner.get('execution') == execution:
            queue.abandon(store, runner['id'])
    return jobs.job_status(store, job_id)


def public_error(error):
    if isinstance(error, HTTPException):
        raise error
    if isinstance(error, Conflict):
        failure('RECOMMENDATION_BUSY', '다른 요청이 추천 상태를 변경했습니다. 다시 확인해 주세요.', 409)
    if isinstance(error, (ValueError, KeyError)):
        failure('RECOMMENDATION_INVALID', '추천 입력·원본·작업 정보를 확인해 주세요.', 422)
    if isinstance(error, TrackingFailure):
        failure(error.code, error.message, 503 if error.code in {'RECOMMENDATION_DISABLED', 'RECOMMENDATION_NOT_CONFIGURED', 'RECOMMENDATION_RANGE_UNSUPPORTED', 'TOOLS_UNAVAILABLE'} else 409)
    failure('RECOMMENDATION_STORAGE_FAILED', '추천 저장소 또는 실행 서버에 연결하지 못했습니다.')


def create_recommendation_router():
    router = APIRouter(prefix='/api/recommendations/full/jobs')

    @router.post('/config')
    def config(value: Input):
        return readiness()

    @router.post('/create')
    def create(value: CreateInput):
        try:
            ready = readiness()
            if not ready['configured']:
                failure('RECOMMENDATION_NOT_CONFIGURED', ready['reason'])
            if value.input.analysisRange is not None and ready.get('analysisRangeVersion') != 1:
                failure('RECOMMENDATION_RANGE_UNSUPPORTED', '이 실행 구성은 지정 구간 추천을 지원하지 않습니다.')
            return jobs.create_job(configured_store(), str(value.jobId), value.source.model_dump(mode='json'),
                                   value.input.model_dump(exclude_none=True), value.transcript.model_dump(mode='json') if value.transcript else None,
                                   value.tracking.model_dump(mode='json') if value.tracking else None)
        except Exception as error:
            return public_error(error)

    @router.post('/status')
    def status(value: JobInput):
        try:
            return reconcile_job(configured_store(), str(value.jobId))
        except Exception as error:
            return public_error(error)

    @router.post('/dispatch')
    def dispatch(value: JobInput):
        try:
            return execute_job(configured_store(), str(value.jobId))
        except Exception as error:
            return public_error(error)

    @router.post('/cancel')
    def cancel(value: JobInput):
        try:
            store, identity = configured_store(), str(value.jobId)
            jobs.cancel_job(store, identity)
            queue.drop_pending(store, identity)
            return jobs.job_status(store, identity)
        except Exception as error:
            return public_error(error)

    @router.post('/resume')
    def resume(value: JobInput):
        try:
            return jobs.resume_job(configured_store(), str(value.jobId))
        except Exception as error:
            return public_error(error)

    @router.post('/result')
    def result(value: ResultInput):
        try:
            return jobs.read_result(configured_store(), str(value.jobId), value.resultVersion)
        except Exception as error:
            return public_error(error)
    return router
