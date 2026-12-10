import copy
import uuid

import pytest

import recommendation_job as jobs
from recommendation_config import configuration, compatible_configuration, REFINEMENT_POLICY_VERSION
from recommendation_scan import source_fingerprint
from test_recommendation_compat import current
from test_full_tracking_job import MemoryStore, source
from tracking_worker import TrackingFailure


def test_e4_operator_flag_changes_only_private_policy_and_keeps_neutral_observations_equivalent(current,monkeypatch):
    assert current['refinementPolicy']['version'] == REFINEMENT_POLICY_VERSION
    monkeypatch.setenv('RECOMMENDATION_E4_ENABLED','true');new=configuration()
    assert new['refinementPolicy']['version'] == 'fresh-local-v10'
    assert new['refinementPolicy']['ordinaryAdmissionVersion'] == 'bounded-child-av-v1'
    assert 'ordinaryAdmissionVersion' not in current['refinementPolicy']
    assert new['refinementPolicy']['citationRepairVersion'] == 'same-av-once-v1'
    assert new['refinementPolicy']['relationVersion'] == 'structured-bound-v1'
    assert {key:value for key,value in current.items() if key!='refinementPolicy'} == {key:value for key,value in new.items() if key!='refinementPolicy'}
    assert not compatible_configuration(current,new)
    plan={'source':source(300),'input':{'purpose':'prepare before reveal','signals':['visual']},'transcript':None,'tracking':None,'configuration':current}
    original=copy.deepcopy(plan)
    assert source_fingerprint(plan,'a'*64)==source_fingerprint({**plan,'configuration':new},'a'*64)
    assert plan==original


def test_e4_requires_existing_refinement_capability(current,monkeypatch):
    monkeypatch.setenv('RECOMMENDATION_E4_ENABLED','true');monkeypatch.delenv('RECOMMENDATION_REFINEMENT_ENABLED')
    with pytest.raises(TrackingFailure) as failure:configuration()
    assert failure.value.code=='RECOMMENDATION_NOT_CONFIGURED'


def test_old_pending_v2_cannot_execute_models_under_new_e4_policy(current,monkeypatch):
    store=MemoryStore();identity=str(uuid.uuid4())
    monkeypatch.setattr(jobs,'configuration',lambda:current)
    jobs.create_job(store,identity,source(60),{'purpose':'prepare before reveal','signals':['visual']})
    old=copy.deepcopy(jobs.plan_for(store,identity))
    monkeypatch.setenv('RECOMMENDATION_E4_ENABLED','true');new=configuration();monkeypatch.setattr(jobs,'configuration',lambda:new)
    def forbidden(*args,**kwargs):raise AssertionError('Old v2 reached collection or model')
    monkeypatch.setattr(jobs,'generate_chunk',forbidden)
    status=jobs.run_job(store,identity,collect=forbidden,recommend=forbidden)
    assert status['state']=='failed' and status['error']['code']=='CONFIG_CHANGED' and not status['resumeAllowed']
    assert jobs.plan_for(store,identity)==old and not any(key.endswith('/budget.json')for key in store.objects)


@pytest.mark.parametrize('previous',['fresh-local-v3','fresh-local-v4','fresh-local-v5','fresh-local-v6','fresh-local-v7','fresh-local-v8','fresh-local-v9'])
def test_old_pending_private_policy_cannot_resume_under_current_policy(current,monkeypatch,previous):
    monkeypatch.setenv('RECOMMENDATION_E4_ENABLED','true');new=configuration()
    old=copy.deepcopy(new);old['refinementPolicy']['version']=previous
    old['refinementPolicy'].pop('ordinaryAdmissionVersion')
    assert new['refinementPolicy']['version']=='fresh-local-v10'and not compatible_configuration(old,new)
    store=MemoryStore();identity=str(uuid.uuid4())
    monkeypatch.setattr(jobs,'configuration',lambda:old)
    jobs.create_job(store,identity,source(60),{'purpose':'prepare before reveal','signals':['visual']})
    original=copy.deepcopy(jobs.plan_for(store,identity))
    monkeypatch.setattr(jobs,'configuration',lambda:new)
    def forbidden(*args,**kwargs):raise AssertionError('Old policy reached collection or model')
    monkeypatch.setattr(jobs,'generate_chunk',forbidden)
    status=jobs.run_job(store,identity,collect=forbidden,recommend=forbidden)
    assert status['state']=='failed'and status['error']['code']=='CONFIG_CHANGED'and not status['resumeAllowed']
    assert jobs.plan_for(store,identity)==original and not any(key.endswith('/budget.json')for key in store.objects)


@pytest.mark.parametrize('previous',['fresh-local-v3','fresh-local-v4','fresh-local-v5','fresh-local-v6','fresh-local-v7','fresh-local-v8','fresh-local-v9'])
def test_published_private_result_and_adoption_hash_remain_exact_under_current_policy(current,monkeypatch,previous):
    from full_tracking_job import digest
    from test_recommendation_job import collect,recommend
    monkeypatch.setenv('RECOMMENDATION_E4_ENABLED','true');new=configuration()
    old=copy.deepcopy(new);old['refinementPolicy']['version']=previous
    old['refinementPolicy'].pop('ordinaryAdmissionVersion')
    store=MemoryStore();identity=str(uuid.uuid4())
    monkeypatch.setattr(jobs,'configuration',lambda:old)
    jobs.create_job(store,identity,source(60),{'purpose':'prepare before reveal','signals':['visual']})
    original=copy.deepcopy(jobs.plan_for(store,identity))
    def generated(store,plan,source_sha,index,start,end,guard,acquire,release):
        pack=collect(store,plan['source'],start,end,plan['configuration'],guard)
        return {'candidates':recommend(store,plan,pack,start,end,guard),'observations':pack['observations'],
                'evaluationMedia':[],'errorCode':None,'stopReason':None}
    monkeypatch.setattr(jobs,'generate_chunk',generated)
    assert jobs.run_job(store,identity)['state']=='completed'
    snapshot=copy.deepcopy(jobs.read_result(store,identity,1))
    envelope=copy.deepcopy(store.read_json(jobs.key(identity,'results/1.json')))
    adopted_hash=digest(snapshot['candidates'][0])
    monkeypatch.setattr(jobs,'configuration',lambda:new)
    def forbidden(*args,**kwargs):raise AssertionError('Stored result read invoked a model')
    monkeypatch.setattr(jobs,'generate_chunk',forbidden)
    assert jobs.read_result(store,identity,1)==snapshot
    assert store.read_json(jobs.key(identity,'results/1.json'))==envelope
    assert digest(jobs.read_result(store,identity,1)['candidates'][0])==adopted_hash
    assert jobs.plan_for(store,identity)==original
    assert source_fingerprint(original,'a'*64)==source_fingerprint({**original,'configuration':new},'a'*64)
