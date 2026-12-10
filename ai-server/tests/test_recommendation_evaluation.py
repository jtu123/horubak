import copy
import json
from pathlib import Path
from types import SimpleNamespace
import uuid

import pytest

import recommendation_evaluation as evaluation
import recommendation_job as jobs
from full_tracking_job import JobCancelled, digest
from recommendation_budget import reserve, usage
from recommendation_dedup import discover_pairs, select_representatives, speech_evidence
from recommendation_evaluation_media import load_media, preserve_media
from test_full_tracking_job import MemoryStore, source
from test_recommendation_compat import current
from test_recommendation_contract import config as budget_config
from test_recommendation_job import collect
from tracking_worker import TrackingFailure


def candidate(identity='a', start=0, text='피벗은 데이터의 행과 열을 바꾸는 기능이다.'):
    return {'id': identity, 'startSeconds': start, 'endSeconds': start + 30,
            'title': '시험 후보', 'summary': '시험', 'reason': '시험', 'warnings': [],
            'evidence': [{'id': 'speech-' + identity, 'kind': 'speech', 'start': start + 1, 'end': start + 20, 'description': text}]}


def plan(target=2):
    return {'id': str(uuid.uuid4()), 'inputHash': 'b' * 64, 'source': source(500), 'input': {'purpose': '피벗 정의', 'targetCount': target},
            'configuration': {'model': 'unit-test', 'evaluation': {'maxCalls': 20, 'maxBatches': 10, 'maxCandidates': 50,
                              'maxPairs': 120, 'maxRequestBytes': 65536, 'maxSeconds': 300}}}


def rated(item, purpose=4):
    return {'candidateId': item['id'], 'ratings': {'purpose': purpose, 'evidence': 3, 'clarity': 3},
            'reason': '원본에서 설명을 확인할 수 있습니다.', 'evidenceIds': [item['evidence'][0]['id']]}


def response(candidates, pairs):
    return {'assessments': [rated(item) for item in candidates], 'judgments': [
        {'candidateId': pair[1], 'representativeId': pair[0], 'duplicate': True, 'reason': '동일 정의를 설명합니다.',
         'candidateEvidenceIds': ['speech-' + pair[1]], 'representativeEvidenceIds': ['speech-' + pair[0]]} for pair in pairs]}


def test_in_candidate_speech_is_required_and_display_excerpt_is_excluded():
    item = candidate()
    assert speech_evidence(item)
    for change in ({'start': -1}, {'end': 31}, {'kind': 'scene'}, {'description': '긴 문장 … (표시용 발췌)'}):
        altered = copy.deepcopy(item)
        altered['evidence'][0].update(change)
        assert speech_evidence(altered) == []


def test_model_ratings_require_candidate_and_allowed_evidence_not_model_title():
    items = [candidate()]
    value = response(items, [])
    actual, _ = evaluation.validate_response(value, items, [])
    assert actual[0]['score'] == 90
    for patch in ({'candidateId': 'unknown'}, {'evidenceIds': ['invented']}, {'ratings': {'purpose': True, 'evidence': 3, 'clarity': 3}},
                  {'reason': '\x00invalid'}, {'reason': '\ufeff'}, {'reason': 'a\x7fb'}, {'reason': '😀' * 501},
                  {'ratings': {'purpose': 5, 'evidence': 3, 'clarity': 3}}):
        changed = copy.deepcopy(value)
        changed['assessments'][0].update(patch)
        with pytest.raises(ValueError):
            evaluation.validate_response(changed, items, [])


def test_same_topic_pair_proposal_never_itself_excludes_a_candidate():
    items = [candidate('a'), candidate('b', 100)]
    pairs, truncated = discover_pairs(items, 10)
    assert pairs == [['a', 'b']] and not truncated
    assessments, _ = evaluation.validate_response(response(items, []), items, [])
    selected, _, excluded, _ = select_representatives(items, assessments, [], 2)
    assert len(selected) == 2 and excluded == []


def test_pair_orientation_follows_committed_ranking_and_rejects_reverse_containment():
    store, snapshot = MemoryStore(), plan()
    items = [candidate('a'), candidate('b', 100)]
    observed = []
    def request(s, p, batch, pairs, guard):
        value = response(batch, pairs)
        if not pairs:
            value['assessments'][0]['ratings']['purpose'] = 1
        else:
            observed.extend(pairs)
        return evaluation.validate_response(value, batch, pairs)
    evaluation.run_evaluation(store, snapshot, 'a' * 64, items, lambda: None, request)
    selected, public = evaluation.evaluated_result(store, snapshot, 'a' * 64, items)
    assert observed == [['b', 'a']] and [item['id'] for item in selected] == ['b']
    assert public['coverage']['duplicates'] == 1
    reversed_response = response(items, [['a', 'b']])
    with pytest.raises(ValueError, match='Unexpected evaluation pair'):
        evaluation.validate_response(reversed_response, items, [['b', 'a']])


def test_direct_representative_does_not_transitively_remove_different_information():
    items = [candidate('a'), candidate('b', 100), candidate('c', 200)]
    assessments, _ = evaluation.validate_response(response(items, []), items, [])
    judgments = [{'candidateId': 'b', 'representativeId': 'a', 'duplicate': True},
                 {'candidateId': 'c', 'representativeId': 'b', 'duplicate': True}]
    selected, _, excluded, _ = select_representatives(items, assessments, judgments, 3)
    assert [item['id'] for item in selected] == ['a', 'c']
    assert excluded == [{'candidateId': 'b', 'representativeId': 'a'}]


@pytest.mark.parametrize('text', ['피벗은 행과 열을 바꾸지 않는다.', '피벗 처리량은 20개다.'])
def test_negation_and_different_numbers_are_retained_even_if_model_claims_duplicate(text):
    items = [candidate('a'), candidate('b', 100, text)]
    assessments, judgments = evaluation.validate_response(response(items, [['a', 'b']]), items, [['a', 'b']])
    assert len(select_representatives(items, assessments, judgments, 2)[0]) == 2


