"""Source-bound sequential material analysis; the state CAS is the publication fence."""
import copy
from datetime import datetime, timezone
import math
import re
import time
import uuid

from full_tracking_job import JobCancelled, JobInterrupted, Lease, LeaseLost, digest, validate_source
from full_tracking_store import Conflict, encoded
from information_analysis import POLICY_VERSION, SAMPLE_FPS

CHUNK_SECONDS=60
POLICY='information-full-1:'+POLICY_VERSION
TERMINAL={'completed','failed','cancelled','interrupted'}
STATES=TERMINAL|{'queued','running','cancelling'}


def now():
    return datetime.now(timezone.utc).isoformat()


def key(job_id,name):
    if str(uuid.UUID(job_id))!=job_id:
        raise ValueError('Invalid information job identity')
    return f'information-jobs/{job_id}/{name}'


def create_job(store,job_id,source):
    validate_source(source)
    plan={'id':job_id,'source':copy.deepcopy(source),'policyVersion':POLICY,'createdAt':now()}
    try:store.write_json(key(job_id,'plan.json'),plan,expected='0')
    except Conflict:
        original,_=store.read_json(key(job_id,'plan.json'))
        if not original or original['source']!=source or original['policyVersion']!=POLICY:
            raise ValueError('Information source or policy changed')
        plan=original
    state={'state':'queued','error':None,'updatedAt':plan['createdAt'],'_attemptId':str(uuid.uuid4()),
           '_runId':None,'_heartbeat':time.time(),'_manifest':[]}
    try:store.write_json(key(job_id,'state.json'),state,expected='0')
    except Conflict:pass
    return job_status(store,job_id)


def plan_for(store,job_id):
    plan,_=store.read_json(key(job_id,'plan.json'))
    if not plan or plan.get('id')!=job_id or plan.get('policyVersion')!=POLICY:
        raise ValueError('Information job or policy not found')
    validate_source(plan['source'])
    return plan


def checked_state(plan,state):
    if not state or state.get('state') not in STATES or not isinstance(state.get('_manifest'),list):
        raise ValueError('Invalid information state')
    manifest=state['_manifest'];total=math.ceil(plan['source']['duration']/CHUNK_SECONDS)
    if len(manifest)>total:
        raise ValueError('Information manifest exceeds source')
    for index,entry in enumerate(manifest):
        sha=entry.get('sha256')
        if (entry.get('index')!=index or entry.get('start')!=index*CHUNK_SECONDS
                or entry.get('end')!=min((index+1)*CHUNK_SECONDS,plan['source']['duration'])
                or not isinstance(sha,str) or not re.fullmatch('[a-f0-9]{64}',sha)
                or entry.get('key')!=key(plan['id'],f'chunks/{index}-{sha}.json')
                or not isinstance(entry.get('regionCount'),int) or isinstance(entry['regionCount'],bool)
                or not 0<=entry['regionCount']<=120):
            raise ValueError('Information manifest identity changed')
    if state['state']=='completed' and len(manifest)!=total:
        raise ValueError('Incomplete information job marked completed')
    return state


def job_status(store,job_id):
    plan=plan_for(store,job_id);state,_=store.read_json(key(job_id,'state.json'))
    checked_state(plan,state);manifest=state['_manifest'];source=plan['source']
    return {'version':1,'id':job_id,'source':copy.deepcopy(source),'sourceUploadId':source['uploadId'],
            'sourceGeneration':source['generation'],'policyVersion':plan['policyVersion'],'duration':source['duration'],
            'chunkSeconds':CHUNK_SECONDS,'sampleFps':SAMPLE_FPS,'totalChunks':math.ceil(source['duration']/CHUNK_SECONDS),
            'completedChunks':len(manifest),'processedSeconds':manifest[-1]['end'] if manifest else 0,
            'regionCount':sum(item['regionCount'] for item in manifest),'state':state['state'],'error':copy.deepcopy(state['error']),
            'createdAt':plan['createdAt'],'updatedAt':state['updatedAt']}


def update_state(store,job_id,changes,*,run_id=None,attempt_id=None,allowed=None):
    for _ in range(20):
        state,version=store.read_json(key(job_id,'state.json'))
        if not state:raise ValueError('Information state missing')
        if run_id and state.get('_runId')!=run_id or attempt_id and state.get('_attemptId')!=attempt_id:
            raise LeaseLost('Another information attempt owns this job')
        if allowed and state['state'] not in allowed:return state
        state.update(changes(state) if callable(changes) else changes,updatedAt=now())
        try:store.write_json(key(job_id,'state.json'),state,expected=version);return state
        except Conflict:continue
    raise LeaseLost('Information state changed concurrently')


