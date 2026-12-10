import copy
from contextlib import contextmanager
import json
from uuid import uuid4

import pytest

import information_job as jobs
from full_tracking_job import JobInterrupted, Lease, LeaseLost
from full_tracking_store import Conflict


class MemoryStore:
    def __init__(self):
        self.objects={}; self.version=0
    def read_json(self,key):
        return copy.deepcopy(self.objects.get(key,(None,None)))
    def write_json(self,key,value,expected=None):
        old=self.objects.get(key)
        if expected is not None and ((expected=='0' and old) or (expected!='0' and (not old or old[1]!=expected))):
            raise Conflict('Changed')
        self.version+=1; version=str(self.version)
        self.objects[key]=(copy.deepcopy(value),version)
        return version


def source(duration=125):
    owner,project,upload=map(str,(uuid4(),uuid4(),uuid4()))
    return {'uploadId':upload,'filename':'source.mp4','size':1000,'duration':duration,'width':640,'height':360,
            'objectKey':f'originals/{owner}/{project}/{upload}','generation':'123456','checksum':'unit-only'}


def completed(body,*,store,external_guard):
    external_guard()
    return {'version':1,'id':body['analysisId'],'sourceUploadId':body['source']['uploadId'],
            'sourceGeneration':body['source']['generation'],'startSeconds':body['startSeconds'],'endSeconds':body['endSeconds'],
            'state':'completed','coverage':[{'start':body['startSeconds'],'end':body['endSeconds']}],
            'regions':[],'failedRanges':[]}


def test_all_three_windows_include_short_tail_and_cached_complete_is_idempotent():
    store=MemoryStore();identity=str(uuid4()); original=source()
    assert jobs.create_job(store,identity,original)['totalChunks']==3
    calls=[]
    def analyze(body,**kw):calls.append((body['startSeconds'],body['endSeconds']));return completed(body,**kw)
    result=jobs.run_job(store,identity,analyze=analyze)
    assert result['state']=='completed' and result['processedSeconds']==125
    assert result['completedChunks']==3 and result['regionCount']==0
    assert calls==[(0,60),(60,120),(120,125)]
    window,digest=jobs.read_window(store,identity,124)
    assert window['startSeconds']==120 and window['endSeconds']==125 and len(digest)==64
    assert jobs.run_job(store,identity,analyze=analyze)['state']=='completed'
    assert len(calls)==3


def test_partial_window_is_not_published_and_resume_retains_committed_prefix():
    store=MemoryStore();identity=str(uuid4());jobs.create_job(store,identity,source())
    calls=[]
    def partial(body,**kw):
        calls.append(body['startSeconds']);value=completed(body,**kw)
        if body['startSeconds']==60:value.update(state='partial',coverage=[{'start':60,'end':70}],failedRanges=[{'start':70,'end':120,'code':'TIMEOUT'}])
        return value
    result=jobs.run_job(store,identity,analyze=partial)
    assert result['state']=='failed' and result['processedSeconds']==60 and result['completedChunks']==1
    assert jobs.read_window(store,identity,65)==(None,None)
    jobs.resume_job(store,identity)
    def complete(body,**kw):calls.append(body['startSeconds']);return completed(body,**kw)
    assert jobs.run_job(store,identity,analyze=complete)['state']=='completed'
    assert calls==[0,60,60,120]


def test_cancel_during_window_never_advances_after_ack_and_can_resume():
    store=MemoryStore();identity=str(uuid4());jobs.create_job(store,identity,source())
    def cancel(body,**kw):
        if body['startSeconds']==60:assert jobs.cancel_job(store,identity)['state']=='cancelling'
        return completed(body,**kw)
    result=jobs.run_job(store,identity,analyze=cancel)
    assert result['state']=='cancelled' and result['processedSeconds']==60
    assert jobs.read_window(store,identity,60)==(None,None)
    assert jobs.resume_job(store,identity)['state']=='queued'
    assert jobs.run_job(store,identity,analyze=completed)['state']=='completed'


def test_old_attempt_cannot_publish_or_clobber_resumed_attempt():
    store=MemoryStore();identity=str(uuid4());jobs.create_job(store,identity,source())
    def supersede(body,**kw):
        value=completed(body,**kw)
        jobs.cancel_job(store,identity)
        jobs.update_state(store,identity,{'state':'cancelled'},allowed={'cancelling'})
        jobs.resume_job(store,identity)
        return value
    result=jobs.run_job(store,identity,analyze=supersede)
    assert result['state']=='queued' and result['completedChunks']==0
    assert jobs.read_window(store,identity,0)==(None,None)


def test_lease_theft_prevents_publication():
    store=MemoryStore();identity=str(uuid4());jobs.create_job(store,identity,source())
    def steal(body,**kw):
        value=completed(body,**kw)
        state,version=store.read_json('locks/tracking.json');state['runId']=str(uuid4())
        store.write_json('locks/tracking.json',state,expected=version)
        return value
    result=jobs.run_job(store,identity,analyze=steal)
    assert result['state']=='interrupted' and result['completedChunks']==0


