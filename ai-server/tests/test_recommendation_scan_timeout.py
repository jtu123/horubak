"""A scan-only transport deadline must not change semantic or budget contracts."""
import json
import copy
import os
from pathlib import Path
import subprocess
import sys
from types import SimpleNamespace

import pytest

import recommendation_scan as scan
from recommendation_budget import usage
from full_tracking_job import JobCancelled, digest
from test_recommendation_contract import config as budget_config
from test_recommendation_scan import scan_fixture


def settings_process(values,full=False):
    public={key:os.environ[key]for key in ('SYSTEMROOT','WINDIR','TEMP','TMP','PATH')if key in os.environ}
    public.update(values)
    code="import sys,json;sys.path.insert(0,sys.argv[1]);import settings;out={'global':settings.GEMINI_TIMEOUT_MS,'scan':settings.RECOMMENDATION_SCAN_TIMEOUT_MS}"
    if full:
        code+=";import recommendation_scan as s,recommendation_model as m,recommendation_evaluation as e,highlight as h;out.update(scanClient=s.RECOMMENDATION_SCAN_TIMEOUT_MS,legacy=m.GEMINI_TIMEOUT_MS,evaluation=e.GEMINI_TIMEOUT_MS,highlight=h.GEMINI_TIMEOUT_MS)"
    code+=';print(json.dumps(out))'
    return subprocess.run([sys.executable,'-I','-B','-c',code,str(Path(scan.__file__).parent)],env=public,
                          capture_output=True,text=True,timeout=30)


def test_scan_operator_timeout_is_independent_of_global_and_existing_legacy_clients():
    result=settings_process({'GEMINI_TIMEOUT_MS':'90000','RECOMMENDATION_SCAN_TIMEOUT_MS':'180000'},full=True)
    assert result.returncode==0,result.stderr
    assert json.loads(result.stdout)=={'global':90000,'scan':180000,'scanClient':180000,'legacy':90000,'evaluation':90000,'highlight':90000}


def test_scan_count_and_generation_share_operator_timeout_and_installed_sdk_header(monkeypatch):
    from google.genai._api_client import get_timeout_in_seconds,populate_server_timeout_header
    _,store,plan,*_=scan_fixture(monkeypatch);plan['configuration']={**budget_config(),'model':'unit-only'};calls=[]
    monkeypatch.setattr(scan,'RECOMMENDATION_SCAN_TIMEOUT_MS',180000,raising=False)
    monkeypatch.setattr(scan,'gemini_settings',lambda:('unit-key-only','unit-only'))
    class Models:
        def count_tokens(self,**kwargs):calls.append('count');return SimpleNamespace(total_tokens=100)
        def generate_content(self,**kwargs):
            calls.append('generate');return SimpleNamespace(text='{"events":[]}',usage_metadata=SimpleNamespace(prompt_token_count=100,candidates_token_count=2))
    class Client:
        models=Models()
        def __enter__(self):return self
        def __exit__(self,*args):return False
    def client(**kwargs):
        options=kwargs['http_options'];assert options.timeout==180000 and options.api_version=='v1'and options.retry_options.attempts==1
        headers={};populate_server_timeout_header(headers,get_timeout_in_seconds(options.timeout))
        assert headers['X-Server-Timeout']=='180'
        return Client()
    monkeypatch.setattr(scan.genai,'Client',client)
    assert scan.request(store,plan,{'parts':[],'evidence':[]},scan.ScanResponse,'original',{'scanRange':{'start':0.,'end':20.}},4,lambda:None).events==[]
    assert calls==['count','generate']and usage(store,plan['id'])['calls']==2


