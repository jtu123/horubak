"""The real scan gateway composes repair, reference AV, and temporal proof."""
import copy
import hashlib

import pytest

import recommendation_scan as scan
import recommendation_refinement as refinement
import recommendation_relations as relations
from full_tracking_job import digest
from test_recommendation_refinement import setup
from test_recommendation_scan import observation_payload
from tracking_worker import TrackingFailure


def e4_setup(monkeypatch, duration=300, selected=None, purpose='prepare before reveal'):
    store, plan, locks, acquire, release = setup(monkeypatch, duration, selected)
    plan['input'].update(purpose=purpose, focus='MUST-NOT-LEAK-INTO-CLAUSES')
    plan['configuration']['refinementPolicy'].update(version=scan.E4_POLICY_VERSION, actionGateVersion='direct-action-v1',
        citationRepairVersion='same-av-once-v1', relationVersion='structured-bound-v1',
        ordinaryAdmissionVersion='bounded-child-av-v1')
    plan['configuration']['evaluation'] = {'enabled': True}
    return store, plan, locks, acquire, release


def model(calls, target=(60., 65.), reference=(70., 72.), *, derive=False, repair=False, relation_status='match'):
    first_local = None
    repaired = False
    def request(store, plan, pack, schema, instruction, extra, fps, guard, *, query=None):
        nonlocal first_local, repaired
        calls.append({'schema': schema, 'extra': copy.deepcopy(extra), 'query': query, 'pack': copy.deepcopy(pack), 'instruction': instruction})
        if query:
            assert query.validate(plan['input']['purpose']) == ('reveal' if query.role == 'reference' else 'prepare')
        def row(interval, action):
            value = observation_payload(pack, *interval)
            value['action'] = action
            return value
        if schema is scan.ScanResponse:
            left, right = extra['scanRange'].values()
            return schema(events=[row(reference, 'reveal')] if left <= reference[0] < reference[1] <= right else [])
        if schema is relations.TemporalIntentResponse:
            assert not pack['parts'] and not query
            return schema(status='relational', relation='after' if 'after' in plan['input']['purpose'] else 'before',
                targetAction='prepare', referenceQuery='reveal', adjacent=True, reason='원문 구절')
        if schema is relations.ReferenceRankingResponse:
            assert query is not None and query.role=='reference'
            return schema(matches=[{'eventId':event['eventId'],'relevance':90 if event['action']=='reveal'else 0}
                                   for event in extra['observations']])
        if schema is scan.MatchResponse:
            assert query is not None
            action = 'reveal' if query.role == 'reference' else 'prepare'
            return schema(matches=[{'eventId': event['eventId'], 'relevance': 90} for event in extra['observations'] if event['action'] == action])
        if schema is refinement.LocalDiscoveryResponse:
            assert query is None and set(extra) <= {'scanRange', 'citationCorrection'}
            assert plan['input']['purpose'] not in str(extra)
            left, right = extra['scanRange'].values()
            if first_local is None:
                first_local = (left, right)
            rows = [row(reference, 'reveal')] if left <= reference[0] < reference[1] <= right else []
            if left <= target[0] < target[1] <= right and (not derive or (left, right) != first_local):
                rows.append(row(target, 'prepare'))
            if repair and (left, right) == first_local and not repaired:
                if 'citationCorrection' not in extra:
                    assert rows
                    rows[0]['evidenceIds'] = [ref['id'] for ref in pack['evidence'] if ref['id'].startswith('audio-')][:1]
                else:
                    repaired = True
                    assert '동일한 실제 입력' in instruction
            return schema(status='observed', events=rows, reason='실제 중립 관찰')
        if schema is refinement.ActionGateResponse:
            assert query is not None and set(extra) == {'anchorRange', 'sourceRange'}
            return schema(status='direct', action={'eventStartSeconds': extra['anchorRange']['start'],
                'eventEndSeconds': extra['anchorRange']['end'], 'observation': '실제 ' + query.clause,
                'evidenceIds': [ref['id'] for ref in pack['evidence'] if ref['id'].startswith('video-')]}, reason='직접 확인')
        if schema is refinement.ContextResponse:
            assert query is not None and 'observation' not in extra
            context_ids=([identity for identity in pack['evidenceRoles']['context']if identity.startswith(('video-','audio-'))][:1]
                         if query.role=='reference'else [])
            return schema(status='match', title=query.clause, reason='같은 실제 행동의 신원 확인',
                evidenceIds=[identity for identity in pack['evidenceRoles']['target'] if identity.startswith('video-')]+context_ids)
        assert schema is relations.TemporalContextResponse and query is None
        assert extra['relation'] in {'before', 'after'}
        assert 'observation' not in extra and 'title' not in extra['reference']
        return schema(status=relation_status, title='원본의 같은 인접 시퀀스' if relation_status == 'match' else None,
            reason='실제 타깃과 기준 사이 영상 확인', referenceId=extra['reference']['id'],
            referenceEvidenceIds=extra['reference']['evidenceIds'],
            evidenceIds=[ref['id'] for ref in pack['evidence'] if ref['id'].startswith('video-')],
            sameSequence=relation_status == 'match', causalLink=relation_status == 'match')
    return request


