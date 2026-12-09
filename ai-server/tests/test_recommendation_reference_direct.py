"""Reference core AV is provisional until full-clause context is confirmed."""
import copy

import pytest

import recommendation_refinement as refinement
import recommendation_relations as relations
import recommendation_scan as scan
import recommendation_temporal as temporal
from test_recommendation_e4_integration import e4_setup, model, run


def qualified_reference_model(calls,context_status='match',direct_status='direct'):
    base=model(calls)
    def request(store,plan,pack,schema,instruction,extra,fps,guard,*,query=None):
        if schema is relations.TemporalIntentResponse:
            return schema(status='relational',relation='before',targetAction='prepare',referenceQuery='first reveal',
                          adjacent=True,reason='Exact original clauses')
        if query and query.role=='reference':
            assert query.validate(plan['input']['purpose'])=='first reveal'
            calls.append({'schema':schema,'instruction':instruction,'extra':copy.deepcopy(extra),'pack':copy.deepcopy(pack),'query':query})
            if schema in {scan.MatchResponse,relations.ReferenceRankingResponse}:
                return schema(matches=[{'eventId':row['eventId'],'relevance':90}for row in extra['observations']
                                       if schema is relations.ReferenceRankingResponse or row['action']=='reveal'])
            if schema is refinement.ActionGateResponse:
                status='non_match'if instruction==refinement.ACTION_GATE_INSTRUCTION else direct_status
                action={'eventStartSeconds':70.,'eventEndSeconds':72.,'observation':'Observed successful reveal',
                        'evidenceIds':[row['id']for row in pack['evidence']if row['id'].startswith('video-')]}if status=='direct'else None
                return schema(status=status,action=action,reason='Short core action; historical qualification needs context')
            assert schema is refinement.ContextResponse
            return schema(status=context_status,title='first reveal'if context_status=='match'else None,
                          evidenceIds=([identity for identity in pack['evidenceRoles']['target']if identity.startswith('video-')]
                                       +[identity for identity in pack['evidenceRoles']['context']if identity.startswith(('video-','audio-'))][:1])if context_status=='match'else [],
                          reason='Actual full-clause qualification decision')
        return base(store,plan,pack,schema,instruction,extra,fps,guard,query=query)
    return request


@pytest.mark.parametrize('context_status',['match','non_match','unknown'])
def test_observed_core_action_reaches_full_qualified_context_but_only_context_match_can_create_proof(monkeypatch,context_status):
    values=e4_setup(monkeypatch,purpose='prepare before first reveal');calls=[];original=copy.deepcopy(values[1])
    result=run(values,qualified_reference_model(calls,context_status))
    contexts=[row for row in calls if row['schema']is refinement.ContextResponse and row['query'].role=='reference']
    assert len(contexts)==1 and contexts[0]['query'].clause=='first reveal'
    assert contexts[0]['instruction']==temporal.REFERENCE_CONTEXT_INSTRUCTION and contexts[0]['extra']['actionRange']=={'start':70.,'end':72.}
    assert values[1]==original
    pointers=[path for path in values[0].objects if '/temporal-reference-'in path]
    proofs=[values[0].read_json(path)[0]['value']['proof']for path in values[0].objects if '/temporal-occurrence-'in path]
    relation_calls=[row for row in calls if row['schema']is relations.TemporalContextResponse]
    if context_status=='match':
        assert len(result['candidates'])==len(pointers)==1 and any(proofs)and relation_calls
    else:
        assert not result['candidates']and not pointers and not any(proofs)and not relation_calls
        assert result['errorCode']=='MODEL_RESPONSE_INVALID'
    if context_status!='unknown':
        count=len(calls);snapshot=copy.deepcopy(values[0].objects)
        assert run(values,qualified_reference_model(calls,context_status))==result
        assert len(calls)==count and values[0].objects==snapshot


@pytest.mark.parametrize('status',['non_match','unknown'])
def test_reference_core_failure_or_unobserved_physical_result_cannot_be_promoted_by_context(monkeypatch,status):
    values=e4_setup(monkeypatch,purpose='prepare before first reveal');calls=[]
    result=run(values,qualified_reference_model(calls,context_status='match',direct_status=status))
    assert result['errorCode']=='MODEL_RESPONSE_INVALID'and not result['candidates']
    assert not any(row['schema']in {refinement.ContextResponse,relations.TemporalContextResponse}for row in calls)
    assert not any('/temporal-reference-'in path or '/temporal-occurrence-'in path for path in values[0].objects)


@pytest.mark.parametrize('role,schema',[
    ('reference',refinement.ActionGateResponse),('action',refinement.ActionGateResponse),
    ('intent',refinement.ActionGateResponse),('action',refinement.ContextResponse),('reference',scan.MatchResponse),
    ('reference',relations.ReferenceRankingResponse),('reference',refinement.ContextResponse),
    ('reference',relations.TemporalContextResponse),('forged',refinement.ActionGateResponse),
])
def test_only_typed_reference_schema_overrides_instruction_and_every_payload_object_is_unchanged(role,schema):
    from types import SimpleNamespace
    purpose='prepare before first reveal'
    intent=relations.TemporalIntentResponse(status='relational',relation='before',targetAction='prepare',referenceQuery='first reveal',adjacent=True,reason='Original clauses')
    scope=relations.QueryScope.from_intent(purpose,intent,role)if role!='forged'else SimpleNamespace(role='reference')
    plan={'input':{'purpose':purpose}};pack={'parts':[],'evidence':[]};extra={'source':'unchanged'}
    originals=copy.deepcopy((plan,pack,extra));captured=[];marker=object()
    def request(*args,**kwargs):captured.append((args,kwargs));return marker
    guard=lambda:None
    assert temporal._scoped(request,scope)(None,plan,pack,schema,'original instruction',extra,3,guard)is marker
    args,kwargs=captured[0]
    assert args[1]is plan and args[2]is pack and args[3]is schema and args[5]is extra and args[7]is guard
    assert kwargs=={'query':scope}and (plan,pack,extra)==originals
    expected='original instruction'
    if role=='reference'and schema is refinement.ActionGateResponse:expected=temporal.REFERENCE_DIRECT_INSTRUCTION
    if role=='reference'and schema is refinement.ContextResponse:expected=temporal.REFERENCE_CONTEXT_INSTRUCTION
    assert args[4]==expected


def test_actual_reference_direct_instruction_is_in_cache_identity_and_old_cache_is_immutable(monkeypatch):
    values=e4_setup(monkeypatch,purpose='prepare before first reveal');calls=[]
    result=run(values,qualified_reference_model(calls));original=copy.deepcopy(values[0].objects)
    before=sum(row['schema']is refinement.ActionGateResponse and row['query'].role=='reference'for row in calls)
    monkeypatch.setattr(temporal,'REFERENCE_DIRECT_INSTRUCTION',temporal.REFERENCE_DIRECT_INSTRUCTION+' Additional generic role clarification.')
    again=run(values,qualified_reference_model(calls))
    after=sum(row['schema']is refinement.ActionGateResponse and row['query'].role=='reference'for row in calls)
    assert again==result and before==1 and after==2
    assert len([path for path in values[0].objects if '/temporal-reference-'in path])==2
    assert all(values[0].objects[path]==value for path,value in original.items())
