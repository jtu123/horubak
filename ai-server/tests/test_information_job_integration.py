from uuid import uuid4

import pytest
from fastapi import HTTPException

import information_control as control
from full_tracking_job import Lease
from full_tracking_store import LocalStore


def body():
    owner,project,upload,identity=map(str,(uuid4(),uuid4(),uuid4(),uuid4()))
    return {'ownerId':owner,'projectId':project,'analysisId':identity,'attemptId':str(uuid4()),
            'source':{'uploadId':upload,'filename':'source.mp4','size':100,'duration':60,'width':640,'height':360,
                      'objectKey':f'originals/{owner}/{project}/{upload}','generation':'123','checksum':'fixture'},
            'startSeconds':0.0,'endSeconds':60.0}


def result(value):
    return {'version':1,'id':value['analysisId'],'sourceUploadId':value['source']['uploadId'],
            'sourceGeneration':value['source']['generation'],'startSeconds':0,'endSeconds':60,'state':'completed',
            'coverage':[{'start':0,'end':60}],'regions':[],'failedRanges':[]}


def test_native_clip_uses_same_heavy_resource_lease(tmp_path,monkeypatch):
    store=LocalStore(tmp_path);lease=Lease(store,'other-background-job');assert lease.acquire()
    def native(value,store,previous,progress,heartbeat):heartbeat();return result(value)
    monkeypatch.setattr(control,'run_analysis',native)
    with pytest.raises(HTTPException) as error:control.analyze_request(body(),store=store)
    assert error.value.status_code==409
    assert store.read_json('locks/tracking.json')[0]['runId']==lease.run_id
    lease.release()


def test_full_job_outer_guard_is_composed_without_double_acquiring_lease(tmp_path,monkeypatch):
    store=LocalStore(tmp_path);lease=Lease(store,'information:full-job');assert lease.acquire();calls=[]
    def guard():calls.append(1);lease.heartbeat()
    def native(value,store,previous,progress,heartbeat):heartbeat();progress(result(value));heartbeat();return result(value)
    monkeypatch.setattr(control,'run_analysis',native)
    value=control.analyze_request(body(),store=store,external_guard=guard)
    assert value['state']=='completed' and len(calls)>=3
    assert store.read_json('locks/tracking.json')[0]['runId']==lease.run_id
    lease.release()