def test_replay_uses_committed_judgments_and_publication_is_provider_free(monkeypatch):
    store, snapshot = MemoryStore(), plan()
    items = [candidate('b', 100), candidate('a')]
    called = []
    def request(store, plan, batch, pairs, guard):
        called.append(pairs)
        return evaluation.validate_response(response(batch, pairs), batch, pairs)
    evaluation.run_evaluation(store, snapshot, 'a' * 64, items, lambda: None, request)
    count = len(called)
    evaluation.run_evaluation(store, snapshot, 'a' * 64, list(reversed(items)), lambda: None, request)
    assert len(called) == count
    monkeypatch.setattr(evaluation, 'request_evaluation', lambda *_: pytest.fail('publisher called model'))
    selected, public = evaluation.evaluated_result(store, snapshot, 'a' * 64, items)
    assert [item['id'] for item in selected] == ['a']
    assert public['state'] == 'completed' and public['coverage']['duplicates'] == 1
    assert public['assessments'][0]['rank'] == 1


def test_partial_budget_keeps_unjudged_and_separates_target_limit():
    store, snapshot = MemoryStore(), plan(target=1)
    items = [candidate('a'), candidate('b', 100)]
    def unavailable(*_):
        raise TrackingFailure('BUDGET_EXHAUSTED', '시험 상한')
    evaluation.run_evaluation(store, snapshot, 'a' * 64, items, lambda: None, unavailable)
    selected, public = evaluation.evaluated_result(store, snapshot, 'a' * 64, items)
    assert len(selected) == 1 and public['state'] == 'unevaluated'
    assert public['coverage']['duplicates'] == 0
    assert public['coverage']['targetLimited'] == 1 and public['coverage']['unevaluated'] == 2


def test_fingerprint_changes_with_source_purpose_pool_policy_and_pair_plan():
    snapshot = plan()
    items = [candidate('a'), candidate('b', 100)]
    original = evaluation.evaluation_input(snapshot, 'a' * 64, items)[0]
    assert evaluation.evaluation_input(snapshot, 'c' * 64, items)[0] != original
    changed = copy.deepcopy(snapshot)
    changed['input']['purpose'] = '다른 목적'
    changed['inputHash'] = digest(changed['input'])
    assert evaluation.evaluation_input(changed, 'a' * 64, items)[0] != original
    changed = copy.deepcopy(snapshot)
    changed['configuration']['evaluation']['maxPairs'] = 0
    assert evaluation.evaluation_input(changed, 'a' * 64, items)[0] != original


def test_tampered_evaluation_checkpoint_cannot_publish():
    store, snapshot = MemoryStore(), plan()
    items = [candidate()]
    evaluation.run_evaluation(store, snapshot, 'a' * 64, items, lambda: None,
                              lambda s, p, batch, pairs, g: evaluation.validate_response(response(batch, pairs), batch, pairs))
    path = evaluation._path(snapshot, evaluation.evaluation_input(snapshot, 'a' * 64, items)[0])
    value, version = store.read_json(path)
    value['evaluation']['assessments'][0]['score'] = 0
    store.write_json(path, value, expected=version)
    with pytest.raises(ValueError, match='checkpoint changed'):
        evaluation.evaluated_result(store, snapshot, 'a' * 64, items)


def test_evaluation_calls_are_reserved_inside_total_budget_and_generation_cannot_consume_them():
    store = MemoryStore()
    config = {**budget_config(), 'maxCalls': 4, 'ownerDailyCalls': 20, 'serviceDailyCalls': 20, 'evaluation': {'maxCalls': 2}}
    reserve(store, 'job', 'owner', config)
    reserve(store, 'job', 'owner', config)
    with pytest.raises(TrackingFailure):
        reserve(store, 'job', 'owner', config)
    reserve(store, 'job', 'owner', config, stage='evaluation')
    reserve(store, 'job', 'owner', config, stage='evaluation')
    with pytest.raises(TrackingFailure):
        reserve(store, 'job', 'owner', config, stage='evaluation')
    assert usage(store, 'job')['calls'] == 4


def test_shared_fixture_python_storage_golden():
    fixture = json.loads((Path(__file__).resolve().parents[2] / 'contracts/recommendations-v2.example.json').read_text(encoding='utf-8'))
    assert digest(fixture['v1']) == '54c2764b6ab9107f67e817c9c8cd2fdeefa04eed928d058f3f374ea98e8e7aa7'
    assert digest(fixture['v2']) == 'd4bfd961353f6e63b2f9f4336fd08cccc2ddb4a2de5de39bcbb9e63253cffb67'
    assert fixture['v2']['evaluation']['assessments'][0]['score'] == 90


def test_job_evaluates_raw_pool_before_applying_target_limit(monkeypatch):
    config = {**plan()['configuration'], 'maxCalls': 100, 'maxCostUsd': 1, 'deadlineSeconds': 100}
    monkeypatch.setattr(jobs, 'configuration', lambda: config)
    store = MemoryStore()
    identity = str(uuid.uuid4())
    jobs.create_job(store, identity, source(100), {'purpose': '피벗', 'targetCount': 1})
    items = [candidate('a'), candidate('b', 40, '행과 열을 전환한다.')]
    def rate(s, p, batch, pairs, guard):
        value = response(batch, pairs)
        for row in value['assessments']:
            row['ratings']['purpose'] = 4 if row['candidateId'] == 'b' else 1
        return evaluation.validate_response(value, batch, pairs)
    result = jobs.run_job(store, identity, collect=collect, recommend=lambda *_: items, evaluate=rate)
    assert result['state'] == 'completed'
    public = jobs.read_result(store, identity)
    assert public['schemaVersion'] == 2 and public['candidates'][0]['id'] == 'b'
    assert public['evaluation']['coverage']['total'] == 2
    original = copy.deepcopy(public)
    assert jobs.read_result(store, identity) == original