def cancel_job(store,job_id):
    plan_for(store,job_id)
    # Recompute on every CAS retry: a worker may claim queued work while the
    # cancellation arrives. Running native work must acknowledge cleanup first.
    update_state(store,job_id,lambda state:{'state':'cancelled' if state['state']=='queued' and not state.get('_runId') else 'cancelling'},
                 allowed={'queued','running','cancelling'})
    return job_status(store,job_id)


def resume_job(store,job_id):
    state,_=store.read_json(key(job_id,'state.json'));plan_for(store,job_id)
    if state['state']=='completed':return job_status(store,job_id)
    if state['state'] not in {'failed','interrupted','cancelled'}:
        raise ValueError('Only a stopped information job can resume')
    update_state(store,job_id,{'state':'queued','error':None,'_runId':None,'_attemptId':str(uuid.uuid4()),'_heartbeat':time.time()},
                 allowed={'failed','interrupted','cancelled'})
    return job_status(store,job_id)


def mark_dispatch_failed(store,job_id):
    update_state(store,job_id,{'state':'failed','error':{'code':'DISPATCH_FAILED','message':'자료 분석을 시작하지 못했습니다. 다시 시도해 주세요.'}},allowed={'queued'})


def window_id(job_id,index):
    return str(uuid.uuid5(uuid.UUID(job_id),f'window:{index}:{POLICY}'))


def validate_window(plan,index,result):
    start=index*CHUNK_SECONDS;end=min(start+CHUNK_SECONDS,plan['source']['duration'])
    if (not isinstance(result,dict) or result.get('version')!=1 or result.get('id')!=window_id(plan['id'],index)
            or result.get('sourceUploadId')!=plan['source']['uploadId'] or result.get('sourceGeneration')!=plan['source']['generation']
            or result.get('startSeconds')!=start or result.get('endSeconds')!=end or result.get('state')!='completed'
            or result.get('coverage')!=[{'start':start,'end':end}] or result.get('failedRanges')!=[]
            or 'subjectRegions' in result or not isinstance(result.get('regions'),list) or len(result['regions'])>120
            or len(encoded(result))>256*1024):
        raise ValueError('Incomplete or mismatched information window')
    for region in result['regions']:
        box=region.get('box');left=region.get('start');right=region.get('end');confidence=region.get('confidence')
        if (not isinstance(left,(int,float)) or isinstance(left,bool) or not isinstance(right,(int,float)) or isinstance(right,bool)
                or not math.isfinite(left) or not math.isfinite(right) or not start<=left<right<=end
                or region.get('kind') not in {'slide','board','screen'} or not isinstance(region.get('id'),str)
                or not isinstance(confidence,(int,float)) or isinstance(confidence,bool) or not 0<=confidence<=1
                or not isinstance(box,dict) or set(box)!={'x','y','width','height'}
                or any(not isinstance(v,(int,float)) or isinstance(v,bool) or not math.isfinite(v) for v in box.values())
                or min(box['x'],box['y'])<0 or min(box['width'],box['height'])<=0
                or box['x']+box['width']>1 or box['y']+box['height']>1):
            raise ValueError('Invalid information observation')
    return result


def read_window(store,job_id,start):
    plan=plan_for(store,job_id);duration=plan['source']['duration']
    if not isinstance(start,(int,float)) or isinstance(start,bool) or not math.isfinite(start) or not 0<=start<duration:
        raise ValueError('Information window outside source')
    state,_=store.read_json(key(job_id,'state.json'));checked_state(plan,state)
    index=math.floor(start/CHUNK_SECONDS)
    if index>=len(state['_manifest']):return None,None
    entry=state['_manifest'][index];result,_=store.read_json(entry['key'])
    if result is None or digest(result)!=entry['sha256']:
        raise ValueError('Information window digest changed')
    validate_window(plan,index,result)
    if len(result['regions'])!=entry['regionCount']:raise ValueError('Information observation count changed')
    return result,entry['sha256']


