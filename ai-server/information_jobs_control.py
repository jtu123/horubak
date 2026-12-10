"""Authenticated control plane for bounded, persistent source-wide material jobs."""
import os
from pathlib import Path
import re
import subprocess
import sys
import time
from uuid import UUID

from fastapi import APIRouter, HTTPException
from pydantic import BaseModel, ConfigDict, Field

import information_dispatch as queue
import information_job as jobs
from full_tracking_control import Source, execution_active, iso, process_info
from full_tracking_job import LeaseLost
from full_tracking_store import Conflict, LocalStore, create_store, source_key


class JobInput(BaseModel):
    model_config=ConfigDict(extra='forbid',allow_inf_nan=False)
    jobId:UUID


class CreateInput(JobInput):
    ownerId:UUID
    projectId:UUID
    source:Source


class WindowInput(JobInput):
    start:float=Field(ge=0,lt=36000,strict=True)


def failure(code,message,status=503):
    raise HTTPException(status,{'code':code,'message':message})


def configured_store():
    try:return create_store()
    except (ValueError,ImportError):failure('INFORMATION_FULL_NOT_CONFIGURED','원본 전체 자료 분석 저장소가 준비되지 않았습니다.')


def configuration():
    enabled=os.getenv('INFORMATION_FULL_ENABLED','').lower() in {'1','true'}
    if enabled:
        try:
            store=create_store()
            if not isinstance(store,LocalStore) and not re.fullmatch(r'projects/[A-Za-z0-9_-]+/locations/[a-z0-9-]+/jobs/[a-z0-9-]+',os.getenv('TRACKING_JOB_RESOURCE','')):
                enabled=False
        except (ImportError,ValueError):enabled=False
    return {'enabled':enabled,'protocol':'information-full-v1','chunkSeconds':60,'sampleFps':2,
            'maxSourceSeconds':36000,'maxSourceBytes':4294967296}


def ensure_enabled():
    if not configuration()['enabled']:
        failure('INFORMATION_FULL_NOT_CONFIGURED','원본 전체 자료 분석을 지원하는 실행 서버가 아직 연결되지 않았습니다.')


def launch_runner(store,job_id,identity):
    if isinstance(store,LocalStore):
        env={**os.environ,'HORUBAK_INFORMATION_RUNNER_ID':identity,'PYTHONUNBUFFERED':'1'}
        options={'creationflags':subprocess.CREATE_NEW_PROCESS_GROUP|subprocess.CREATE_NO_WINDOW} if os.name=='nt' else {'start_new_session':True}
        child=subprocess.Popen([sys.executable,str(Path(__file__).with_name('information_dispatch.py'))],cwd=Path(__file__).parent,
                               env=env,stdin=subprocess.DEVNULL,stdout=subprocess.DEVNULL,stderr=subprocess.DEVNULL,**options)
        return {'id':f'local-{child.pid}-{identity}','pid':child.pid,'birth':process_info(child.pid)[1],'startedAt':iso()}
    from google.auth.transport.requests import AuthorizedSession
    resource=os.getenv('TRACKING_JOB_RESOURCE','')
    if not re.fullmatch(r'projects/[A-Za-z0-9_-]+/locations/[a-z0-9-]+/jobs/[a-z0-9-]+',resource):
        failure('INFORMATION_FULL_NOT_CONFIGURED','자료 분석 worker 실행 대상이 준비되지 않았습니다.')
    response=AuthorizedSession(store.client._credentials).post('https://run.googleapis.com/v2/'+resource+':run',
        json={'overrides':{'taskCount':1,'containerOverrides':[{'args':['information_dispatch.py'],
              'env':[{'name':'HORUBAK_INFORMATION_RUNNER_ID','value':identity}]}]}},timeout=30,allow_redirects=False)
    response.raise_for_status();operation=response.json()
    return {'id':operation.get('metadata',{}).get('name') or operation['name'],'startedAt':iso()}


def execute_job(store,job_id):
    if jobs.job_status(store,job_id)['state']=='completed':return
    try:identity=queue.enqueue(store,job_id)
    except queue.QueueFull:
        jobs.mark_dispatch_failed(store,job_id)
        failure('ANALYSIS_BUSY','자료 분석 대기열이 가득 찼습니다. 잠시 후 다시 시작해 주세요.')
    if identity is None:return
    try:execution=launch_runner(store,job_id,identity)
    except Exception:
        queue.abandon(store,identity);queue.drop_pending(store,job_id);jobs.mark_dispatch_failed(store,job_id)
        raise
    store.write_json(jobs.key(job_id,'execution.json'),execution)
    try:queue.set_execution(store,identity,execution)
    except Conflict:
        if jobs.job_status(store,job_id)['state'] not in jobs.TERMINAL:raise