def test_orphan_window_is_invisible_when_manifest_publication_fails():
    class FailCommit(MemoryStore):
        fail=True
        def write_json(self,key,value,expected=None):
            if self.fail and key.endswith('/state.json') and value.get('_manifest'):
                self.fail=False;raise RuntimeError('Injected publication crash')
            return super().write_json(key,value,expected)
    store=FailCommit();identity=str(uuid4());jobs.create_job(store,identity,source())
    result=jobs.run_job(store,identity,analyze=completed)
    assert result['state']=='failed' and result['completedChunks']==0
    assert any('/chunks/' in key for key in store.objects)
    assert jobs.read_window(store,identity,0)==(None,None)
    jobs.resume_job(store,identity)
    assert jobs.run_job(store,identity,analyze=completed)['state']=='completed'


def test_cancel_wins_manifest_compare_and_swap():
    class CancelOnCommit(MemoryStore):
        inject=True
        def write_json(self,key,value,expected=None):
            if self.inject and key.endswith('/state.json') and value.get('_manifest'):
                self.inject=False;jobs.cancel_job(self,identity)
            return super().write_json(key,value,expected)
    store=CancelOnCommit();identity=str(uuid4());jobs.create_job(store,identity,source())
    result=jobs.run_job(store,identity,analyze=completed)
    assert result['state']=='cancelled' and result['completedChunks']==0


def test_source_or_policy_identity_cannot_be_reassigned():
    store=MemoryStore();identity=str(uuid4());original=source();jobs.create_job(store,identity,original)
    jobs.create_job(store,identity,original)
    with pytest.raises(ValueError):jobs.create_job(store,identity,{**original,'generation':'different'})
    for duration in [36000.001,0,float('inf')]:
        with pytest.raises(ValueError):jobs.create_job(store,str(uuid4()),source(duration))


def test_control_plane_ten_hours_is_bounded_and_does_not_load_all_windows():
    store=MemoryStore();identity=str(uuid4());jobs.create_job(store,identity,source(36000))
    result=jobs.run_job(store,identity,analyze=completed)
    assert result['totalChunks']==600 and result['completedChunks']==600 and result['processedSeconds']==36000
    assert '_manifest' not in result and len(json.dumps(result))<4096
    assert jobs.read_window(store,identity,35999)[0]['startSeconds']==35940
    for value in [-1,36000,float('nan'),True]:
        with pytest.raises(ValueError):jobs.read_window(store,identity,value)


def test_window_digest_tampering_is_rejected():
    store=MemoryStore();identity=str(uuid4());jobs.create_job(store,identity,source(10))
    jobs.run_job(store,identity,analyze=completed)
    state,_=store.read_json(jobs.key(identity,'state.json'));entry=state['_manifest'][0]
    row,version=store.read_json(entry['key']);row['endSeconds']=9
    store.write_json(entry['key'],row,expected=version)
    with pytest.raises(ValueError):jobs.read_window(store,identity,0)


def test_waiting_for_shared_lease_remains_cancelable():
    store=MemoryStore();identity=str(uuid4());jobs.create_job(store,identity,source())
    lease=Lease(store,'other-heavy-work');assert lease.acquire()
    called=[]
    def guard():
        called.append(1)
        if len(called)==2:jobs.cancel_job(store,identity)
    result=jobs.run_job(store,identity,analyze=completed,external_guard=guard)
    assert result['state']=='cancelled' and result['processedSeconds']==0
    lease.release()


def test_cancel_after_last_window_wins_terminal_completion_cas():
    class CancelOnComplete(MemoryStore):
        inject=True
        def write_json(self,key,value,expected=None):
            if self.inject and key.endswith('/state.json') and value.get('state')=='completed':
                self.inject=False;jobs.cancel_job(self,identity)
            return super().write_json(key,value,expected)
    store=CancelOnComplete();identity=str(uuid4());jobs.create_job(store,identity,source(5))
    result=jobs.run_job(store,identity,analyze=completed)
    assert result['state']=='cancelled' and result['completedChunks']==1


def test_cancel_between_lease_acquire_and_claim_finishes_cleanup(monkeypatch):
    store=MemoryStore();identity=str(uuid4());jobs.create_job(store,identity,source())
    jobs.update_state(store,identity,{'state':'running','_runId':'dead-prior-run'})
    original=jobs.Lease
    class CancellingLease(original):
        def acquire(self):
            acquired=super().acquire()
            if acquired:jobs.cancel_job(store,identity)
            return acquired
    monkeypatch.setattr(jobs,'Lease',CancellingLease)
    result=jobs.run_job(store,identity,analyze=completed)
    assert result['state']=='cancelled' and result['completedChunks']==0


def test_cancel_racing_worker_claim_remains_cancelling_until_cleanup():
    class ClaimDuringCancel(MemoryStore):
        inject=True
        def write_json(self,key,value,expected=None):
            if self.inject and key.endswith('/state.json') and value.get('state')=='cancelled':
                self.inject=False
                current,version=self.read_json(key)
                current.update(state='running',_runId='newly-started-worker')
                super().write_json(key,current,expected=version)
            return super().write_json(key,value,expected)
    store=ClaimDuringCancel();identity=str(uuid4());jobs.create_job(store,identity,source())
    assert jobs.cancel_job(store,identity)['state']=='cancelling'
