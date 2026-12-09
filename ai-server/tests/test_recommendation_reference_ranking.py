"""Dense reference retrieval is complete scheduling, never an AV proof."""
import copy

import pytest

import recommendation_relations as relations
import recommendation_scan as scan
import recommendation_temporal as temporal
from full_tracking_job import digest
from test_recommendation_e4_integration import e4_setup, model, run
from test_recommendation_scan import scan_fixture
from tracking_worker import TrackingFailure


def test_temporal_coarse_reference_uses_complete_ranking_when_subset_would_silently_drop_it(monkeypatch):
    values=e4_setup(monkeypatch);calls=[];base=model(calls);ranked=[]
    def request(store,plan,pack,schema,instruction,extra,fps,guard,*,query=None):
        if schema.__name__=='ReferenceRankingResponse':
            ranked.append(copy.deepcopy(extra['observations']))
            return schema(matches=[{'eventId':row['eventId'],'relevance':90 if row['action']=='reveal'else 0}
                                   for row in extra['observations']])
        if schema is scan.MatchResponse and query.role=='reference'and all(row['eventId'].startswith('event-')for row in extra['observations']):
            return schema(matches=[])
        return base(store,plan,pack,schema,instruction,extra,fps,guard,query=query)
    result=run(values,request)
    assert ranked and result['errorCode']is None and len(result['candidates'])==1


@pytest.mark.parametrize('count',[1,17,24])
def test_dense_batches_return_every_original_id_once_without_extra_requests_or_zero_filter(monkeypatch,count):
    _,store,plan,*_=scan_fixture(monkeypatch);events=[{'eventId':f'event-{i:02d}'}for i in range(count)];calls=[]
    def request(store,plan,pack,schema,instruction,extra,fps,guard):
        calls.append(extra['observations'])
        return relations.ReferenceRankingResponse(matches=[{'eventId':row['eventId'],'relevance':0}for row in extra['observations']])
    ranked,failures=scan._match_events(store,plan,0,events,'f'*64,lambda:None,request,
                                     validate_matches=relations.validate_reference_matches)
    assert len(calls)==(count+7)//8 and sum(map(len,calls))==count and failures==[] and ranked==events[:8]
    snapshot=copy.deepcopy(store.objects)
    assert scan._match_events(store,plan,0,events,'f'*64,lambda:None,request,
                              validate_matches=relations.validate_reference_matches)==(ranked,failures)
    assert len(calls)==(count+7)//8 and store.objects==snapshot


@pytest.mark.parametrize('score',[0,1,49,50,100])
def test_complete_reference_priority_including_zero_is_valid_without_changing_facts(score):
    matches=[{'eventId':'event-a','relevance':score}];events=[{'eventId':'event-a','outcomeObserved':False}]
    original=copy.deepcopy((matches,events))
    relations.validate_reference_matches(matches,events)
    assert (matches,events)==original


@pytest.mark.parametrize('matches',[
    [],[{'eventId':'event-a','relevance':0}],
    [{'eventId':'event-a','relevance':0},{'eventId':'event-a','relevance':1}],
    [{'eventId':'event-a','relevance':0},{'eventId':'invented','relevance':1}],
    *[[{'eventId':'event-a','relevance':value},{'eventId':'event-b','relevance':0}]
      for value in [True,False,0.5,'0',-1,101,None]],
])
def test_incomplete_duplicate_forged_or_nonstrict_scores_are_not_filled(matches):
    original=copy.deepcopy(matches)
    with pytest.raises(ValueError):relations.validate_reference_matches(matches,[{'eventId':'event-a'},{'eventId':'event-b'}])
    assert matches==original


def test_invalid_later_cache_is_rejected_before_spending_on_an_earlier_missing_batch(monkeypatch):
    _,store,plan,*_=scan_fixture(monkeypatch);events=[{'eventId':f'event-{i:02d}'}for i in range(16)]
    identity=digest({'input':'f'*64,'events':events[8:]});path=scan._cache_path(plan,0,'matched',identity)
    scan._save(store,path,identity,{'matches':[{'eventId':events[8]['eventId'],'relevance':0}]},lambda:None)
    original=copy.deepcopy(store.read_json(path))
    def forbidden(*args):raise AssertionError('Invalid cached ranking started a model request')
    with pytest.raises(TrackingFailure)as failure:
        scan._match_events(store,plan,0,events,'f'*64,lambda:None,forbidden,validate_matches=relations.validate_reference_matches)
    assert failure.value.code=='MODEL_RESPONSE_INVALID'and store.read_json(path)==original
    assert len([key for key in store.objects if '/matched-'in key])==1
    assert not any(key.endswith('/budget.json')for key in store.objects)


def test_missing_new_response_is_rejected_before_save_without_zero_filling(monkeypatch):
    _,store,plan,*_=scan_fixture(monkeypatch);events=[{'eventId':'event-a'},{'eventId':'event-b'}]
    def request(*args):return relations.ReferenceRankingResponse(matches=[{'eventId':'event-a','relevance':1}])
    ranked,failures=scan._match_events(store,plan,0,events,'f'*64,lambda:None,request,validate_matches=relations.validate_reference_matches)
    assert ranked==[]and failures==['MODEL_RESPONSE_INVALID']
    assert not any('/matched-'in key for key in store.objects)