def run(values, request, *, index=0, start=0, end=300):
    store, plan, _, acquire, release = values
    return scan.generate_chunk(store, plan, 'a' * 64, index, start, end, lambda: None, acquire, release, request)


def test_actual_reference_and_core_target_are_verified_before_full_relation_and_resume_reuses_caches(monkeypatch):
    values=e4_setup(monkeypatch)
    original=copy.deepcopy(values[1]);calls=[]
    result=run(values,model(calls))
    assert result['errorCode'] is None and len(result['candidates']) == 1
    assert result['candidates'][0]['startSeconds'] <= 60 and result['candidates'][0]['endSeconds'] >= 72
    assert result['evaluationMedia'] and not values[2]['held'] and values[1] == original
    assert sum(row['schema'] is refinement.LocalDiscoveryResponse for row in calls) == 1
    assert all(row['query'].clause in {'prepare','reveal'} for row in calls if row['schema'] is refinement.ActionGateResponse)
    count=len(calls);again=run(values,model(calls))
    assert again == result and len(calls) == count


def test_reference_automatically_opens_one_real_before_window_when_initial_observations_miss_target(monkeypatch):
    values=e4_setup(monkeypatch);calls=[]
    result=run(values,model(calls,derive=True))
    assert result['errorCode'] is None and len(result['candidates']) == 1
    local=[row['extra']['scanRange'] for row in calls if row['schema'] is refinement.LocalDiscoveryResponse]
    assert local == [{'start':56.,'end':86.},{'start':40.,'end':70.}]


def test_late_action_cannot_be_accepted_as_before_reference_even_when_model_would_match(monkeypatch):
    values=e4_setup(monkeypatch);calls=[]
    result=run(values,model(calls,target=(248.,250.),reference=(178.,180.)))
    assert result['candidates'] == []
    assert not any(row['schema'] is relations.TemporalContextResponse for row in calls)


@pytest.mark.parametrize('status',['unknown','non_match'])
def test_unknown_or_negative_relation_is_never_a_positive_candidate(monkeypatch,status):
    values=e4_setup(monkeypatch);result=run(values,model([],relation_status=status))
    assert result['candidates'] == []
    assert (result['errorCode'] == 'MODEL_RESPONSE_INVALID') if status == 'unknown' else result['errorCode'] is None


@pytest.mark.parametrize('target,reference,index,start,end,purpose',[
    ((294.,296.),(301.,303.),1,300,600,'prepare before reveal'),
    ((305.,307.),(298.,299.),0,0,300,'prepare after reveal')])
def test_both_outer_boundaries_keep_the_reference_owned_child_in_its_processing_unit(monkeypatch,target,reference,index,start,end,purpose):
    values=e4_setup(monkeypatch,600,purpose=purpose);calls=[]
    result=run(values,model(calls,target,reference,derive=True),index=index,start=start,end=end)
    assert result['errorCode'] is None and len(result['candidates']) == 1
    assert result['candidates'][0]['startSeconds'] <= min(target[0],reference[0])
    assert result['candidates'][0]['endSeconds'] >= max(target[1],reference[1])


def test_selected_fractional_bounds_apply_to_all_actual_reference_target_and_context_inputs(monkeypatch):
    selected={'startSeconds':150.00005,'endSeconds':200.00005}
    values=e4_setup(monkeypatch,262.757007,selected);calls=[]
    result=run(values,model(calls,(163.,167.),(178.,180.)),start=selected['startSeconds'],end=selected['endSeconds'])
    assert result['errorCode'] is None and len(result['candidates']) == 1
    for row in calls:
        for ref in row['pack']['evidence']:
            assert selected['startSeconds'] <= ref['start'] < ref['end'] <= selected['endSeconds']


def test_audio_only_actual_local_reply_gets_one_purpose_blind_same_av_correction(monkeypatch):
    values=e4_setup(monkeypatch); original_collect=scan.collect_event_media
    def audio_collect(store,source,ranges,config,guard):
        pack=original_collect(store,source,ranges,config,guard)
        for ref in list(pack['evidence']):
            payload=('audio'+ref['id']).encode(); identity='audio-'+digest({'source':source,'start':ref['start'],'end':ref['end'],'sha256':hashlib.sha256(payload).hexdigest()})[:24]
            sound={**ref,'id':identity,'kind':'sound'}
            pack['evidence'].append(sound);pack['observations'].append(sound);pack['parts'].append({'id':identity,'mimeType':'audio/wav','data':payload})
        return pack
    monkeypatch.setattr(scan,'collect_event_media',audio_collect);calls=[]
    result=run(values,model(calls,repair=True))
    assert result['errorCode'] is None and len(result['candidates']) == 1
    retries=[row for row in calls if 'citationCorrection' in row['extra']]
    assert len(retries) == 1 and retries[0]['query'] is None
    originals=[row for row in calls if row['schema'] is refinement.LocalDiscoveryResponse and 'citationCorrection' not in row['extra']]
    assert retries[0]['pack'] == originals[0]['pack']
    assert any('/citation-recovery/' in path for path in values[0].objects)


