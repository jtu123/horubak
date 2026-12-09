"""Reference qualifications require cited, actual canonical context AV."""
import copy
import hashlib

import pytest

import recommendation_refinement as refinement
import recommendation_scan as scan
import recommendation_temporal as temporal
from full_tracking_job import digest
from test_recommendation_e4_integration import e4_setup, model, run


def citation_model(calls,kind='video'):
    base=model(calls)
    def request(store,plan,pack,schema,instruction,extra,fps,guard,*,query=None):
        response=base(store,plan,pack,schema,instruction,extra,fps,guard,query=query)
        if schema is refinement.ContextResponse and query.role=='reference':
            target=[identity for identity in pack['evidenceRoles']['target']if identity.startswith('video-')]
            prefix={'video':'video-','audio':'audio-','speech':'speech-'}.get(kind)
            context=[identity for identity in pack['evidenceRoles']['context']if prefix and identity.startswith(prefix)]
            response.evidenceIds=target+(context[:1]if kind!='target_only'else [])
            if kind=='invented':response.evidenceIds=target+['video-not-delivered']
        return response
    return request


def test_c6_target_only_positive_context_cannot_create_reference_proof_or_pointer(monkeypatch):
    values=e4_setup(monkeypatch);calls=[]
    result=run(values,citation_model(calls,'target_only'))
    assert result['errorCode']=='MODEL_RESPONSE_INVALID'and not result['candidates']
    assert not any('/temporal-reference-'in path or '/temporal-occurrence-'in path for path in values[0].objects)


def context_setup(monkeypatch):
    values=e4_setup(monkeypatch);original=scan.collect_event_media
    def collect(store,source,ranges,config,guard):
        pack=original(store,source,ranges,config,guard)
        for ref in list(pack['evidence']):
            payload=('sound-'+ref['id']).encode();sha=hashlib.sha256(payload).hexdigest()
            identity='audio-'+digest({'source':source,'start':ref['start'],'end':ref['end'],'sha256':sha})[:24]
            sound={**ref,'id':identity,'kind':'sound'}
            speech={**ref,'id':'speech-fixture-'+ref['id'],'kind':'speech','description':'Unverified textual qualification'}
            pack['parts'].append({'id':identity,'mimeType':'audio/wav','data':payload})
            pack['evidence'].extend([sound,speech]);pack['observations'].extend([sound,speech])
        return pack
    monkeypatch.setattr(scan,'collect_event_media',collect)
    return values


@pytest.mark.parametrize('kind',['video','audio'])
def test_actual_canonical_context_video_or_audio_citation_is_valid_and_resumes_without_calls(monkeypatch,kind):
    values=context_setup(monkeypatch);calls=[];original=copy.deepcopy(values[1])
    result=run(values,citation_model(calls,kind))
    assert result['errorCode']is None and len(result['candidates'])==1 and values[1]==original
    count=len(calls);snapshot=copy.deepcopy(values[0].objects)
    assert run(values,citation_model(calls,kind))==result and len(calls)==count and values[0].objects==snapshot


@pytest.mark.parametrize('kind',['speech','invented'])
def test_text_only_or_invented_context_citation_cannot_create_positive_reference(monkeypatch,kind):
    values=context_setup(monkeypatch);result=run(values,citation_model([],kind))
    assert result['errorCode']=='MODEL_RESPONSE_INVALID'and not result['candidates']
    assert not any('/temporal-reference-'in path for path in values[0].objects)