@pytest.mark.parametrize('count',[1,8])
def test_small_complete_ranking_wire_is_a_pure_copy_after_projection(count):
    from recommendation_schema import provider_schema
    events=[{'eventId':f'event-{i}'}for i in range(count)]
    base=provider_schema(relations.ReferenceRankingResponse.model_json_schema());original=copy.deepcopy(base)
    wire=relations.constrain_reference_ranking_schema(base,events)
    assert base==original and wire['properties']['matches']['minItems']==wire['properties']['matches']['maxItems']==count
    assert wire['$defs']['ReferenceRankedEvent']['properties']['eventId']['enum']==[row['eventId']for row in events]
    expected=copy.deepcopy(original);expected['properties']['matches'].update(minItems=count,maxItems=count)
    expected['$defs']['ReferenceRankedEvent']['properties']['eventId']['enum']=[row['eventId']for row in events]
    assert wire==expected and scan.response_schema(relations.ReferenceRankingResponse,{'observations':events})['properties']['matches']==wire['properties']['matches']


@pytest.mark.parametrize('events',[[],[{'eventId':'same'},{'eventId':'same'}],[{'eventId':str(i)}for i in range(9)]])
def test_rank_wire_cannot_expand_or_conflate_the_bounded_source_batch(events):
    with pytest.raises(ValueError):scan.response_schema(relations.ReferenceRankingResponse,{'observations':events})


@pytest.mark.parametrize('role',[None,'action'])
def test_reference_rank_scope_is_required_before_provider_settings_or_sdk(monkeypatch,role):
    values=e4_setup(monkeypatch);store,plan=values[:2]
    intent=relations.TemporalIntentResponse(status='relational',relation='before',targetAction='prepare',referenceQuery='reveal',adjacent=True,reason='Original clause')
    query=relations.QueryScope.from_intent(plan['input']['purpose'],intent,role)if role else None
    def forbidden():raise AssertionError('Wrong reference scope reached provider settings')
    monkeypatch.setattr(scan,'gemini_settings',forbidden)
    with pytest.raises(ValueError,match='reference clause'):
        scan.request(store,plan,{'parts':[],'evidence':[]},relations.ReferenceRankingResponse,'unit',{'observations':[{'eventId':'event-a'}]},0,lambda:None,query=query)
    assert not any(key.endswith('/budget.json')for key in store.objects)


def test_valid_all_id_ranking_can_still_miss_real_reference_and_remain_incomplete(monkeypatch):
    from test_recommendation_scan import observation_payload
    values=e4_setup(monkeypatch);calls=[];base=model(calls);rank_calls=[]
    intervals=[(77.2,79.7),(77.,80.5),(240.,242.),(178.,181.)]+[(10.+i,11.+i)for i in range(20)]
    pool=[{'eventId':f'event-{i:02d}','eventStartSeconds':left,'eventEndSeconds':right,'presentation':'continuous'}
          for i,(left,right)in enumerate(intervals)]
    original=copy.deepcopy(pool)
    monkeypatch.setattr(temporal,'_available_reference_events',lambda *args:pool)
    def request(store,plan,pack,schema,instruction,extra,fps,guard,*,query=None):
        if schema is relations.ReferenceRankingResponse:
            rank_calls.append(copy.deepcopy(extra['observations']))
            return schema(matches=[{'eventId':row['eventId'],'relevance':85 if row['eventId']in {'event-00','event-01'}else 0}
                                   for row in extra['observations']])
        if schema is scan.MatchResponse and query.role=='reference':return schema(matches=[])
        if schema is scan.LocalDiscoveryResponse:
            left=extra['scanRange']['start'];row=observation_payload(pack,left+1,left+2);row['action']='Different observed action'
            return schema(status='observed',events=[row],reason='Original local fact')
        if schema is scan.ActionGateResponse:
            calls.append({'schema':schema,'extra':copy.deepcopy(extra),'query':query})
            return schema(status='non_match',reason='Actual AV does not establish the reference')
        return base(store,plan,pack,schema,instruction,extra,fps,guard,query=query)
    result=run(values,request)
    assert len(rank_calls)==3 and sum(map(len,rank_calls))==24 and pool==original
    gates=[row for row in calls if row['schema']is scan.ActionGateResponse]
    assert len(gates)==2 and gates[0]['extra']['sourceRange']['end']<100 and gates[1]['extra']['sourceRange']['start']>220
    assert result['errorCode']=='MODEL_RESPONSE_INVALID'and result['candidates']==[]
    assert not any('/temporal-reference-'in path for path in values[0].objects)


@pytest.mark.parametrize('code',['PROVIDER_RETRYABLE','BUDGET_EXHAUSTED','MODEL_RESPONSE_INVALID'])
def test_dense_ranking_preserves_existing_provider_and_budget_failure_semantics(monkeypatch,code):
    _,store,plan,*_=scan_fixture(monkeypatch);events=[{'eventId':f'event-{i:02d}'}for i in range(16)];calls=[]
    def request(*args):
        calls.append(args)
        raise TrackingFailure(code,'Offline failure only')
    if code in {'PROVIDER_RETRYABLE','BUDGET_EXHAUSTED'}:
        with pytest.raises(TrackingFailure)as failure:
            scan._match_events(store,plan,0,events,'f'*64,lambda:None,request,validate_matches=relations.validate_reference_matches)
        assert failure.value.code==code and len(calls)==(2 if code=='PROVIDER_RETRYABLE'else 1)
    else:
        ranked,failures=scan._match_events(store,plan,0,events,'f'*64,lambda:None,request,validate_matches=relations.validate_reference_matches)
        assert ranked==[]and failures==[code,code]and len(calls)==2
    assert not any('/matched-'in key for key in store.objects)