def reconcile_job(store,job_id):
    current=jobs.job_status(store,job_id)
    if current['state'] in jobs.TERMINAL:return current
    state,_=store.read_json(jobs.key(job_id,'state.json'))
    if time.time()-state.get('_heartbeat',0)<30:return current
    pending,_=store.read_json(queue.QUEUE_KEY)
    reserved=pending and (pending['current']==job_id or job_id in pending['pending'])
    runner=pending.get('runner') if reserved else None
    execution=(runner or {}).get('execution')
    if reserved and not execution and runner and runner['expires']>time.time():return current
    if not reserved and not execution:execution,_=store.read_json(jobs.key(job_id,'execution.json'))
    if execution:
        if execution_active(store,execution) is not False:return current
    else:
        lease,_=store.read_json('locks/tracking.json')
        if lease and lease.get('jobId')=='information:'+job_id and lease.get('expiresAt',0)>time.time():return current
    terminal='cancelled' if current['state']=='cancelling' else 'interrupted'
    error=None if terminal=='cancelled' else {'code':'EXECUTION_INTERRUPTED','message':'자료 분석 실행이 중단됐습니다. 저장한 지점부터 재개해 주세요.'}
    try:
        jobs.update_state(store,job_id,{'state':terminal,'error':error},attempt_id=state['_attemptId'],run_id=state.get('_runId'),allowed={'queued','running','cancelling'})
    except LeaseLost:return jobs.job_status(store,job_id)
    latest,_=store.read_json(queue.QUEUE_KEY)
    if latest and latest.get('runner') and latest['runner'].get('execution')==execution:
        queue.abandon(store,latest['runner']['id'])
    return jobs.job_status(store,job_id)


def public_error(error):
    if isinstance(error,HTTPException):raise error
    if isinstance(error,(ValueError,KeyError)):
        failure('INFORMATION_JOB_INVALID','원본·자료 분석 작업·조회 구간을 확인해 주세요.',409)
    if isinstance(error,(Conflict,LeaseLost)):
        failure('INFORMATION_JOB_CHANGED','자료 작업이 변경됐습니다. 현재 상태를 다시 확인해 주세요.',409)
    failure('INFORMATION_JOB_UNAVAILABLE','자료 분석 실행 상태를 확인하지 못했습니다. 잠시 후 다시 확인해 주세요.')


def create_information_jobs_router():
    router=APIRouter(prefix='/api/information/jobs')
    @router.get('/config')
    def config():return configuration()
    @router.post('/create')
    def create(value:CreateInput):
        ensure_enabled();source=value.source.model_dump(mode='json');identity=str(value.jobId)
        if source['objectKey']!=source_key(str(value.ownerId),str(value.projectId),source['uploadId']):
            failure('INVALID_SOURCE','소유 원본 정보가 일치하지 않습니다.',422)
        try:
            store=configured_store();jobs.create_job(store,identity,source);execute_job(store,identity)
            return {'job':jobs.job_status(store,identity)}
        except Exception as error:return public_error(error)
    @router.post('/status')
    def status(value:JobInput):
        try:return {'job':reconcile_job(configured_store(),str(value.jobId))}
        except Exception as error:return public_error(error)
    @router.post('/cancel')
    def cancel(value:JobInput):
        try:
            store=configured_store();identity=str(value.jobId);jobs.cancel_job(store,identity);queue.drop_pending(store,identity)
            return {'job':jobs.job_status(store,identity)}
        except Exception as error:return public_error(error)
    @router.post('/resume')
    def resume(value:JobInput):
        ensure_enabled()
        try:
            store=configured_store();identity=str(value.jobId);reconcile_job(store,identity)
            if jobs.job_status(store,identity)['state'] not in {'cancelled','failed','interrupted'}:
                failure('INFORMATION_JOB_NOT_RESUMABLE','중단된 자료 분석만 재개할 수 있습니다.',409)
            jobs.resume_job(store,identity);execute_job(store,identity)
            return {'job':jobs.job_status(store,identity)}
        except Exception as error:return public_error(error)
    @router.post('/window')
    def window(value:WindowInput):
        try:
            store=configured_store();identity=str(value.jobId);result,sha=jobs.read_window(store,identity,value.start)
            job=jobs.job_status(store,identity)
            end=min((int(value.start//60)+1)*60,job['duration'])
            if result is None and job['processedSeconds']>=end:
                result,sha=jobs.read_window(store,identity,value.start)
                job=jobs.job_status(store,identity)
            return {'job':job,'result':result,'digest':sha}
        except Exception as error:return public_error(error)
    return router