def run_job(store,job_id,*,analyze=None,external_guard=lambda:None):
    from information_control import analyze_request
    analyze=analyze or analyze_request
    plan=plan_for(store,job_id);current=job_status(store,job_id)
    if current['state'] in TERMINAL:return current
    state,_=store.read_json(key(job_id,'state.json'));attempt=state['_attemptId'];run_id=str(uuid.uuid4())
    lease=Lease(store,'information:'+job_id);acquired=False;claimed=False;last_check=0
    def guard(force=False):
        nonlocal last_check
        external_guard()
        if acquired:lease.heartbeat(force=force)
        moment=time.monotonic()
        if not force and moment-last_check<.2:return
        last_check=moment
        state,_=store.read_json(key(job_id,'state.json'))
        if state.get('_attemptId')!=attempt:raise LeaseLost('The information attempt was replaced')
        if state['state'] in {'cancelled','cancelling'}:raise JobCancelled()
        if state['state'] in TERMINAL:raise JobInterrupted('The information job stopped')
        if acquired and state.get('_runId')!=run_id:raise LeaseLost('The information execution was replaced')
        if acquired:
            update_state(store,job_id,{'_heartbeat':time.time()},run_id=run_id,attempt_id=attempt,allowed={'running'})
    def finish(target,error=None):
        # Before claiming state, only acknowledge an existing cancellation after
        # resource cleanup. Do not overwrite a newer live execution's state.
        if acquired and not claimed and target!='cancelled':
            return
        allowed={'queued','running','cancelling'} if target=='cancelled' else {'queued','running'}
        if acquired and not claimed:
            allowed={'cancelling'}
        try:
            row=update_state(store,job_id,{'state':target,'error':error},run_id=run_id if claimed else None,attempt_id=attempt,allowed=allowed)
            if row['state']=='cancelling' and target!='cancelled':
                finish('cancelled')
        except LeaseLost:pass
    try:
        while not acquired:
            guard(force=True);acquired=lease.acquire()
            if not acquired:time.sleep(.2)
        row=update_state(store,job_id,{'state':'running','_runId':run_id,'_heartbeat':time.time()},attempt_id=attempt,allowed={'queued','running'})
        claimed=row.get('_runId')==run_id
        owner,project=plan['source']['objectKey'].split('/')[1:3]
        while True:
            guard(force=True)
            state,version=store.read_json(key(job_id,'state.json'));checked_state(plan,state)
            index=len(state['_manifest'])
            if index==math.ceil(plan['source']['duration']/CHUNK_SECONDS):
                finish('completed');break
            body={'ownerId':owner,'projectId':project,'analysisId':window_id(job_id,index),'attemptId':attempt,
                  'source':plan['source'],'startSeconds':index*CHUNK_SECONDS,'endSeconds':min((index+1)*CHUNK_SECONDS,plan['source']['duration'])}
            result=analyze(body,store=store,external_guard=guard)
            guard(force=True);validate_window(plan,index,result)
            sha=digest(result);object_key=key(job_id,f'chunks/{index}-{sha}.json')
            try:store.write_json(object_key,result,expected='0')
            except Conflict:
                prior,_=store.read_json(object_key)
                if prior!=result:raise ValueError('Immutable information window changed')
            entry={'index':index,'start':body['startSeconds'],'end':body['endSeconds'],'key':object_key,'sha256':sha,'regionCount':len(result['regions'])}
            for _ in range(20):
                guard(force=True)
                state,version=store.read_json(key(job_id,'state.json'));checked_state(plan,state)
                if state.get('_attemptId')!=attempt or state.get('_runId')!=run_id:raise LeaseLost('Information publication was replaced')
                if state['state'] in {'cancelling','cancelled'}:raise JobCancelled()
                if state['state']!='running' or len(state['_manifest'])!=index:raise LeaseLost('Information manifest advanced elsewhere')
                state['_manifest'].append(entry);state['updatedAt']=now()
                try:store.write_json(key(job_id,'state.json'),state,expected=version);break
                except Conflict:continue
            else:raise LeaseLost('Information publication changed concurrently')
    except JobCancelled:finish('cancelled')
    except (JobInterrupted,LeaseLost):finish('interrupted',{'code':'EXECUTION_INTERRUPTED','message':'자료 분석 실행이 중단됐습니다. 저장한 지점부터 재개해 주세요.'})
    except Exception:
        finish('failed',{'code':'INFORMATION_WINDOW_FAILED','message':'자료 분석 창을 끝까지 확인하지 못했습니다. 저장한 지점부터 다시 시도해 주세요.'})
    finally:
        if acquired:lease.release()
    return job_status(store,job_id)