def test_unvisited_reference_is_incomplete_then_valid_global_reference_reuses_without_another_reference_call(monkeypatch):
    values=e4_setup(monkeypatch,600);calls=[]
    request=model(calls,target=(305.,309.),reference=(320.,322.))
    first=run(values,request,index=0,start=0,end=300)
    assert first['errorCode']=='MODEL_RESPONSE_INVALID' and not first['candidates']
    assert not any('/temporal-reference-'in path for path in values[0].objects)
    second=run(values,request,index=1,start=300,end=600)
    assert second['errorCode'] is None and len(second['candidates'])==1
    count=sum(row['schema'] is refinement.ActionGateResponse and row['query'].role=='reference'for row in calls)
    resumed=run(values,request,index=0,start=0,end=300)
    assert resumed['errorCode'] is None and len(resumed['candidates'])==1
    assert sum(row['schema'] is refinement.ActionGateResponse and row['query'].role=='reference'for row in calls)==count


def test_all_initial_nonmatches_still_visit_one_adjacent_window_and_find_a_new_target(monkeypatch):
    values=e4_setup(monkeypatch);calls=[];base=model(calls)
    def request(store,plan,pack,schema,instruction,extra,fps,guard,*,query=None):
        response=base(store,plan,pack,schema,instruction,extra,fps,guard,query=query)
        if schema is refinement.LocalDiscoveryResponse and extra['scanRange']['start']==40.:
            for item in response.events:
                if item.action=='prepare':item.eventStartSeconds=50.;item.eventEndSeconds=55.
        if schema is refinement.ActionGateResponse and query.role=='action'and extra['anchorRange']['start']==60.:
            return schema(status='non_match',reason='해당 동작이 아님')
        return response
    result=run(values,request)
    assert result['errorCode'] is None and len(result['candidates'])==1
    assert any(row['schema'] is refinement.LocalDiscoveryResponse and row['extra']['scanRange']=={'start':40.,'end':70.}for row in calls)


def test_late_relation_budget_stop_preserves_the_already_verified_candidate(monkeypatch):
    values=e4_setup(monkeypatch);calls=[];base=model(calls);relations_seen=0
    def request(store,plan,pack,schema,instruction,extra,fps,guard,*,query=None):
        nonlocal relations_seen
        if schema is relations.TemporalContextResponse:
            relations_seen+=1
            if relations_seen==2:raise TrackingFailure('GENERATION_BUDGET_EXHAUSTED','시험예산상한')
        response=base(store,plan,pack,schema,instruction,extra,fps,guard,query=query)
        if schema is refinement.LocalDiscoveryResponse:
            row=observation_payload(pack,66.,68.);row['action']='prepare';response.events.append(refinement.LocalObservation.model_validate(row))
        return response
    result=run(values,request)
    assert result['stopReason']=='GENERATION_BUDGET_EXHAUSTED' and result['errorCode']==result['stopReason']
    assert len(result['candidates'])==1 and result['evaluationMedia']


def test_ordinary_purpose_keeps_original_stage_payload_and_has_no_intent_model_call(monkeypatch):
    from test_recommendation_refinement import program
    values=e4_setup(monkeypatch,purpose='일반 동작');calls=[]
    result=run(values,program(calls,[(70.,72.)],[(60.,65.)]))
    assert result['errorCode'] is None and len(result['candidates'])==1
    assert not any(row['schema'] in {relations.TemporalIntentResponse,relations.TemporalContextResponse}for row in calls)


def test_eight_local_windows_are_shared_with_references_derived_and_cache_hits():
    from recommendation_temporal import WindowBudget
    quota=WindowBudget()
    assert all(quota.visit(float(index),float(index+20))for index in range(8))
    assert not quota.visit(9.,29.) and quota.visit(0.,20.) and len(quota.ranges)==8


def test_successful_relation_does_not_complete_an_unobserved_outer_scan_range(monkeypatch):
    values=e4_setup(monkeypatch);base=model([])
    def request(store,plan,pack,schema,instruction,extra,fps,guard,**kwargs):
        if schema is scan.ScanResponse and extra['scanRange']['start']==0:
            raise TrackingFailure('PROVIDER_RETRYABLE','실제 외부 호출 없는 실패')
        return base(store,plan,pack,schema,instruction,extra,fps,guard,**kwargs)
    result=run(values,request)
    assert len(result['candidates'])==1 and result['errorCode']=='PROVIDER_RETRYABLE'