def test_same_fixed_pool_reverses_representative_by_purpose_without_rewriting_first_job(monkeypatch):
    config = {**plan()['configuration'], 'maxCalls': 100, 'maxCostUsd': 1, 'deadlineSeconds': 100}
    monkeypatch.setattr(jobs, 'configuration', lambda: config)
    store, original_source = MemoryStore(), source(100)
    items = [candidate('a'), candidate('b', 40, '피벗은 행과 열을 바꾸며 표에 적용하는 기능이다.')]
    original_items = copy.deepcopy(items)
    purposes = {'피벗의 정의': 'a', '피벗의 적용': 'b'}
    seen = []

    def rate(s, p, batch, pairs, guard):
        seen.append((p['input']['purpose'], copy.deepcopy(pairs)))
        value = response(batch, pairs)
        for row in value['assessments']:
            row['ratings']['purpose'] = 4 if row['candidateId'] == purposes[p['input']['purpose']] else 1
        return evaluation.validate_response(value, batch, pairs)

    snapshots, pools = [], []
    for purpose, representative in purposes.items():
        identity = str(uuid.uuid4())
        jobs.create_job(store, identity, original_source, {'purpose': purpose, 'targetCount': 1})
        assert jobs.run_job(store, identity, collect=collect,
                            recommend=lambda *_: copy.deepcopy(items), evaluate=rate)['state'] == 'completed'
        public = jobs.read_result(store, identity, 1)
        snapshot = jobs.plan_for(store, identity)
        checkpoint, _ = jobs.checkpoint_for(store, snapshot)
        pools.append(jobs.candidate_pool(store, snapshot, checkpoint))
        assert public['evaluation']['purpose'] == purpose
        assert [item['id'] for item in public['candidates']] == [representative]
        assert public['evaluation']['assessments'][0]['candidateId'] == representative
        assert public['evaluation']['assessments'][0]['rank'] == 1
        assert public['evaluation']['coverage']['total'] == 2
        assert public['evaluation']['coverage']['duplicates'] == 1
        identity_hash = public['evaluation']['inputHash']
        ledger, _ = store.read_json(evaluation._path(snapshot, identity_hash))
        assert ledger['evaluation']['judgments'][0]['representativeId'] == representative
        snapshots.append((identity, copy.deepcopy(public), {
            path: copy.deepcopy(value) for path, value in store.objects.items()
            if path.startswith(jobs.key(identity, ''))}))

    assert pools[0] == pools[1] and items == original_items
    assert [pairs for purpose, pairs in seen if pairs] == [[['a', 'b']], [['b', 'a']]]
    first_id, first_result, first_records = snapshots[0]
    assert snapshots[1][1]['evaluation']['inputHash'] != first_result['evaluation']['inputHash']
    assert jobs.read_result(store, first_id, 1) == first_result
    assert all(store.objects[path] == value for path, value in first_records.items())


def test_evaluation_off_keeps_published_v2_exact_and_new_jobs_legacy_without_evaluation(current, monkeypatch):
    from recommendation_config import configuration
    for name in ('RECOMMENDATION_CONTINUOUS_EVENTS_ENABLED', 'RECOMMENDATION_REFINEMENT_ENABLED', 'RECOMMENDATION_E4_ENABLED'):
        monkeypatch.setenv(name, 'false')
    monkeypatch.setenv('RECOMMENDATION_EVALUATION_ENABLED', 'true')
    monkeypatch.setenv('RECOMMENDATION_EVALUATION_MAX_CALLS', '4')
    enabled = configuration()
    assert 'evaluation' in enabled
    store, original_source = MemoryStore(), source(100)
    items = [candidate('a'), candidate('b', 40)]
    first = str(uuid.uuid4())
    jobs.create_job(store, first, original_source, {'purpose': '피벗', 'targetCount': 1})
    assert jobs.run_job(store, first, collect=collect, recommend=lambda *_: copy.deepcopy(items),
        evaluate=lambda s, p, batch, pairs, guard: evaluation.validate_response(response(batch, pairs), batch, pairs))['state'] == 'completed'
    published = copy.deepcopy(jobs.read_result(store, first, 1))
    assert published['schemaVersion'] == 2 and published['evaluation']['state'] == 'completed'
    first_records = {path: copy.deepcopy(value) for path, value in store.objects.items()
                     if path.startswith(jobs.key(first, ''))}
    result_record = store.read_json(jobs.key(first, 'results/1.json'))
    candidate_snapshot_hash = digest(published['candidates'][0])

    monkeypatch.setenv('RECOMMENDATION_EVALUATION_ENABLED', 'false')
    assert configuration() == {name: value for name, value in enabled.items() if name != 'evaluation'}
    forbidden_calls = []
    def forbidden(*args, **kwargs):
        forbidden_calls.append(1)
        raise AssertionError('Evaluation-OFF or stored-result read attempted model/evaluation work')
    monkeypatch.setattr(jobs, 'run_evaluation', forbidden)
    monkeypatch.setattr(jobs, 'evaluated_result', forbidden)
    monkeypatch.setattr(evaluation, 'request_evaluation', forbidden)
    second = str(uuid.uuid4())
    jobs.create_job(store, second, original_source, {'purpose': '피벗', 'targetCount': 1})
    assert 'evaluation' not in jobs.plan_for(store, second)['configuration']
    assert jobs.run_job(store, second, collect=collect, recommend=lambda *_: copy.deepcopy(items),
                        evaluate=forbidden)['state'] == 'completed'
    legacy = jobs.read_result(store, second, 1)
    assert 'schemaVersion' not in legacy and 'evaluation' not in legacy
    assert legacy['candidates'][0]['id'] == 'a'

    monkeypatch.setattr(jobs, 'configuration', forbidden)
    monkeypatch.setattr(jobs, 'generate', forbidden)
    monkeypatch.setattr(jobs, 'generate_chunk', forbidden)
    assert jobs.read_result(store, first) == jobs.read_result(store, first, 1) == published
    assert jobs.read_result(store, second, 1) == legacy
    assert store.read_json(jobs.key(first, 'results/1.json')) == result_record
    assert digest(jobs.read_result(store, first, 1)['candidates'][0]) == candidate_snapshot_hash
    assert all(store.objects[path] == value for path, value in first_records.items())
    assert forbidden_calls == []


def test_pair_only_responses_cannot_exceed_candidate_rating_cap():
    store, snapshot = MemoryStore(), plan()
    snapshot['configuration']['evaluation']['maxCandidates'] = 1
    items = [candidate('a'), candidate('b', 100)]
    evaluation.run_evaluation(store, snapshot, 'a' * 64, items, lambda: None,
                              lambda s, p, batch, pairs, g: evaluation.validate_response(response(batch, pairs), batch, pairs))
    _, public = evaluation.evaluated_result(store, snapshot, 'a' * 64, items)
    assert public['coverage']['evaluated'] == 1 and public['coverage']['duplicates'] == 0


