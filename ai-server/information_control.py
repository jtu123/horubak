"""Private canonical-source material analysis with durable bounded-range checkpoints."""
from decimal import Decimal
import hashlib
import json
import math
import threading
import time
from uuid import UUID

from fastapi import APIRouter, HTTPException
from pydantic import BaseModel, ConfigDict, Field, model_validator
from starlette.concurrency import run_in_threadpool

from full_tracking_job import Lease, LeaseLost
from full_tracking_control import Source
from full_tracking_store import Conflict, checked_source, create_store, source_key
from information_analysis import SAMPLE_FPS, POLICY_VERSION, analyze_frames
from information_media import scene_cuts
from tracking_worker import TrackingFailure


class AnalysisInput(BaseModel):
    model_config = ConfigDict(extra='forbid', allow_inf_nan=False)
    ownerId: UUID
    projectId: UUID
    analysisId: UUID
    attemptId: UUID
    source: Source
    startSeconds: float = Field(ge=0, le=36000, strict=True)
    endSeconds: float = Field(gt=0, le=36000, strict=True)

    @model_validator(mode='after')
    def bounded_range(self):
        span=Decimal(str(self.endSeconds))-Decimal(str(self.startSeconds))
        if not 0 < span <= 60 or self.endSeconds > self.source.duration:
            raise ValueError('Information analysis requires a source range of at most 60 seconds')
        return self


def failure(code, message, status=422):
    raise HTTPException(status, {'code': code, 'message': message})


def checked_input(value):
    body=value.model_dump(mode='json')
    source=body['source']
    try:
        if checked_source(source) != source_key(body['ownerId'],body['projectId'],source['uploadId']):
            raise ValueError('Source owner mismatch')
        if not math.isfinite(source['duration']) or source['width']*source['height'] > 16777216:
            raise ValueError('Source metadata invalid')
    except ValueError:
        failure('INVALID_SOURCE','등록된 원본 정보를 확인해 주세요.')
    return body


def run_analysis(body, store, previous=None, progress=None, heartbeat=lambda: None):
    from full_tracking_engine_media import iter_frames, probe_full_source
    source=body['source']
    heartbeat()
    with store.open_source(source,0,0):
        pass
    resume=previous['coverage'][0]['end'] if previous and previous['coverage'] else body['startSeconds']
    with store.source_url(source) as (url, bound_source):
        if bound_source != source:
            failure('SOURCE_CHANGED','등록된 원본 버전이 변경됐어요.',409)
        metadata=probe_full_source(url)
        if abs(metadata['duration']-source['duration']) > .5 or metadata['width'] != source['width'] or metadata['height'] != source['height']:
            failure('SOURCE_CHANGED','등록된 원본과 영상 정보가 달라요.',409)
        try:
            cuts=scene_cuts(url,resume,body['endSeconds'],heartbeat)
        except TrackingFailure as error:
            result=analyze_frames(body,[],previous=previous)
            result['failedRanges']=[{'start':resume,'end':body['endSeconds'],'code':'CANCELLED' if error.code=='CANCELLED' else 'INFORMATION_CUT_FAILED'}]
            return result
        frames=iter_frames(url,resume,body['endSeconds'],metadata,SAMPLE_FPS,heartbeat,time_origin=body['startSeconds'])
        result=analyze_frames(body,frames,previous=previous,progress=progress,cuts=cuts)
    with store.open_source(source,0,0):
        pass
    return result