@pytest.mark.parametrize('kind',['intent','quoted_intent','reference_match','reference_rank','action_gate','reference_context','relation_context'])
def test_new_stages_use_the_single_budgeted_sdk_gateway_and_same_count_generation_schema(monkeypatch,kind):
    import json
    from types import SimpleNamespace
    from recommendation_budget import usage
    from test_recommendation_contract import config as budget_config
    purpose='"before" 단어를 발화하는 장면'if kind=='quoted_intent'else'prepare before reveal'
    values=e4_setup(monkeypatch,purpose=purpose);store,plan=values[:2]
    plan['configuration']={**budget_config(),'model':'unit-model'}
    original=copy.deepcopy(plan)
    intent=relations.TemporalIntentResponse(status='relational',relation='before',targetAction='prepare',referenceQuery='reveal',adjacent=True,reason='원문')
    scope=None;extra={};pack={'parts':[],'evidence':[]}
    if kind in {'intent','quoted_intent'}:
        schema=relations.TemporalIntentResponse
        response=(intent.model_dump()if kind=='intent'else
                  relations.TemporalIntentResponse(status='ordinary',literalQuote='before',reason='단어 인용').model_dump())
    elif kind=='reference_match':
        schema=scan.MatchResponse;scope=relations.QueryScope.from_intent(plan['input']['purpose'],intent,'reference')
        extra={'observations':[]};response={'matches':[]}
    elif kind=='reference_rank':
        schema=relations.ReferenceRankingResponse;scope=relations.QueryScope.from_intent(plan['input']['purpose'],intent,'reference')
        extra={'observations':[{'eventId':'event-a'},{'eventId':'event-b'}]}
        response={'matches':[{'eventId':'event-a','relevance':0},{'eventId':'event-b','relevance':30}]}
    elif kind=='action_gate':
        schema=refinement.ActionGateResponse;scope=relations.QueryScope.from_intent(plan['input']['purpose'],intent,'action')
        extra={'anchorRange':{'start':60.,'end':65.},'sourceRange':{'start':59.,'end':66.}}
        pack={'parts':[{'id':'video-unit','mimeType':'video/mp4','data':b'unit'}],
              'evidence':[{'id':'video-unit','kind':'scene','start':59.,'end':66.,'description':'unit'}]}
        response={'status':'non_match','action':None,'reason':'없음'}
    elif kind=='reference_context':
        schema=refinement.ContextResponse;scope=relations.QueryScope.from_intent(plan['input']['purpose'],intent,'reference')
        extra={'candidateRange':{'start':50.,'end':80.},'actionId':'action-unit','actionRange':{'start':60.,'end':65.},'evidenceRoles':{'target':[],'context':[]}}
        response={'status':'non_match','title':None,'reason':'없음','evidenceIds':[]}
    else:
        schema=relations.TemporalContextResponse
        extra={'candidateRange':{'start':50.,'end':80.},'actionId':'action-unit','actionRange':{'start':60.,'end':65.},
               'reference':{'id':'ref-unit','start':70.,'end':72.,'evidenceIds':['video-reference']},
               'relation':'before','intentDigest':'a'*64,'evidenceRoles':{'target':[],'reference':[],'context':[]}}
        response={'status':'unknown','title':None,'reason':'미확인','evidenceIds':[],'referenceId':None,'referenceEvidenceIds':[],'sameSequence':False,'causalLink':False}
    captured={}
    class Models:
        def count_tokens(self,*,model,contents):
            captured['contents']=contents[2:];captured['schema']=json.loads(contents[1].text)
            payload=json.loads(contents[2].text)
            assert payload['purpose']==(scope.clause if scope else plan['input']['purpose'])
            if scope or kind in {'intent','quoted_intent'}:assert 'focus'not in payload
            if kind=='intent':
                assert captured['schema']['properties']['literalQuote']['type']=='null'
                assert 'anyOf'not in captured['schema']['properties']['literalQuote']
            if kind=='quoted_intent':
                assert {row['type']for row in captured['schema']['properties']['literalQuote']['anyOf']}=={'string','null'}
            if kind=='reference_rank':
                assert captured['schema']['properties']['matches']['minItems']==captured['schema']['properties']['matches']['maxItems']==2
                assert captured['schema']['$defs']['ReferenceRankedEvent']['properties']['eventId']['enum']==['event-a','event-b']
            if scope:
                assert payload['queryScope']=={'role':scope.role,'intentDigest':scope.intentDigest}
                assert plan['input']['purpose'] not in json.dumps(payload)
            return SimpleNamespace(total_tokens=100)
        def generate_content(self,*,model,contents,config):
            assert contents==captured['contents'] and config.response_json_schema==captured['schema']
            return SimpleNamespace(text=json.dumps(response),usage_metadata=SimpleNamespace(prompt_token_count=100,candidates_token_count=20))
    class Client:
        models=Models()
        def __enter__(self):return self
        def __exit__(self,*args):return False
    monkeypatch.setattr(scan,'gemini_settings',lambda:('unit-key-only','unit-model'))
    monkeypatch.setattr(scan.genai,'Client',lambda **kwargs:Client())
    parsed=scan.request(store,plan,pack,schema,'unit instruction',extra,3,lambda:None,query=scope)
    assert isinstance(parsed,schema) and usage(store,plan['id'])['calls']==2 and plan==original
    if kind=='quoted_intent':assert relations.validate_intent(plan['input']['purpose'],parsed).status=='ordinary'


def test_forged_scoped_clause_is_rejected_before_any_sdk_or_budget(monkeypatch):
    from dataclasses import replace
    values=e4_setup(monkeypatch);store,plan=values[:2]
    intent=relations.TemporalIntentResponse(status='relational',relation='before',targetAction='prepare',referenceQuery='reveal',adjacent=True,reason='원문')
    scope=replace(relations.QueryScope.from_intent(plan['input']['purpose'],intent,'action'),clause='invented')
    def forbidden():raise AssertionError('Invalid query reached provider settings')
    monkeypatch.setattr(scan,'gemini_settings',forbidden)
    with pytest.raises(ValueError,match='grounded'):
        scan.request(store,plan,{'parts':[],'evidence':[]},scan.MatchResponse,'unit',{'observations':[]},0,lambda:None,query=scope)
    assert not any(path.endswith('/budget.json')for path in store.objects)


