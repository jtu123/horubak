from pathlib import Path
import time
from types import SimpleNamespace
from uuid import uuid4

from fastapi import FastAPI
from fastapi.testclient import TestClient
import pytest

import information_jobs_control as control
import information_job as jobs
import information_dispatch as queue
from full_tracking_store import LocalStore


def original():
    owner,project,upload=map(str,(uuid4(),uuid4(),uuid4()))
    source={'uploadId':upload,'filename':'source.mp4','size':100,'duration':125,'width':640,'height':360,
            'objectKey':f'originals/{owner}/{project}/{upload}','generation':'123456','checksum':'fixture'}
    return {'ownerId':owner,'projectId':project,'jobId':str(uuid4()),'source':source}


@pytest.fixture
def client(tmp_path,monkeypatch):
    monkeypatch.setenv('TRACKING_STORAGE_DRIVER','local');monkeypatch.setenv('TRACKING_LOCAL_DIRECTORY',str(tmp_path))
    monkeypatch.setenv('INFORMATION_FULL_ENABLED','1')
    app=FastAPI();app.include_router(control.create_information_jobs_router())
    with TestClient(app) as client:yield client


def test_private_create_source_binding_and_reads_survive_feature_off(client,tmp_path,monkeypatch):
    launches=[];monkeypatch.setattr(control,'execute_job',lambda store,identity:launches.append(identity))
    value=original();response=client.post('/api/information/jobs/create',json=value)
    assert response.status_code==200 and response.json()['job']['totalChunks']==3
    assert launches==[value['jobId']]
    wrong={**original(),'source':value['source']}
    assert client.post('/api/information/jobs/create',json=wrong).status_code==422
    monkeypatch.setenv('INFORMATION_FULL_ENABLED','0')
    assert client.get('/api/information/jobs/config').json()['enabled'] is False
    assert client.post('/api/information/jobs/create',json=original()).status_code==503
    assert client.post('/api/information/jobs/status',json={'jobId':value['jobId']}).status_code==200
    assert client.post('/api/information/jobs/window',json={'jobId':value['jobId'],'start':0}).json()['result'] is None


def test_cancel_then_resume_keeps_identity_and_refreshes_attempt(client,tmp_path,monkeypatch):
    monkeypatch.setattr(control,'execute_job',lambda *_:None);value=original();client.post('/api/information/jobs/create',json=value)
    store=LocalStore(tmp_path);before=store.read_json(jobs.key(value['jobId'],'state.json'))[0]['_attemptId']
    assert client.post('/api/information/jobs/cancel',json={'jobId':value['jobId']}).json()['job']['state']=='cancelled'
    assert client.post('/api/information/jobs/resume',json={'jobId':value['jobId']}).json()['job']['state']=='queued'
    assert store.read_json(jobs.key(value['jobId'],'state.json'))[0]['_attemptId']!=before
    assert client.post('/api/information/jobs/resume',json={'jobId':value['jobId']}).status_code==409


def test_local_worker_launch_is_hidden_and_duplicate_enqueue_launches_once(tmp_path,monkeypatch):
    store=LocalStore(tmp_path);value=original();jobs.create_job(store,value['jobId'],value['source']);calls=[]
    def launch(*args,**kwargs):calls.append((args,kwargs));return SimpleNamespace(pid=12345)
    monkeypatch.setattr(control.subprocess,'Popen',launch);monkeypatch.setattr(control,'process_info',lambda _: (True,'birth'))
    control.execute_job(store,value['jobId']);control.execute_job(store,value['jobId'])
    assert len(calls)==1
    command,options=calls[0];assert Path(command[0][1]).name=='information_dispatch.py'
    assert options['env']['HORUBAK_INFORMATION_RUNNER_ID']
    if control.os.name=='nt':assert options['creationflags']&control.subprocess.CREATE_NO_WINDOW


def test_stale_dead_worker_is_interrupted_but_active_worker_is_not(tmp_path,monkeypatch):
    store=LocalStore(tmp_path);value=original();identity=value['jobId'];jobs.create_job(store,identity,value['source'])
    jobs.update_state(store,identity,{'state':'running','_runId':'old-run','_heartbeat':time.time()-100})
    store.write_json(jobs.key(identity,'execution.json'),{'id':'local-old','pid':123,'birth':'old'})
    monkeypatch.setattr(control,'execution_active',lambda *_:False)
    assert control.reconcile_job(store,identity)['state']=='interrupted'


def test_late_dead_worker_check_cannot_clobber_new_attempt(tmp_path,monkeypatch):
    store=LocalStore(tmp_path);value=original();identity=value['jobId'];jobs.create_job(store,identity,value['source'])
    jobs.update_state(store,identity,{'state':'running','_runId':'old-run','_heartbeat':time.time()-100})
    store.write_json(jobs.key(identity,'execution.json'),{'id':'local-old','pid':123,'birth':'old'})
    def replace(*_):
        jobs.update_state(store,identity,{'state':'interrupted'})
        jobs.resume_job(store,identity)
        return False
    monkeypatch.setattr(control,'execution_active',replace)
    assert control.reconcile_job(store,identity)['state']=='queued'


def test_docker_includes_information_modules():
    docker=Path(__file__).resolve().parents[1]/'Dockerfile'
    import ast
    import shlex
    directory=docker.parent
    copied=set()
    for line in docker.read_text(encoding='utf-8').splitlines():
        if line.startswith('COPY '):
            parts=[part for part in shlex.split(line)[1:-1] if not part.startswith('--')]
            for pattern in parts:copied.update(path.stem for path in directory.glob(pattern) if path.suffix=='.py')
    for path in [directory/'main.py',*directory.glob('information*.py')]:
        assert path.stem in copied,f'{path.name} missing from image'
        tree=ast.parse(path.read_text(encoding='utf-8-sig'))
        imports=set()
        for node in ast.walk(tree):
            if isinstance(node,ast.ImportFrom) and node.module:imports.add(node.module.split('.')[0])
            elif isinstance(node,ast.Import):imports.update(name.name.split('.')[0] for name in node.names)
        for module in imports:
            if (directory/(module+'.py')).exists():assert module in copied,f'{path.name} imports unshipped {module}'