def analyze_request(body, *, store=None, runner=None, external_guard=None):
    store=store or create_store()
    key=f"information/{body['ownerId']}/{body['projectId']}/{body['analysisId']}/state.json"
    canonical_input={key:value for key,value in body.items() if key!='attemptId'}
    fingerprint=hashlib.sha256(json.dumps({'input':canonical_input,'policy':POLICY_VERSION},sort_keys=True,allow_nan=False).encode()).hexdigest()
    cached, version=store.read_json(key)
    if cached and cached['fingerprint'] != fingerprint:
        failure('INFORMATION_INPUT_CHANGED','분석 요청의 원본이나 범위가 변경됐어요.',409)
    if cached and cached['result']['state']=='completed':
        # Check immutable media even when returning persisted observations.
        if runner is None:
            try:
                with store.open_source(body['source'],0,0):
                    pass
            except (FileNotFoundError,ValueError):
                failure('SOURCE_CHANGED','등록된 원본을 다시 확인해 주세요.',409)
        return cached['result']
    previous=cached['result'] if cached else None
    command_key=key.replace('/state.json',f"/commands/{body['attemptId']}.json")
    deadline=time.monotonic()+75
    last_check=-1.0
    lease=None
    def resource_guard():
        nonlocal lease
        if external_guard is not None:
            external_guard()
        else:
            if lease is None:
                candidate=Lease(store,"information-clip:"+body["analysisId"])
                if not candidate.acquire():
                    failure("INFORMATION_BUSY","다른 전체 분석을 처리 중이에요. 완료된 창을 사용하거나 잠시 후 다시 시도해 주세요.",409)
                lease=candidate
            lease.heartbeat()
    def heartbeat():
        nonlocal last_check
        now=time.monotonic()
        if now>=deadline:
            raise TrackingFailure('TIMEOUT','자료 분석 시간이 초과됐어요. 저장된 지점부터 다시 시도해 주세요.')
        resource_guard()
        if last_check<0 or now-last_check>=.5:
            command,_=store.read_json(command_key)
            last_check=now
            if command and command.get('attemptId')==body['attemptId'] and command.get('cancelled') is True:
                raise TrackingFailure('CANCELLED','자료 분석을 중단했습니다.')
    def persist(result):
        nonlocal version
        if external_guard is not None:
            external_guard()
        elif lease is not None:
            lease.heartbeat()
        version=store.write_json(key,{'fingerprint':fingerprint,'result':result},version or '0')
    try:
        result=runner(body,store) if runner else run_analysis(body,store,previous,persist,heartbeat)
        persist(result)
    except (Conflict,LeaseLost):
        failure('INFORMATION_BUSY','같은 자료 분석이 진행 중이에요. 결과를 다시 불러와 주세요.',409)
    except TrackingFailure as error:
        if error.code=='CANCELLED':
            result=analyze_frames(body,[],previous=previous)
            begin=result['coverage'][0]['end'] if result['coverage'] else body['startSeconds']
            result['failedRanges']=[{'start':begin,'end':body['endSeconds'],'code':'CANCELLED'}]
            result['state']='partial'
            persist(result)
            return result
        failure(error.code,error.message,503 if error.code in {'TIMEOUT','TOOLS_UNAVAILABLE'} else 422)
    except (FileNotFoundError,ValueError):
        failure('SOURCE_CHANGED','등록된 원본을 다시 확인해 주세요.',409)
    finally:
        if lease is not None:
            lease.release()
    return result


class CancelInput(BaseModel):
    model_config=ConfigDict(extra='forbid')
    ownerId: UUID
    projectId: UUID
    analysisId: UUID
    attemptId: UUID


def cancel_request(value, store=None):
    body=value.model_dump(mode='json')
    store=store or create_store()
    key=f"information/{body['ownerId']}/{body['projectId']}/{body['analysisId']}/commands/{body['attemptId']}.json"
    store.write_json(key,{'attemptId':body['attemptId'],'cancelled':True})
    return {'cancelled':True}


def create_information_router(lock=None):
    lock=lock or threading.Lock()
    router=APIRouter(prefix='/api/information')
    @router.post('/cancel')
    async def cancel(value: CancelInput):
        try:
            return await run_in_threadpool(cancel_request,value)
        except (ValueError,ImportError):
            failure('INFORMATION_NOT_CONFIGURED','자료 분석 저장소 설정이 준비되지 않았어요.',503)
    @router.post('/analyze')
    async def analyze(value: AnalysisInput):
        body=checked_input(value)
        if not lock.acquire(blocking=False):
            failure('INFORMATION_BUSY','영상 분석 서버가 다른 작업을 처리 중이에요.',409)
        try:
            return await run_in_threadpool(analyze_request,body)
        except (ValueError,ImportError):
            failure('INFORMATION_NOT_CONFIGURED','자료 분석 저장소 설정이 준비되지 않았어요.',503)
        finally:
            lock.release()
    return router