@pytest.mark.parametrize('code',['INPUT_TOKEN_LIMIT','CONFIG_CHANGED','PROVIDER_REJECTED'])
def test_fatal_gateway_limits_propagate_without_visiting_more_temporal_stages(monkeypatch,code):
    values=e4_setup(monkeypatch);calls=[];base=model(calls)
    def request(store,plan,pack,schema,instruction,extra,fps,guard,**kwargs):
        if schema is relations.TemporalIntentResponse:raise TrackingFailure(code,'중단')
        return base(store,plan,pack,schema,instruction,extra,fps,guard,**kwargs)
    with pytest.raises(TrackingFailure)as failure:run(values,request)
    assert failure.value.code==code
    assert not any(row['schema'] is refinement.LocalDiscoveryResponse for row in calls)


@pytest.mark.parametrize('parsed_status',['unknown','ordinary'])
@pytest.mark.parametrize('oversized',[False,True])
def test_unknown_intent_keeps_raw_and_validator_reason_once_without_changing_failure_or_budget(monkeypatch,parsed_status,oversized):
    import json
    import recommendation_temporal as temporal
    from recommendation_budget import usage
    from recommendation_diagnostics import MAX_RAW_BYTES

    values=e4_setup(monkeypatch);store,plan,locks,acquire,release=values
    original=copy.deepcopy(plan)
    budget_path=f'recommendation-jobs/{plan["id"]}/budget.json'
    budget={'calls':2,'reservedUsd':.036,'inputTokens':202,'outputTokens':80}
    store.write_json(budget_path,budget)
    budget_before=copy.deepcopy(store.read_json(budget_path))
    secret='private-intent-diagnostic-fixture-12345'
    monkeypatch.setenv('GEMINI_API_KEY',secret)
    response=relations.TemporalIntentResponse(status=parsed_status,reason='Original model reason '+secret)
    raw=json.dumps(response.model_dump(),ensure_ascii=False)+(' '*(MAX_RAW_BYTES+1)if oversized else '')
    object.__setattr__(response,'_diagnostic_raw_response',raw)
    expected_reason=relations.validate_intent(plan['input']['purpose'],response).reason.replace(secret,'[redacted]')
    diagnostic_writes=[];write=store.write_json
    def observe_write(key,value,expected=None):
        version=write(key,value,expected)
        if '/diagnostics/'in key:diagnostic_writes.append((key,version))
        return version
    monkeypatch.setattr(store,'write_json',observe_write)
    calls=[]
    def request(actual_store,actual_plan,pack,schema,instruction,extra,fps,guard):
        calls.append(schema)
        assert actual_store is store and actual_plan is plan
        assert schema is relations.TemporalIntentResponse and instruction==relations.INTENT_INSTRUCTION
        assert pack=={'parts':[],'evidence':[]}and extra=={}and fps==0
        return response
    result=temporal.generate_relative(store,plan,'a'*64,0,[],[],'b'*64,'c'*64,
        lambda:None,acquire,release,request,scan._UNPREPARED_AUDIO)
    assert result=={'candidates':[],'observations':[],'evaluationMedia':[],
                   'stopReason':None,'errorCode':'MODEL_RESPONSE_INVALID'}
    assert calls==[relations.TemporalIntentResponse]and not locks['collections']
    assert plan==original and store.read_json(budget_path)==budget_before
    assert usage(store,plan['id'])==budget
    paths=[key for key in store.objects if '/diagnostics/'in key]
    assert paths==[f'recommendation-jobs/{plan["id"]}/diagnostics/0002.json']
    # The outer catch tries the same slot, whose first immutable record survives.
    assert len(diagnostic_writes)==1
    record,_=store.read_json(paths[0]);diagnostic=record['diagnostic']
    assert record['sha256']==digest(diagnostic)and diagnostic['stage']=='temporal.intent'
    assert diagnostic['errors'][0]['code']=='MODEL_RESPONSE_INVALID'
    assert json.loads(diagnostic['context'])=={'parsedStatus':parsed_status,'validatedReason':expected_reason}
    assert diagnostic['rawResponseSha256']==hashlib.sha256(raw.encode()).hexdigest()
    assert secret not in json.dumps(record,ensure_ascii=False)
    assert len(diagnostic['context'].encode())<=2048
    assert len(diagnostic['rawResponse'].encode())<=MAX_RAW_BYTES
    if oversized:
        assert diagnostic['rawResponseTruncated']and diagnostic['rawResponse']=='[oversized response omitted]'
    else:
        assert not diagnostic['rawResponseTruncated']
        parsed=json.loads(diagnostic['rawResponse'])
        assert parsed['status']==parsed_status and parsed['reason']=='Original model reason [redacted]'


@pytest.mark.parametrize('shift,expected',[('1',['a','c']),('0.999999',['a','c']),('1.000001',['a','b'])])
def test_reference_window_diversity_has_an_exact_point_nine_boundary(shift,expected):
    from decimal import Decimal
    from types import SimpleNamespace
    import recommendation_temporal as temporal
    # Integer-sized fixture windows isolate the exact ratio from float rounding.
    windows={0:(Decimal(0),Decimal(19)),1:(Decimal(shift),Decimal(shift)+19),2:(Decimal(100),Decimal(119))}
    engine=SimpleNamespace(candidate_bounds=lambda start,end,duration,selected:windows[start])
    ranked=[{'eventId':name,'eventStartSeconds':i,'eventEndSeconds':i+1,'presentation':'continuous'}
            for i,name in enumerate(['a','b','c'])]
    original=copy.deepcopy(ranked);plan={'source':{'duration':300},'input':{}}
    chosen=temporal._select_reference_seeds(engine,plan,ranked)
    assert [seed['eventId']for seed in chosen]==expected and ranked==original
    assert all(seed is ranked[['a','b','c'].index(seed['eventId'])]for seed in chosen)