@pytest.mark.parametrize('values,expected',[
    ({},60000),({'GEMINI_TIMEOUT_MS':'90000'},90000),
    ({'RECOMMENDATION_SCAN_TIMEOUT_MS':'1000'},1000),
    ({'RECOMMENDATION_SCAN_TIMEOUT_MS':'180000'},180000),
])
def test_scan_deadline_defaults_to_global_and_has_explicit_finite_bounds(values,expected):
    result=settings_process(values)
    assert result.returncode==0,result.stderr
    assert json.loads(result.stdout)['scan']==expected


@pytest.mark.parametrize('value',['999','180001','0','-1','1.5','NaN','inf','true',''])
def test_invalid_scan_deadline_fails_instead_of_ignoring_operator_input(value):
    result=settings_process({'RECOMMENDATION_SCAN_TIMEOUT_MS':value})
    assert result.returncode!=0 and ('ValueError'in result.stderr)


def test_global_timeout_maximum_is_not_raised_by_scan_configuration():
    result=settings_process({'GEMINI_TIMEOUT_MS':'180000','RECOMMENDATION_SCAN_TIMEOUT_MS':'180000'})
    assert result.returncode!=0 and 'Invalid GEMINI_TIMEOUT_MS'in result.stderr


def test_transport_deadline_does_not_relabel_or_copy_neutral_model_observations(monkeypatch):
    _,store,plan,*_=scan_fixture(monkeypatch)
    plan['configuration'].update(model='same-model',profileVersion='same-profile',thinkingLevel='low')
    original=copy.deepcopy(plan);source_sha='a'*64;fingerprint=scan.source_fingerprint(plan,source_sha)
    identity=digest({'input':fingerprint,'range':[15.,35.]});path=f'source-events/{fingerprint}/scan-{identity}.json'
    value={'range':{'start':15.,'end':35.},'events':[],'observations':[]}
    scan._save_source(store,path,identity,value,lambda:None);saved=copy.deepcopy(store.read_json(path))
    monkeypatch.setattr(scan,'RECOMMENDATION_SCAN_TIMEOUT_MS',180000)
    assert scan.source_fingerprint(plan,source_sha)==fingerprint and scan._read(store,path,identity)==value
    assert plan==original and store.read_json(path)==saved
    other=copy.deepcopy(plan);other['configuration']['model']='other-model'
    different=scan.source_fingerprint(other,source_sha)
    assert different!=fingerprint and store.read_json(path.replace(fingerprint,different))==(None,None)


def test_cancellation_after_long_response_still_prevents_save_and_keeps_unknown_reservations(monkeypatch):
    _,store,plan,locks,acquire,release=scan_fixture(monkeypatch)
    plan['configuration']={**budget_config(),'model':'unit-only','coverage':plan['configuration']['coverage'],'capabilities':['video']}
    cancelled=False;calls=[]
    monkeypatch.setattr(scan,'RECOMMENDATION_SCAN_TIMEOUT_MS',180000)
    monkeypatch.setattr(scan,'gemini_settings',lambda:('unit-key-only','unit-only'))
    class Models:
        def count_tokens(self,**kwargs):calls.append('count');return SimpleNamespace(total_tokens=100)
        def generate_content(self,**kwargs):
            nonlocal cancelled
            calls.append('generate');cancelled=True
            return SimpleNamespace(text='{"events":[]}',usage_metadata=SimpleNamespace(prompt_token_count=100,candidates_token_count=2))
    class Client:
        models=Models()
        def __enter__(self):return self
        def __exit__(self,*args):return False
    def client(**kwargs):
        assert kwargs['http_options'].timeout==180000
        return Client()
    def guard():
        if cancelled:raise JobCancelled()
    monkeypatch.setattr(scan.genai,'Client',client)
    with pytest.raises(JobCancelled):
        scan.generate_chunk(store,plan,'a'*64,0,0,plan['source']['duration'],guard,acquire,release)
    assert calls==['count','generate']and not locks['held']
    assert usage(store,plan['id'])=={'calls':2,'inputTokens':0,'outputTokens':0,'reservedUsd':.0024}
    assert not any(path.startswith('source-events/')for path in store.objects)