@pytest.mark.parametrize('timeout', [False, True])
@pytest.mark.parametrize('thinking_level', [None, 'low'])
def test_sdk_requests_are_bounded_and_unknown_responses_retain_reservations(monkeypatch, timeout, thinking_level):
    store, snapshot = MemoryStore(), plan()
    snapshot['configuration'].update(budget_config(), maxCalls=30, ownerDailyCalls=100, serviceDailyCalls=100)
    if thinking_level is not None:
        snapshot['configuration']['thinkingLevel'] = thinking_level
    items = [candidate()]
    calls = []
    class Client:
        def __init__(self, **kwargs):
            self.models = self
            assert kwargs['http_options'].retry_options.attempts == 1
        def __enter__(self):
            return self
        def __exit__(self, *_):
            pass
        def count_tokens(self, **kwargs):
            calls.append('count')
            return SimpleNamespace(total_tokens=200)
        def generate_content(self, **kwargs):
            calls.append('generate')
            assert kwargs['config'].automatic_continuation is False
            assert kwargs['config'].max_output_tokens == snapshot['configuration']['maxOutputTokens']
            thinking = kwargs['config'].thinking_config
            assert (thinking.thinking_level.value if thinking else None) == ('LOW' if thinking_level else None)
            if timeout:
                raise TimeoutError('simulated')
            return SimpleNamespace(text=json.dumps(response(items, [])), usage_metadata=SimpleNamespace(
                prompt_token_count=200, candidates_token_count=50, thoughts_token_count=17))
    monkeypatch.setattr(evaluation.genai, 'Client', Client)
    monkeypatch.setattr(evaluation, 'gemini_settings', lambda: ('unit-test-only', 'unit-test'))
    if timeout:
        with pytest.raises(TrackingFailure):
            evaluation.request_evaluation(store, snapshot, items, [], lambda: None)
    else:
        assert evaluation.request_evaluation(store, snapshot, items, [], lambda: None)[0][0]['score'] == 90
    assert calls == ['count', 'generate'] and usage(store, snapshot['id'])['calls'] == 2
    assert usage(store, snapshot['id'])['reservedUsd'] > 0
    assert usage(store, snapshot['id'])['outputTokens'] == (0 if timeout else 67)


def test_cancellation_during_evaluation_cannot_publish_late_ratings(monkeypatch):
    config = {**plan()['configuration'], 'maxCalls': 100, 'maxCostUsd': 1, 'deadlineSeconds': 100}
    monkeypatch.setattr(jobs, 'configuration', lambda: config)
    store, identity = MemoryStore(), str(uuid.uuid4())
    jobs.create_job(store, identity, source(100), {'purpose': '피벗'})
    def cancel(s, p, batch, pairs, guard):
        jobs.cancel_job(s, p['id'])
        return evaluation.validate_response(response(batch, pairs), batch, pairs)
    status = jobs.run_job(store, identity, collect=collect, recommend=lambda *_: [candidate()], evaluate=cancel)
    assert status['state'] == 'cancelled' and status['resultVersion'] == 0


def test_generation_budget_fallback_publishes_without_calling_evaluator(monkeypatch):
    config = {**plan()['configuration'], 'maxCalls': 100, 'maxCostUsd': 1, 'deadlineSeconds': 100}
    monkeypatch.setattr(jobs, 'configuration', lambda: config)
    store, identity = MemoryStore(), str(uuid.uuid4())
    jobs.create_job(store, identity, source(500), {'purpose': '피벗'})
    def generate(s, p, pack, start, end, guard):
        if start:
            raise TrackingFailure('BUDGET_EXHAUSTED', '시험 상한')
        return [candidate()]
    status = jobs.run_job(store, identity, collect=collect, recommend=generate,
                          evaluate=lambda *_: pytest.fail('fallback called evaluator'))
    assert status['state'] == 'partial' and status['resultVersion'] == 1
    assert jobs.read_result(store, identity)['evaluation']['state'] == 'unevaluated'


@pytest.mark.parametrize('mime,kind,prefix', [('image/jpeg', 'scene', 'frame'), ('audio/wav', 'sound', 'audio'), ('video/mp4', 'scene', 'video')])
def test_actual_non_speech_observations_are_sent_and_can_be_evaluated(monkeypatch, mime, kind, prefix):
    store, snapshot = MemoryStore(), plan()
    snapshot['configuration'].update(budget_config(), maxCalls=30, ownerDailyCalls=100, serviceDailyCalls=100)
    snapshot['_evaluationSourceSha256'] = 'a' * 64
    item = candidate()
    item['evidence'][0].update(id=prefix + '-one', kind=kind, description='실제 원본 발췌 관측 범위')
    item['evidence'].append({'id': prefix + '-outside', 'kind': kind, 'start': 31, 'end': 40, 'description': '후보 밖의 사건'})
    data = b'actual-unit-fixture-observation'
    parts = {'parts': [{'id': prefix + '-one', 'mimeType': mime, 'data': data},
                       {'id': prefix + '-outside', 'mimeType': mime, 'data': b'outside-candidate-observation'}]}
    item['_evaluationMedia'] = preserve_media(store, snapshot, 'a' * 64, parts, [item], lambda: None)
    class Client:
        def __init__(self, **kwargs):
            self.models = self
        def __enter__(self):
            return self
        def __exit__(self, *_):
            pass
        def count_tokens(self, **kwargs):
            assert any(part.inline_data and part.inline_data.data == data for part in kwargs['contents'])
            assert not any(part.inline_data and part.inline_data.data == b'outside-candidate-observation' for part in kwargs['contents'])
            return SimpleNamespace(total_tokens=200)
        def generate_content(self, **kwargs):
            assert any(part.inline_data and part.inline_data.mime_type == mime for part in kwargs['contents'])
            assert not any(part.inline_data and part.inline_data.data == b'outside-candidate-observation' for part in kwargs['contents'])
            return SimpleNamespace(text=json.dumps(response([item], [])), usage_metadata=None)
    monkeypatch.setattr(evaluation.genai, 'Client', Client)
    monkeypatch.setattr(evaluation, 'gemini_settings', lambda: ('unit-test-only', 'unit-test'))
    ratings, _ = evaluation.request_evaluation(store, snapshot, [item], [], lambda: None)
    assert ratings[0]['score'] == 90 and ratings[0]['evidenceIds'] == [prefix + '-one']