@pytest.mark.parametrize('selected,intervals,expected',[
    (None,[(0.,1.),(299.,300.)],[(0.,30.),(270.,300.)]),
    ({'startSeconds':150.00005,'endSeconds':200.00005},[(150.1,151.),(199.,199.5)],
     [(150.00005,180.00005),(170.00005,200.00005)]),
])
def test_reference_window_selection_uses_canonical_source_and_selected_range_clipping(selected,intervals,expected):
    from types import SimpleNamespace
    import recommendation_temporal as temporal
    calls=[];plan={'source':{'duration':300},'input':{}}
    if selected:plan['input']['analysisRange']=selected
    def bounds(start,end,duration,analysis_range):
        result=scan.candidate_bounds(start,end,duration,analysis_range)
        calls.append((start,end,duration,analysis_range,result));return result
    ranked=[{'eventId':str(i),'eventStartSeconds':start,'eventEndSeconds':end,'presentation':'continuous'}
            for i,(start,end)in enumerate(intervals)]
    original=copy.deepcopy((plan,ranked))
    assert temporal._select_reference_seeds(SimpleNamespace(candidate_bounds=bounds),plan,ranked)==ranked
    assert [row[-1]for row in calls]==expected and (plan,ranked)==original
    assert all(row[2]==300 and row[3]is selected for row in calls)


def test_reference_window_diversity_keeps_continuous_filter_and_two_window_limit():
    import recommendation_temporal as temporal
    plan={'source':{'duration':300},'input':{}}
    ranked=[{'eventId':str(i),'eventStartSeconds':start,'eventEndSeconds':start+1,'presentation':presentation}
            for i,(start,presentation)in enumerate([(10,'repeat'),(20,'uncertain'),(50,'continuous'),(150,'continuous'),(250,'continuous')])]
    original=copy.deepcopy(ranked)
    assert [row['eventId']for row in temporal._select_reference_seeds(scan,plan,ranked)]==['2','3']
    assert ranked==original


def test_actual_overlapping_reference_hints_do_not_hide_rank_three_real_window_or_merge_local_children(monkeypatch):
    values=e4_setup(monkeypatch,duration=262.757007);store,plan=values[:2];calls=[]
    original=copy.deepcopy(plan);base=model(calls,target=(170.,176.),reference=(178.,181.))
    def observed(pack,start,end,action):
        row=observation_payload(pack,start,end);row['action']=action;return row
    def request(store,plan,pack,schema,instruction,extra,fps,guard,*,query=None):
        if schema is scan.ScanResponse:
            left=extra['scanRange']['start'];events=[]
            # Actual C2 seed geometry; these are untrusted fake proposals only.
            interval={60.:(77.2,79.7),75.:(77.,80.5),165.:(178.,181.)}.get(left)
            if interval:events=[observed(pack,*interval,'reveal')]
            return schema(events=events)
        if schema is refinement.LocalDiscoveryResponse:
            left,right=extra['scanRange'].values()
            if right<100:
                calls.append({'schema':schema,'extra':copy.deepcopy(extra),'query':query})
                return schema(status='observed',events=[observed(pack,75.45,77.45,'unrelated actual motion')],reason='No reference')
            result=base(store,plan,pack,schema,instruction,extra,fps,guard,query=query)
            result.events.append(refinement.LocalObservation.model_validate(observed(pack,182.,184.,'separate observed motion')))
            return result
        if schema in {scan.MatchResponse,relations.ReferenceRankingResponse}and query.role=='reference':
            calls.append({'schema':schema,'extra':copy.deepcopy(extra),'query':query})
            return schema(matches=[{'eventId':row['eventId'],'relevance':95 if row['eventStartSeconds']<100 else 55}
                                   for row in extra['observations']if row['action']=='reveal'])
        if schema is refinement.ActionGateResponse and query.role=='reference'and extra['anchorRange']['start']<100:
            calls.append({'schema':schema,'extra':copy.deepcopy(extra),'query':query})
            return schema(status='non_match',reason='Observed motion is not the reference')
        return base(store,plan,pack,schema,instruction,extra,fps,guard,query=query)
    result=run(values,request,end=262.757007)
    assert result['errorCode']is None and len(result['candidates'])==1
    windows=[tuple(row['extra']['scanRange'].values())for row in calls if row['schema']is refinement.LocalDiscoveryResponse]
    assert len(windows)==2
    assert windows[0] in {(63.45,93.45),(63.75,93.75)}
    assert windows[1]==(164.5,194.5)
    reference_gates=[row for row in calls if row['schema']is refinement.ActionGateResponse and row['query'].role=='reference']
    assert [row['extra']['anchorRange']for row in reference_gates]==[{'start':75.45,'end':77.45},{'start':178.,'end':181.}]
    lineages=[store.read_json(path)[0]['value']for path in store.objects if '/lineage-'in path]
    actual=next(value for value in lineages if value['lineage']['range']==[164.5,194.5])
    assert len(actual['children'])==len(set(actual['children']))==3
    assert plan==original and len(windows)<=8