@pytest.mark.parametrize('damage',['target_only','target_role_swap','sha','scope','invented','missing_direct'])
def test_invalid_reference_occurrence_cache_never_calls_models_or_rewrites_original_bytes(monkeypatch,damage):
    values=context_setup(monkeypatch);store,plan=values[:2]
    assert len(run(values,citation_model([]))['candidates'])==1
    path=next(path for path in store.objects if '/temporal-occurrence-'in path and '/reference/'in path)
    record,version=store.read_json(path);record=copy.deepcopy(record);saved=record['value']
    target=[identity for identity in saved['pack']['evidenceRoles']['target']if identity.startswith('video-')]
    if damage in {'target_only','target_role_swap','missing_direct'}:
        saved['response']['evidenceIds']=target
        if damage=='target_role_swap':saved['pack']['evidenceRoles']['context']+=target
    elif damage=='sha':saved['pack']['mediaProof'][0]['sha256']='0'*64
    elif damage=='scope':saved['pack']['evidence'][0]['start']+=.25
    else:saved['response']['evidenceIds']=target+['video-not-delivered']
    record['sha256']=digest(saved);store.write_json(path,record,expected=version)
    if damage=='missing_direct':store.objects.pop(path.replace('temporal-occurrence-','temporal-direct-'))
    snapshot=copy.deepcopy(store.objects)
    def forbidden(*args,**kwargs):raise AssertionError('Invalid reference cache attempted a model repair')
    result=run(values,forbidden)
    assert result['errorCode']=='MODEL_RESPONSE_INVALID'and not result['candidates']
    assert all(store.objects[path]==value for path,value in snapshot.items())


def test_canonical_context_excerpt_can_legitimately_share_target_role(monkeypatch):
    values=context_setup(monkeypatch);calls=[];run(values,citation_model(calls))
    pack=copy.deepcopy(next(row['pack']for row in calls if row['schema']is refinement.ContextResponse and row['query'].role=='reference'))
    context=next(row for row in pack['mediaProof']if row['id']in pack['evidenceRoles']['context']and row['mimeType']=='video/mp4')
    pack['evidenceRoles']['target'].append(context['id'])
    temporal._require_reference_context_av(values[1],{'evidenceIds':[context['id']]},pack,(56.,86.))


@pytest.mark.parametrize('mime_type', ['video/mp4', 'audio/wav'])
def test_target_av_cannot_masquerade_as_canonical_context_by_role_relabeling(monkeypatch, mime_type):
    values = context_setup(monkeypatch)
    calls = []
    result = run(values, citation_model(calls))
    assert result['errorCode'] is None and result['candidates']
    request = next(row for row in calls
                   if row['schema'] is refinement.ContextResponse and row['query'].role == 'reference')
    pack = copy.deepcopy(request['pack'])
    clip = request['extra']['candidateRange']
    bounds = clip['start'], clip['end']
    target = next(row for row in pack['mediaProof']
                  if row['id'] in pack['evidenceRoles']['target'] and row['mimeType'] == mime_type)

    assert refinement.media_proof(pack) == pack['mediaProof']
    actual = refinement.validate_media_proof(values[1]['source'], pack['evidence'], pack['mediaProof'], *bounds)
    assert target['id'] in actual
    assert (target['start'], target['end']) not in refinement.split_interval(*bounds)
    assert target['id'] not in pack['evidenceRoles']['context']
    pack['evidenceRoles']['context'].append(target['id'])

    with pytest.raises(ValueError, match='actual canonical context AV'):
        temporal._require_reference_context_av(values[1], {'evidenceIds': [target['id']]}, pack, bounds)


@pytest.mark.parametrize('attribute',['REFERENCE_CONTEXT_INSTRUCTION','REFERENCE_CONTEXT_POLICY_VERSION'])
def test_actual_reference_context_directive_and_citation_policy_are_in_immutable_cache_identity(monkeypatch,attribute):
    values=context_setup(monkeypatch);calls=[];result=run(values,citation_model(calls));snapshot=copy.deepcopy(values[0].objects)
    count=sum(row['schema']is refinement.ContextResponse and row['query'].role=='reference'for row in calls)
    monkeypatch.setattr(temporal,attribute,getattr(temporal,attribute)+' generic revision')
    assert run(values,citation_model(calls))==result
    assert sum(row['schema']is refinement.ContextResponse and row['query'].role=='reference'for row in calls)==count+1
    assert len([path for path in values[0].objects if '/temporal-reference-'in path])==2
    assert all(values[0].objects[path]==value for path,value in snapshot.items())