def test_media_payload_is_scoped_hashed_and_cannot_be_substituted():
    store, snapshot = MemoryStore(), plan()
    item = candidate()
    pack = {'parts': [{'id': 'speech-a', 'mimeType': 'audio/wav', 'data': b'a' * (1024 * 1024 + 1)}]}
    descriptor = preserve_media(store, snapshot, 'a' * 64, pack, [item], lambda: None)[0]
    assert len(descriptor['blocks']) == 2
    assert load_media(store, snapshot, 'a' * 64, descriptor, lambda: None) == pack['parts'][0]['data']
    with pytest.raises(ValueError, match='identity changed'):
        load_media(store, snapshot, 'c' * 64, descriptor, lambda: None)
    block = descriptor['blocks'][0]
    value, version = store.read_json(block['key'])
    value['data'] = 'Yg=='
    store.write_json(block['key'], value, expected=version)
    with pytest.raises(ValueError, match='identity changed'):
        load_media(store, snapshot, 'a' * 64, descriptor, lambda: None)


def test_generation_allowance_exhaustion_still_uses_reserved_evaluation_stage(monkeypatch):
    config = {**plan()['configuration'], 'maxCalls': 100, 'maxCostUsd': 1, 'deadlineSeconds': 100}
    monkeypatch.setattr(jobs, 'configuration', lambda: config)
    store, identity = MemoryStore(), str(uuid.uuid4())
    jobs.create_job(store, identity, source(500), {'purpose': '피벗'})
    evaluated = []
    def generate(s, p, pack, start, end, guard):
        if start:
            raise TrackingFailure('GENERATION_BUDGET_EXHAUSTED', '생성 몫 상한')
        return [candidate()]
    def rate(s, p, batch, pairs, guard):
        evaluated.extend(batch)
        return evaluation.validate_response(response(batch, pairs), batch, pairs)
    status = jobs.run_job(store, identity, collect=collect, recommend=generate, evaluate=rate)
    assert status['state'] == 'partial' and len(evaluated) == 1
    assert jobs.read_result(store, identity)['evaluation']['state'] == 'completed'


@pytest.mark.parametrize('first_response', ['invalid', 'empty', 'partial'])
def test_failed_or_incomplete_batch_does_not_block_others_and_resume_only_rates_missing(monkeypatch, first_response):
    store, snapshot = MemoryStore(), plan(target=6)
    snapshot['source'] = source(1000)
    items = [candidate(str(index), index * 60, 'unique_term_' + str(index)) for index in range(6)]
    calls = []
    def request(s, p, batch, pairs, guard):
        calls.append([item['id'] for item in batch])
        assert not pairs
        if len(calls) == 1:
            if first_response == 'invalid':
                raise TrackingFailure('MODEL_RESPONSE_INVALID', '로컬 잘못된 첫 배치')
            chosen = [] if first_response == 'empty' else batch[:1]
        else:
            chosen = batch
        return evaluation.validate_response(response(chosen, []), batch, [])
    evaluation.run_evaluation(store, snapshot, 'a' * 64, items, lambda: None, request)
    ledger, _ = store.read_json(evaluation._path(snapshot, evaluation.evaluation_input(snapshot, 'a' * 64, items)[0]))
    assert calls == [['0', '1', '2', '3', '4'], ['5']]
    assert {row['candidateId'] for row in ledger['evaluation']['assessments']} == ({'0', '5'} if first_response == 'partial' else {'5'})
    assert ledger['evaluation']['completedBatches'] == [1]
    evaluation.run_evaluation(store, snapshot, 'a' * 64, items, lambda: None, request)
    assert calls[-1] == (['1', '2', '3', '4'] if first_response == 'partial' else ['0', '1', '2', '3', '4'])
    _, public = evaluation.evaluated_result(store, snapshot, 'a' * 64, items)
    assert public['state'] == 'completed' and public['coverage']['evaluated'] == 6
    count = len(calls)
    evaluation.run_evaluation(store, snapshot, 'a' * 64, items, lambda: None, request)
    assert len(calls) == count


def test_evaluation_batches_keep_whole_candidate_media_within_eight_mib():
    store, snapshot = MemoryStore(), plan(target=3)
    items = [candidate(str(index), index * 60, 'unique_term_' + str(index)) for index in range(3)]
    for item in items:
        item['_evaluationMedia'] = [{'id': item['evidence'][0]['id'], 'bytes': 5 * 1024 * 1024}]
    sizes = []
    def request(s, p, batch, pairs, guard):
        sizes.append((len(batch), sum(evaluation._media_bytes(item) for item in batch)))
        return evaluation.validate_response(response(batch, pairs), batch, pairs)
    evaluation.run_evaluation(store, snapshot, 'a' * 64, items, lambda: None, request)
    assert sizes == [(1, 5 * 1024 * 1024)] * 3
    assert evaluation.evaluated_result(store, snapshot, 'a' * 64, items)[1]['state'] == 'completed'


def test_legacy_completed_batch_marker_does_not_hide_missing_assessment_ids():
    store, snapshot = MemoryStore(), plan()
    items = [candidate()]
    identity = evaluation.evaluation_input(snapshot, 'a' * 64, items)[0]
    old = {'inputHash': identity, 'assessments': [], 'judgments': [], 'completedBatches': [0]}
    store.write_json(evaluation._path(snapshot, identity), {'sha256': digest(old), 'evaluation': old})
    called = []
    def request(s, p, batch, pairs, guard):
        called.extend(item['id'] for item in batch)
        return evaluation.validate_response(response(batch, pairs), batch, pairs)
    evaluation.run_evaluation(store, snapshot, 'a' * 64, items, lambda: None, request)
    assert called == ['a']
    assert evaluation.evaluated_result(store, snapshot, 'a' * 64, items)[1]['state'] == 'completed'