@pytest.mark.parametrize('child_matches',['empty','first_window'])
def test_each_reference_window_reaches_actual_av_even_when_its_child_text_match_is_empty(monkeypatch,child_matches):
    values=e4_setup(monkeypatch,262.757007);store,plan=values[:2]
    original=copy.deepcopy(plan);calls=[];base=model(calls,target=(170.,174.),reference=(178.,179.))
    def request(store,plan,pack,schema,instruction,extra,fps,guard,*,query=None):
        if schema is scan.ScanResponse:
            interval={60.:(77.2,79.7),75.:(77.,80.5),165.:(178.,181.)}.get(extra['scanRange']['start'])
            row=observation_payload(pack,*interval)if interval else None
            if row:row['action']='reveal'
            return schema(events=[row]if row else [])
        if schema is refinement.LocalDiscoveryResponse and extra['scanRange']['end']<100:
            calls.append({'schema':schema,'extra':copy.deepcopy(extra),'query':query,'pack':copy.deepcopy(pack)})
            row=observation_payload(pack,75.45,77.45);row['action']='unrelated commentary'
            return schema(status='observed',events=[row],reason='Purpose-blind original observation')
        if schema in {scan.MatchResponse,relations.ReferenceRankingResponse}and query.role=='reference':
            calls.append({'schema':schema,'extra':copy.deepcopy(extra),'query':query,'pack':copy.deepcopy(pack)})
            coarse=all(row['eventId'].startswith('event-')for row in extra['observations'])
            return schema(matches=[{'eventId':row['eventId'],'relevance':95 if row['eventStartSeconds']<100 else 55}
                for row in extra['observations']if coarse or child_matches=='first_window'and row['eventStartSeconds']<100])
        if schema is refinement.ActionGateResponse and query.role=='reference'and extra['anchorRange']['start']<100:
            calls.append({'schema':schema,'extra':copy.deepcopy(extra),'query':query,'pack':copy.deepcopy(pack)})
            return schema(status='non_match',reason='Actual AV is commentary, not the requested occurrence')
        return base(store,plan,pack,schema,instruction,extra,fps,guard,query=query)
    result=run(values,request,end=262.757007)
    gates=[row for row in calls if row['schema']is refinement.ActionGateResponse and row['query'].role=='reference']
    assert [row['extra']['anchorRange']for row in gates]==[{'start':75.45,'end':77.45},{'start':178.,'end':179.}]
    assert result['errorCode']is None and len(result['candidates'])==1
    assert all(set(row['extra'])=={'anchorRange','sourceRange'}for row in gates)
    assert plan==original and not values[2]['held']
    empty=[store.read_json(path)[0]['value']['matches']for path in store.objects if '/matched-'in path]
    assert ([]in empty)if child_matches=='empty'else any(empty)
    count=len(calls);snapshot=copy.deepcopy(store.objects)
    assert run(values,request,end=262.757007)==result and len(calls)==count
    assert store.objects==snapshot


def reference_child(plan,seed,identity,start,end,presentation='continuous'):
    return {'eventId':identity,'eventStartSeconds':start,'eventEndSeconds':end,'presentation':presentation,
            '_lineage':[{'parentId':seed['eventId'],'parentRange':[seed['eventStartSeconds'],seed['eventEndSeconds']],
                         'range':list(scan.candidate_bounds(seed['eventStartSeconds'],seed['eventEndSeconds'],
                                                           plan['source']['duration'],plan['input'].get('analysisRange')))}]}


@pytest.mark.parametrize('allow_fallback',[True,False])
def test_reference_scheduling_prefers_own_window_matches_without_starving_other_window(allow_fallback):
    from recommendation_temporal import _reference_anchors
    plan={'source':{'duration':300},'input':{}}
    seeds=[{'eventId':str(i),'eventStartSeconds':start,'eventEndSeconds':start+2}for i,start in enumerate([70.,180.,250.])]
    children=[reference_child(plan,seeds[0],'near',70.,72.),reference_child(plan,seeds[0],'matched',75.,76.),
              reference_child(plan,seeds[1],'second',180.,182.),reference_child(plan,seeds[2],'third',250.,252.)]
    original=copy.deepcopy(children);matched=[children[1]]
    selected=_reference_anchors(scan,plan,seeds,children,matched,allow_fallback=allow_fallback)
    assert [row['eventId']for row in selected]==(['matched','second']if allow_fallback else ['matched'])
    assert selected[0]is children[1]and children==original


@pytest.mark.parametrize('damage',['parentId','parentRange','range','missing','repeat','uncertain'])
def test_reference_scheduling_requires_exact_original_continuous_lineage(damage):
    from recommendation_temporal import _reference_anchors
    plan={'source':{'duration':300},'input':{}};seed={'eventId':'seed','eventStartSeconds':70.,'eventEndSeconds':72.}
    child=reference_child(plan,seed,'child',70.,72.)
    if damage in {'repeat','uncertain'}:child['presentation']=damage
    elif damage=='missing':child.pop('_lineage')
    else:child['_lineage'][0][damage]='wrong'if damage=='parentId'else [0.,1.]
    original=copy.deepcopy(child)
    assert _reference_anchors(scan,plan,[seed],[child],[child],allow_fallback=True)==[]
    assert child==original


def test_reference_scheduling_skips_selected_id_before_second_window_choice():
    from recommendation_temporal import _reference_anchors
    plan={'source':{'duration':300},'input':{}}
    seeds=[{'eventId':str(i),'eventStartSeconds':start,'eventEndSeconds':start+2}for i,start in enumerate([70.,80.])]
    shared=reference_child(plan,seeds[0],'shared',75.,76.)
    shared['_lineage']+=reference_child(plan,seeds[1],'shared',75.,76.)['_lineage']
    other=reference_child(plan,seeds[1],'other',80.,82.);children=[shared,other];original=copy.deepcopy(children)
    selected=_reference_anchors(scan,plan,seeds,children,[shared],allow_fallback=True)
    assert selected==[shared,other]and selected[1]is other and children==original


@pytest.mark.parametrize('intervals,expected',[
    ([(70.,71.),(69.,72.)],'b'), # Greater overlap first.
    ([(73.,74.),(73.5,74.5)],'a'), # Smaller interval gap first.
    ([(69.,70.),(72.,73.)],'a'), # Equal gap/center distance: stable ID.
    ([(68.,70.),(72.,73.)],'b'), # Equal overlap/gap: nearer center.
])
def test_reference_geometry_is_only_a_deterministic_bounded_schedule(intervals,expected):
    from recommendation_temporal import _reference_anchors
    plan={'source':{'duration':300},'input':{}};seed={'eventId':'seed','eventStartSeconds':70.,'eventEndSeconds':72.}
    children=[reference_child(plan,seed,identity,*interval)for identity,interval in zip(['a','b'],intervals)]
    selected=_reference_anchors(scan,plan,[seed],list(reversed(children)),[],allow_fallback=True)
    assert [row['eventId']for row in selected]==[expected]


@pytest.mark.parametrize('code',['PROVIDER_RETRYABLE','MODEL_RESPONSE_INVALID','BUDGET_EXHAUSTED'])
def test_child_matcher_errors_never_trigger_av_fallback_or_disappear(monkeypatch,code):
    values=e4_setup(monkeypatch);calls=[];base=model(calls)
    def request(store,plan,pack,schema,instruction,extra,fps,guard,*,query=None):
        if schema is scan.MatchResponse and query.role=='reference'and any(row['eventId'].startswith('anchor-')for row in extra['observations']):
            raise TrackingFailure(code,'Offline injected child matcher failure')
        return base(store,plan,pack,schema,instruction,extra,fps,guard,query=query)
    result=run(values,request)
    assert result['errorCode']==code and not result['candidates']
    assert not any(row['schema']is refinement.ActionGateResponse for row in calls)
    assert not any('/temporal-reference-'in path for path in values[0].objects)


@pytest.mark.parametrize('status',['unknown','non_match'])
def test_geometry_proposals_cannot_create_reference_proof_when_actual_av_rejects(monkeypatch,status):
    values=e4_setup(monkeypatch);calls=[];base=model(calls)
    def request(store,plan,pack,schema,instruction,extra,fps,guard,*,query=None):
        if schema is scan.MatchResponse and query.role=='reference'and any(row['eventId'].startswith('anchor-')for row in extra['observations']):
            return schema(matches=[])
        if schema is refinement.ActionGateResponse:
            calls.append({'schema':schema,'extra':copy.deepcopy(extra),'query':query})
            return schema(status=status,reason='Actual evidence does not establish this action')
        return base(store,plan,pack,schema,instruction,extra,fps,guard,query=query)
    result=run(values,request)
    assert result['errorCode']=='MODEL_RESPONSE_INVALID'and not result['candidates']
    assert sum(row['schema']is refinement.ActionGateResponse for row in calls)==1
    assert not any(row['schema']in {refinement.ContextResponse,relations.TemporalContextResponse}for row in calls)
    assert not any('/temporal-reference-'in path for path in values[0].objects)


@pytest.mark.parametrize('duration,selected,interval',[
    (300,None,(0.5,1.5)),(300,None,(298.5,299.5)),
    (262.757007,{'startSeconds':150.00005,'endSeconds':200.00005},(150.50005,151.50005)),
])
def test_reference_child_lineage_uses_canonical_source_and_selected_bounds(duration,selected,interval):
    from types import SimpleNamespace
    from recommendation_temporal import _reference_anchors
    plan={'source':{'duration':duration},'input':{'analysisRange':selected}if selected else {}}
    seed={'eventId':'seed','eventStartSeconds':interval[0],'eventEndSeconds':interval[1]}
    child=reference_child(plan,seed,'child',*interval);calls=[]
    def bounds(*args):
        calls.append(args);return scan.candidate_bounds(*args)
    selected_children=_reference_anchors(SimpleNamespace(candidate_bounds=bounds),plan,[seed],[child],[],allow_fallback=True)
    assert selected_children==[child]and calls==[(*interval,duration,selected)]
    assert child['_lineage'][0]['range']==list(scan.candidate_bounds(*interval,duration,selected))