def test_incomplete_evaluation_job_is_resumable_and_preserves_old_result(monkeypatch):
    config = {**plan()['configuration'], 'maxCalls': 100, 'maxCostUsd': 1, 'deadlineSeconds': 100}
    monkeypatch.setattr(jobs, 'configuration', lambda: config)
    store, identity = MemoryStore(), str(uuid.uuid4())
    jobs.create_job(store, identity, source(100), {'purpose': '피벗', 'targetCount': 1})
    item = candidate()
    first = jobs.run_job(store, identity, collect=collect, recommend=lambda *_: [item],
                         evaluate=lambda *_: (_ for _ in ()).throw(TrackingFailure('MODEL_RESPONSE_INVALID', '로컬 평가 실패')))
    original = copy.deepcopy(jobs.read_result(store, identity, 1))
    assert first['state'] == 'partial' and first['error']['code'] == 'EVALUATION_INCOMPLETE' and first['resumeAllowed']
    # Older releases persisted completed despite unevaluated candidates; the immutable publication stays intact.
    jobs.update_state(store, identity, {'state': 'completed', 'error': None})
    assert jobs.job_status(store, identity)['resumeAllowed']
    jobs.resume_job(store, identity)
    def rate(s, p, batch, pairs, guard):
        return evaluation.validate_response(response(batch, pairs), batch, pairs)
    second = jobs.run_job(store, identity, collect=lambda *_: pytest.fail('Completed source was decoded again'),
                          recommend=lambda *_: pytest.fail('Completed source called generation again'), evaluate=rate)
    assert second['state'] == 'completed' and second['resultVersion'] == 2
    assert jobs.read_result(store, identity, 1) == original
    assert jobs.read_result(store, identity, 2)['evaluation']['coverage']['evaluated'] == 1


def test_evaluation_only_resume_is_not_offered_after_its_finite_call_allowance(monkeypatch):
    config = {**plan()['configuration'], 'maxCalls': 100, 'maxCostUsd': 1, 'deadlineSeconds': 100}
    monkeypatch.setattr(jobs, 'configuration', lambda: config)
    store, identity = MemoryStore(), str(uuid.uuid4())
    jobs.create_job(store, identity, source(100), {'purpose': '피벗'})
    jobs.run_job(store, identity, collect=collect, recommend=lambda *_: [candidate()],
                 evaluate=lambda *_: (_ for _ in ()).throw(TrackingFailure('MODEL_RESPONSE_INVALID', '평가 실패')))
    store.write_json(jobs.key(identity, 'budget.json'), {'calls': 20, 'reservedUsd': .1, 'inputTokens': 0,
                     'outputTokens': 0, 'evaluationCalls': config['evaluation']['maxCalls']})
    assert not jobs.job_status(store, identity)['resumeAllowed']


@pytest.mark.parametrize('reason', ['ungrounded', 'candidate_cap', 'pair_cap'])
def test_structurally_unevaluated_work_is_not_resumable_and_raced_noop_keeps_result_version(monkeypatch, reason):
    config = {**plan()['configuration'], 'maxCalls': 100, 'maxCostUsd': 1, 'deadlineSeconds': 100}
    config['evaluation'] = dict(config['evaluation'])
    items = [candidate('a')]
    if reason == 'ungrounded':
        items[0]['evidence'] = [{'id': 'track-only', 'kind': 'track', 'start': 1, 'end': 10,
                                'description': '표본 추적이며 신원/사건 인식이 아닙니다.'}]
    elif reason == 'candidate_cap':
        config['evaluation']['maxCandidates'] = 1
        items.append(candidate('b', 60, 'separate_unique_term'))
    else:
        config['evaluation']['maxPairs'] = 0
        items.append(candidate('b', 60))
    monkeypatch.setattr(jobs, 'configuration', lambda: config)
    store, identity = MemoryStore(), str(uuid.uuid4())
    jobs.create_job(store, identity, source(130), {'purpose': '피벗', 'targetCount': 2})
    def rate(s, p, batch, pairs, guard):
        return evaluation.validate_response(response(batch, pairs), batch, pairs)
    first = jobs.run_job(store, identity, collect=collect, recommend=lambda *_: items, evaluate=rate)
    original = copy.deepcopy(jobs.read_result(store, identity))
    assert first['state'] == 'partial' and not first['resumeAllowed']
    jobs.update_state(store, identity, {'state': 'queued'})  # An older client may already have queued a resume.
    raced = jobs.run_job(store, identity, recommend=lambda *_: pytest.fail('Completed source was regenerated'),
                         evaluate=lambda *_: pytest.fail('No feasible evaluation work existed'))
    assert raced['resultVersion'] == 1 and jobs.read_result(store, identity) == original


def test_permanently_oversized_pending_pair_is_not_retryable_evaluation_work():
    store, snapshot = MemoryStore(), plan()
    snapshot['configuration'].update(budget_config(), maxCalls=30)
    items = [candidate('a'), candidate('b', 60)]
    for item in items:
        item['_evaluationMedia'] = [{'id': item['evidence'][0]['id'], 'bytes': 5 * 1024 * 1024}]
    evaluation.run_evaluation(store, snapshot, 'a' * 64, items, lambda: None,
                              lambda s, p, batch, pairs, g: evaluation.validate_response(response(batch, pairs), batch, pairs))
    assert not evaluation.retryable_work(store, snapshot, 'a' * 64, items)


def test_one_remaining_evaluation_reservation_cannot_complete_another_request():
    store, snapshot = MemoryStore(), plan()
    snapshot['configuration'].update(budget_config(), maxCalls=100)
    store.write_json(f'recommendation-jobs/{snapshot["id"]}/budget.json',
                     {'calls': 19, 'evaluationCalls': 19, 'reservedUsd': .1})
    assert not evaluation.retryable_work(store, snapshot, 'a' * 64, [candidate()])


def test_text_request_limits_split_feasible_candidates_and_reject_permanently_oversized_one():
    store, snapshot = MemoryStore(), plan()
    snapshot['configuration'].update(budget_config(), maxCalls=30)
    items = [candidate('a', 0, '가' * 100), candidate('b', 60, '나' * 100)]
    one = len(json.dumps(evaluation._request_payload(snapshot, items[:1], []), ensure_ascii=False).encode('utf-8'))
    snapshot['configuration']['evaluation']['maxRequestBytes'] = one + 10
    assert evaluation.retryable_work(store, snapshot, 'a' * 64, items)
    batches = []
    def request(s, p, batch, pairs, guard):
        batches.append([item['id'] for item in batch])
        return evaluation.validate_response(response(batch, pairs), batch, pairs)
    evaluation.run_evaluation(store, snapshot, 'a' * 64, items, lambda: None, request)
    assert batches == [['a'], ['b']]
    huge = candidate('c', 120, '다' * 1000)
    assert not evaluation.retryable_work(store, snapshot, 'a' * 64, [huge])


@pytest.mark.parametrize('budget_code', ['BUDGET_EXHAUSTED', 'DAILY_BUDGET_EXHAUSTED'])
@pytest.mark.parametrize('earlier_invalid', [False, True])
def test_no_evaluation_late_job_budget_stop_commits_first_chunk_and_never_starts_next(monkeypatch, budget_code, earlier_invalid):
    import recommendation_scan as scan
    from test_recommendation_scan import event_payload, observation_payload, matched_response
    duration = 625
    scan_count = len(scan.scan_spans(0, 300, duration))
    allowance = scan_count + 2  # All discovery requests, matching, then one successful verification.
    config = {**budget_config(), 'model': 'unit-test', 'maxCalls': allowance if budget_code == 'BUDGET_EXHAUSTED' else 100,
              'ownerDailyCalls': allowance if budget_code == 'DAILY_BUDGET_EXHAUSTED' else 100,
              'serviceDailyCalls': 100, 'deadlineSeconds': 100, 'capabilities': ['video'],
              'coverage': {'version': 'continuous-facts-v2'}}
    monkeypatch.setattr(jobs, 'configuration', lambda: config)
    store, identity = MemoryStore(), str(uuid.uuid4())
    jobs.create_job(store, identity, source(duration), {'purpose': '관측한 사건', 'signals': ['visual'], 'targetCount': 2})
    collected, attempts = [], []
    def media(store, source, ranges, config, guard):
        collected.extend(ranges)
        refs = [{'id': f'video-{left}', 'kind': 'scene', 'start': left, 'end': right, 'description': '실제 발췌'} for left, right in ranges]
        return {'parts': [{'id': ref['id'], 'mimeType': 'video/mp4', 'data': b'offline-only-proof'} for ref in refs],
                'evidence': refs, 'observations': refs}
    monkeypatch.setattr(scan, 'collect_event_media', media)
    def request(s, p, pack, schema, instruction, extra, fps, guard):
        attempts.append(schema.__name__)
        reserve(s, p['id'], p['source']['objectKey'].split('/')[1], config)
        if schema is scan.ScanResponse:
            left = extra['scanRange']['start']
            if earlier_invalid and left == 45:
                row = observation_payload(pack, 46, 47)
                row['evidenceIds'] = ['unavailable-evidence']
                return schema(events=[row])
            return schema(events=[observation_payload(pack, 10, 11)] if left == 0 else
                          [observation_payload(pack, 40, 41)] if left == 30 else [])
        if schema is scan.MatchResponse:
            return matched_response(scan, extra)
        return schema(matchesPurpose=True, event=event_payload(pack, extra['eventRange']['start'], extra['eventRange']['end']))
    monkeypatch.setattr(jobs, 'generate_chunk', lambda *args: scan.generate_chunk(*args, model_request=request))
    status = jobs.run_job(store, identity)
    result = jobs.read_result(store, identity)
    assert status['state'] == 'partial' and status['error']['code'] == budget_code
    assert status['scanRanges'] == [{'start': 0, 'end': 300}]
    assert status['failedRanges'] == [{'start': 0, 'end': 300, 'code': budget_code}]
    assert result['resultVersion'] == 1 and len(result['candidates']) == 1 and 'evaluation' not in result
    assert attempts.count('ScanResponse') == scan_count and attempts.count('VerificationResponse') == 2
    assert max(left for left, _ in collected) <= 285


@pytest.mark.parametrize('variant,stage', [('valid', None), ('json', 'evaluation.schema'),
                                        ('candidate', 'evaluation.grounding'), ('evidence', 'evaluation.grounding'),
                                        ('empty', 'evaluation.omission'), ('provider', 'evaluation.provider')])
def test_local_sdk_failure_diagnostics_keep_raw_cause_without_completed_batch(monkeypatch, variant, stage):
    import httpx
    from google import genai
    store, snapshot = MemoryStore(), plan()
    snapshot['configuration'].update(budget_config(), maxCalls=30, ownerDailyCalls=100, serviceDailyCalls=100)
    items = [candidate()]
    value = response(items, [])
    if variant == 'candidate':
        value['assessments'][0]['candidateId'] = 'unavailable-candidate'
    if variant == 'evidence':
        value['assessments'][0]['evidenceIds'] = ['unavailable-evidence']
    if variant == 'empty':
        value['assessments'] = []
    text = '{invalid-json' if variant == 'json' else json.dumps(value, ensure_ascii=False)
    seen = []
    def respond(request):
        body = json.loads(request.content)
        seen.append(body)
        if request.url.path.endswith(':countTokens'):
            return httpx.Response(200, json={'totalTokens': 100})
        wire = body['generationConfig']['responseJsonSchema']
        counted = json.loads(seen[0]['contents'][0]['parts'][1]['text'])
        assert wire == counted
        assert json.loads(wire['$defs']['Assessment']['properties']['candidateId']['description'].splitlines()[0].split(': ', 1)[1]) == ['a']
        assert json.loads(wire['$defs']['Assessment']['properties']['evidenceIds']['items']['description'].split(': ', 1)[1]) == ['speech-a']
        assert json.loads(wire['properties']['judgments']['description'].split(': ', 1)[1]) == {'maxItems': 0}
        assert 'enum' not in wire['$defs']['Assessment']['properties']['candidateId']
        assert 'maxItems' not in wire['properties']['judgments']
        if variant == 'provider':
            return httpx.Response(503, json={'error': {'code': 503, 'message': 'Offline simulated unavailable', 'status': 'UNAVAILABLE'}})
        return httpx.Response(200, json={'candidates': [{'content': {'role': 'model', 'parts': [{'text': text}]}, 'finishReason': 'STOP'}],
                                        'usageMetadata': {'promptTokenCount': 100, 'candidatesTokenCount': 30}})
    real_client = genai.Client
    def client(*, api_key, http_options):
        return real_client(api_key=api_key, vertexai=False, http_options=http_options.model_copy(update={
            'httpx_client': httpx.Client(transport=httpx.MockTransport(respond))}))
    monkeypatch.setattr(evaluation.genai, 'Client', client)
    monkeypatch.setattr(evaluation, 'gemini_settings', lambda: ('offline-only-no-network', 'unit-test'))
    evaluation.run_evaluation(store, snapshot, 'a' * 64, items, lambda: None)
    path = evaluation._path(snapshot, evaluation.evaluation_input(snapshot, 'a' * 64, items)[0])
    ledger, _ = store.read_json(path)
    diagnostics = [entry[0]['diagnostic'] for key, entry in store.objects.items() if '/diagnostics/' in key]
    if variant == 'valid':
        assert ledger['evaluation']['completedBatches'] == [0] and diagnostics == []
    else:
        assert ledger is None and len(diagnostics) == 1 and diagnostics[0]['stage'] == stage
        if variant != 'provider':
            assert diagnostics[0]['rawResponse']
    assert len(seen) == 2 and usage(store, snapshot['id'])['calls'] == 2


def test_media_identity_failure_is_diagnosed_before_any_provider_call(monkeypatch):
    store, snapshot = MemoryStore(), plan()
    snapshot['configuration'].update(budget_config(), maxCalls=30)
    item = candidate()
    pack = {'parts': [{'id': 'speech-a', 'mimeType': 'audio/wav', 'data': b'offline-audio-only'}]}
    item['_evaluationMedia'] = preserve_media(store, snapshot, 'a' * 64, pack, [item], lambda: None)
    block = item['_evaluationMedia'][0]['blocks'][0]
    value, version = store.read_json(block['key'])
    value['data'] = 'tampered'
    store.write_json(block['key'], value, expected=version)
    monkeypatch.setattr(evaluation, 'gemini_settings', lambda: ('offline-only', 'unit-test'))
    monkeypatch.setattr(evaluation.genai, 'Client', lambda **kwargs: pytest.fail('Corrupt evidence reached provider'))
    evaluation.run_evaluation(store, snapshot, 'a' * 64, [item], lambda: None)
    diagnostics = [entry[0]['diagnostic'] for key, entry in store.objects.items() if '/diagnostics/' in key]
    assert diagnostics[0]['stage'] == 'evaluation.media'
    assert usage(store, snapshot['id'])['calls'] == 0
    assert not any('/evaluations/' in key for key in store.objects)


def test_later_verification_budget_exhaustion_publishes_same_chunk_verified_candidate_and_evaluates(monkeypatch):
    import recommendation_scan as scan
    from test_recommendation_scan import event_payload, observation_payload, matched_response
    config = {**budget_config(), **plan()['configuration'], 'maxCalls': 22, 'ownerDailyCalls': 100,
              'serviceDailyCalls': 100, 'deadlineSeconds': 100, 'capabilities': ['video'],
              'coverage': {'version': 'continuous-facts-v2'},
              'evaluation': {'maxCalls': 2, 'maxBatches': 1, 'maxCandidates': 50, 'maxPairs': 120,
                             'maxRequestBytes': 65536, 'maxSeconds': 300}}
    monkeypatch.setattr(jobs, 'configuration', lambda: config)
    store, identity = MemoryStore(), str(uuid.uuid4())
    jobs.create_job(store, identity, source(262.757007), {'purpose': '관측한 사건', 'signals': ['visual'], 'targetCount': 2})
    def media(store, source, ranges, config, guard):
        refs = [{'id': f'video-{left}', 'kind': 'scene', 'start': left, 'end': right, 'description': '실제 발췌'} for left, right in ranges]
        return {'parts': [{'id': ref['id'], 'mimeType': 'video/mp4', 'data': b'offline-verified-evidence'} for ref in refs],
                'evidence': refs, 'observations': refs}
    monkeypatch.setattr(scan, 'collect_event_media', media)
    sent, evaluated = [], []
    def request(s, p, pack, schema, instruction, extra, fps, guard):
        reserve(s, p['id'], p['source']['objectKey'].split('/')[1], config)
        sent.append(schema.__name__)
        if schema is scan.ScanResponse:
            left = extra['scanRange']['start']
            return schema(events=[observation_payload(pack, 10, 11)] if left == 0 else
                          [observation_payload(pack, 40, 41)] if left == 30 else [])
        if schema is scan.MatchResponse:
            return matched_response(scan, extra)
        return schema(matchesPurpose=True, event=event_payload(pack, extra['eventRange']['start'], extra['eventRange']['end']))
    def generate(*args):
        return scan.generate_chunk(*args, model_request=request)
    monkeypatch.setattr(jobs, 'generate_chunk', generate)
    def rate(s, p, batch, pairs, guard):
        reserve(s, p['id'], p['source']['objectKey'].split('/')[1], config, stage='evaluation')
        evaluated.extend(batch)
        return evaluation.validate_response(response(batch, pairs), batch, pairs)
    result = jobs.run_job(store, identity, evaluate=rate)
    public = jobs.read_result(store, identity)
    assert result['state'] == 'partial' and result['error']['code'] == 'GENERATION_BUDGET_EXHAUSTED'
    assert result['completedChunks'] == 0 and result['failedRanges'][0]['code'] == 'GENERATION_BUDGET_EXHAUSTED'
    assert len(public['candidates']) == len(evaluated) == 1 and public['evaluation']['state'] == 'completed'
    assert sent.count('VerificationResponse') == 1 and usage(store, identity)['calls'] == 21
    assert jobs.read_result(store, identity) == public and usage(store, identity)['calls'] == 21
