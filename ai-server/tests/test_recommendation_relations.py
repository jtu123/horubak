"""Relative requests require two actual original occurrences and their connection."""
import copy
from dataclasses import FrozenInstanceError, replace
import hashlib
import json

import pytest
from pydantic import ValidationError

import recommendation_relations as relations


SOURCE_SHA = 'a' * 64
POLICY = 'fresh-local-v3-structured-bound'


def digest(value):
    return hashlib.sha256(json.dumps(value, ensure_ascii=False, sort_keys=True,
                                    separators=(',', ':'), allow_nan=False).encode()).hexdigest()


def plan(purpose='동점골 직전 빌드업', selected=None):
    value = {'id': 'job-current', 'inputHash': 'b' * 64,
             'source': {'objectKey': 'originals/owner/project/upload', 'generation': '123456',
                        'duration': 262.757007, 'uploadId': 'upload', 'checksum': 'original-crc'},
             'input': {'purpose': purpose},
             'configuration': {'refinementPolicy': {'version': POLICY, 'maxSeeds': 8}}}
    if selected:
        value['input']['analysisRange'] = {'startSeconds': selected[0], 'endSeconds': selected[1]}
    return value


def intent(purpose='동점골 직전 빌드업', *, target='빌드업', reference='동점골', relation='before', **changes):
    value = {'status': 'relational', 'relation': relation, 'targetAction': target,
             'referenceQuery': reference, 'adjacent': True, 'reason': '원래 요청의 인접 관계'}
    value.update(changes)
    return relations.validate_intent(purpose, relations.TemporalIntentResponse(**value))


def pack(original, intervals, *, payload=b'actual-av'):
    parts, refs = [], []
    for index, (left, right) in enumerate(intervals):
        data = payload + str((index, left, right)).encode()
        identity = 'video-' + digest({'source': original, 'start': left, 'end': right,
                                      'sha256': hashlib.sha256(data).hexdigest()})[:24]
        parts.append({'id': identity, 'mimeType': 'video/mp4', 'data': data})
        refs.append({'id': identity, 'kind': 'scene', 'start': left, 'end': right, 'description': '실제 영상'})
    return {'parts': parts, 'evidence': refs, 'observations': copy.deepcopy(refs)}


def event(start, end, identities, **changes):
    return {'eventStartSeconds': start, 'eventEndSeconds': end, 'observation': '실제 관측한 행동',
            'evidenceIds': identities, 'title': '직접 확인한 사건', 'reason': '실제 AV로 확인', **changes}


def scenario(purpose='동점골 직전 빌드업', *, target_time=(170., 176.), reference_time=(178., 180.),
             selected=None, target='빌드업', reference='동점골', relation='before'):
    current = plan(purpose, selected)
    intervals = [target_time, reference_time]
    union = min(target_time[0], reference_time[0]), max(target_time[1], reference_time[1])
    if union[1] - union[0] <= 30:
        intervals.append(union)
    actual = pack(current['source'], intervals)
    target_id, reference_id = [row['id'] for row in actual['evidence'][:2]]
    target_event = event(*target_time, [target_id])
    reference_event = event(*reference_time, [reference_id])
    target_proof = relations.create_reference_proof(current, SOURCE_SHA, 'target-verified', target_event,
        actual, 'c' * 64, 'd' * 64, POLICY, presentation='continuous', role='target')
    reference_proof = relations.create_reference_proof(current, SOURCE_SHA, 'reference-verified', reference_event,
        actual, 'e' * 64, 'f' * 64, POLICY, presentation='continuous')
    structured = intent(purpose, target=target, reference=reference, relation=relation)
    response = relations.TemporalContextResponse(status='match', title='같은 시퀀스의 앞뒤 행동',
        reason='실제 두 사건과 연결을 확인', evidenceIds=[target_id] + [row['id'] for row in actual['evidence'][2:]], referenceId='reference-verified',
        referenceEvidenceIds=[reference_id], sameSequence=True, causalLink=True)
    return current, structured, reference_proof, target_proof, response, actual


def verdict(values, **kwargs):
    current, structured, reference, target, response, actual = values
    return relations.validate_relation(current, SOURCE_SHA, structured, reference, target, response, actual,
                                       policy_version=POLICY, **kwargs)


@pytest.mark.parametrize('purpose,target,reference,direction', [
    ('동점골 직전 빌드업', '빌드업', '동점골', 'before'),
    ('물을 끓인 직후 면 넣기', '면 넣기', '물을 끓인', 'after'),
    ('발표 이전 마이크 확인', '마이크 확인', '발표', 'before'),
    ('승리 이후 환호', '환호', '승리', 'after'),
    ('chopping before boiling', 'chopping', 'boiling', 'before'),
    ('applause after speech', 'applause', 'speech', 'after'),
])
def test_exact_original_single_relation_is_genre_independent(purpose, target, reference, direction):
    parsed = intent(purpose, target=target, reference=reference, relation=direction)
    assert parsed.status == 'relational'
    assert parsed.relation == direction


@pytest.mark.parametrize('purpose', ['동점골 직전 빌드업', 'mix after boiling', '발표 이전 마이크 확인',
    'build-up leading up to goal', 'speech followed by applause', '골 후 빌드업', '발표에 앞선 준비'])
def test_ordinary_cannot_bypass_a_relative_request(purpose):
    parsed = relations.validate_intent(purpose, {'status': 'ordinary', 'reason': '일반 행동이라고 주장'})
    assert parsed.status == 'unknown'


def test_plain_ordinary_keeps_legacy_route_available():
    assert not relations.has_temporal_cue('쿠르투아 선방')
    assert relations.validate_intent('쿠르투아 선방', {'status': 'ordinary', 'reason': '단일 행동'}).status == 'ordinary'


@pytest.mark.parametrize('purpose', ['골을 넣은 뒤 빌드업', '발표하기 전 준비', '골 앞 빌드업',
    '골 전에 빌드업', '골 후에 환호', 'passing before goal', 'applause after speech'])
def test_korean_relative_connectors_and_plain_english_cannot_bypass_as_ordinary(purpose):
    assert relations.has_temporal_cue(purpose)
    assert relations.validate_intent(purpose, {'status': 'ordinary', 'reason': '일반 행동 주장'}).status == 'unknown'


@pytest.mark.parametrize('purpose', ['영상 뒷부분 요약', '앞부분의 인사', '드럼 전주', '후반전 패스'])
def test_ordinary_noun_fragments_are_not_standalone_temporal_connectors(purpose):
    assert not relations.has_temporal_cue(purpose)


@pytest.mark.parametrize('changes', [
    {'referenceQuery': 'Real Madrid equalizer'}, {'targetAction': '데 브라위너 빌드업'},
    {'targetAction': '동점골 직전 빌드업'}, {'referenceQuery': '빌드업'},
    {'relation': 'after'}, {'adjacent': False}, {'referenceQuery': '동'}, {'targetAction': '업'},
])
def test_invented_overlapping_wrong_direction_or_unbounded_intent_is_unknown(changes):
    assert intent(**changes).status == 'unknown'


@pytest.mark.parametrize('purpose,target,reference', [
    ('goal after save before cross', 'cross', 'save'),
    ('반죽을 만든 하루 이전 밀가루 준비', '밀가루 준비', '반죽을 만든'),
    ('speech days before applause', 'speech', 'applause'),
    ('build-up leading up to goal', 'build-up', 'goal'),
    ('"before goal" 장면', 'before goal', 'goal'),
])
def test_nested_distant_implicit_or_quoted_relation_stays_unknown(purpose, target, reference):
    assert intent(purpose, target=target, reference=reference).status == 'unknown'


def test_provable_quoted_literal_only_exception():
    purpose = '"before" 단어를 발화하는 장면'
    parsed = relations.validate_intent(purpose, {'status': 'ordinary', 'literalQuote': 'before', 'reason': '단어 발화'})
    assert parsed.status == 'ordinary'
    for ambiguous in ['"before" 장면', '"before" 단어를 발화한 이후 반응',
                      '"before" 단어를 발화한 뒤 반응', 'before 단어를 발화']:
        assert relations.validate_intent(ambiguous, parsed).status == 'unknown'


@pytest.mark.parametrize('purpose',[
    '발표 직전 마이크 확인','chopping before boiling',"chef's prep before boiling",
    '"before 단어 발화',"'after 단어 발화",'"" before speech',
])
def test_unquoted_intent_wire_allows_only_null_literal_without_mutating_other_rules(purpose):
    base=relations.TemporalIntentResponse.model_json_schema();original=copy.deepcopy(base)
    wire=relations.constrain_intent_schema(base,purpose)
    assert base==original and wire is not base
    assert wire['properties']['literalQuote']['type']=='null'
    assert 'anyOf'not in wire['properties']['literalQuote']
    assert wire['required']==base['required']and wire['additionalProperties']is False
    assert {key:value for key,value in wire['properties'].items()if key!='literalQuote'}=={
        key:value for key,value in base['properties'].items()if key!='literalQuote'}


@pytest.mark.parametrize('purpose,literal',[
    ('"before" 단어를 발화하는 장면','before'),("'after' word being spoken",'after'),
    ('“직전” 단어 인용','직전'),('‘after’ 단어를 발화','after'),
])
def test_actual_quoted_literal_keeps_string_null_wire_and_existing_ordinary_exception(purpose,literal):
    base=relations.TemporalIntentResponse.model_json_schema();original=copy.deepcopy(base)
    wire=relations.constrain_intent_schema(base,purpose)
    assert wire==original and base==original and wire is not base
    assert {row['type']for row in wire['properties']['literalQuote']['anyOf']}=={'string','null'}
    response=relations.TemporalIntentResponse(status='ordinary',literalQuote=literal,reason='Quoted word request')
    assert relations.validate_intent(purpose,response).status=='ordinary'


def test_e6_captured_relational_cue_copy_remains_rejected_and_only_null_fixture_is_valid():
    # Semantic fields from actual E6 diagnostic 0012; never a product special case.
    purpose='동점골 직전 빌드업'
    captured={'status':'relational','relation':'before','targetAction':'빌드업','referenceQuery':'동점골',
              'adjacent':True,'literalQuote':'직전',
              'reason':'동점골이라는 사건의 직전 상황을 나타내며 직전이라는 인접 관계 표현이 있으므로 before 관계입니다.'}
    response=relations.TemporalIntentResponse.model_validate(captured)
    assert relations.validate_intent(purpose,response).status=='unknown'
    assert response.literalQuote=='직전'and captured['literalQuote']=='직전'
    corrected=relations.TemporalIntentResponse.model_validate({**captured,'literalQuote':None})
    assert relations.validate_intent(purpose,corrected).status=='relational'
    assert relations.validate_intent(purpose,relations.TemporalIntentResponse(status='unknown',reason='Ambiguous')).status=='unknown'


def test_query_scope_is_frozen_and_bound_to_original_intent():
    structured = intent()
    scope = relations.QueryScope.from_intent('동점골 직전 빌드업', structured, 'reference')
    assert scope.validate('동점골 직전 빌드업') == '동점골'
    with pytest.raises(FrozenInstanceError):
        scope.clause = '빌드업'
    for forged in [replace(scope, clause='빌드업'), replace(scope, intentDigest='0' * 64), replace(scope, role='other')]:
        with pytest.raises(ValueError):
            forged.validate('동점골 직전 빌드업')
    with pytest.raises(ValueError):
        scope.validate('다른 목적')
    with pytest.raises(ValueError):
        relations.QueryScope.from_intent('보통 행동', relations.TemporalIntentResponse(status='ordinary', reason='일반'), 'reference')


def test_positive_same_sequence_before_has_exact_original_geometry():
    values = scenario()
    reference, target = values[2:4]
    result = verdict(values)
    assert result.status == 'match'
    assert result.bounds == (160., 190.)
    assert (target.eventStartSeconds, target.eventEndSeconds) == (170., 176.)
    assert (reference.eventStartSeconds, reference.eventEndSeconds) == (178., 180.)


def test_after_non_sports_requires_actual_reference_and_target_proofs():
    values = scenario('applause after speech', target_time=(52., 55.), reference_time=(45., 50.),
                      target='applause', reference='speech', relation='after')
    assert verdict(values).status == 'match'


def test_actual_c_low35_late_pass_cannot_become_before_equalizer_even_if_judge_says_match():
    values = scenario(target_time=(248.257007, 257.757007), reference_time=(178., 180.))
    assert values[4].sameSequence and values[4].causalLink
    result = verdict(values)
    assert result.status == 'non_match'
    assert 'order' in result.reason


@pytest.mark.parametrize('field', ['sameSequence', 'causalLink'])
def test_numeric_order_is_not_same_sequence_or_causation(field):
    values = list(scenario())
    values[4] = values[4].model_copy(update={field: False})
    assert verdict(values).status == 'unknown'


def test_missing_actual_bridge_video_cannot_be_replaced_by_judge_causal_claim():
    values = list(scenario())
    target_id = values[3].directEvidenceIds[0]
    values[4] = values[4].model_copy(update={'evidenceIds': [target_id]})
    assert values[4].sameSequence and values[4].causalLink
    assert verdict(values).status == 'unknown'


def test_reference_context_video_cannot_replace_original_direct_reference_media():
    values = list(scenario())
    bridge_id = values[5]['parts'][2]['id']
    values[4] = values[4].model_copy(update={'referenceEvidenceIds': [bridge_id]})
    assert verdict(values).status == 'unknown'


def test_unknown_and_unvisited_are_not_confirmed_negative():
    values = list(scenario())
    values[4] = relations.TemporalContextResponse(status='unknown', reason='장면 연결 미확인')
    assert verdict(values).status == 'unknown'
    values[4] = None
    assert verdict(values).status == 'unvisited'


def test_actual_confirmed_negative_is_retained():
    values = list(scenario())
    values[4] = values[4].model_copy(update={'status': 'non_match', 'title': None, 'sameSequence': False,
                                         'causalLink': False, 'reason': '같은 시퀀스가 아님을 실제 영상에서 확인'})
    assert verdict(values).status == 'non_match'


@pytest.mark.parametrize('field,value', [
    ('referenceId', 'foreign-goal'), ('referenceEvidenceIds', ['video-foreign']),
    ('referenceEvidenceIds', []), ('evidenceIds', ['video-invented']), ('evidenceIds', []),
])
def test_missing_foreign_or_invented_reference_and_target_citations_cannot_match(field, value):
    values = list(scenario())
    values[4] = values[4].model_copy(update={field: value})
    assert verdict(values).status == 'unknown'


@pytest.mark.parametrize('field', ['eventStartSeconds', 'eventEndSeconds', 'startSeconds', 'referenceRange'])
def test_context_judge_has_no_timestamp_output_contract(field):
    response = scenario()[4].model_dump()
    response[field] = 248.
    with pytest.raises(ValidationError):
        relations.TemporalContextResponse.model_validate(response)


@pytest.mark.parametrize('presentation', ['repeat', 'uncertain', None])
def test_replay_or_uncertain_reference_is_never_original_occurrence(presentation):
    current = plan()
    actual = pack(current['source'], [(178., 180.)])
    observed = event(178., 180., [actual['parts'][0]['id']])
    with pytest.raises(ValueError):
        relations.create_reference_proof(current, SOURCE_SHA, 'reference', observed, actual,
            'a' * 64, 'b' * 64, POLICY, presentation=presentation)


def test_explicit_continuous_argument_cannot_relabel_an_observed_replay():
    current = plan()
    actual = pack(current['source'], [(178., 180.)])
    observed = event(178., 180., [actual['parts'][0]['id']], presentation='repeat')
    with pytest.raises(ValueError):
        relations.create_reference_proof(current, SOURCE_SHA, 'reference', observed, actual,
            'a' * 64, 'b' * 64, POLICY, presentation='continuous')


@pytest.mark.parametrize('mutate', [
    lambda current: current.update(id='foreign-job'),
    lambda current: current.update(inputHash='0' * 64),
    lambda current: current['source'].update(objectKey='originals/foreign-owner/project/upload'),
    lambda current: current['source'].update(objectKey='originals/owner/project/other-upload'),
    lambda current: current['source'].update(generation='123457'),
    lambda current: current['source'].update(checksum='changed-crc'),
    lambda current: current['input'].update(analysisRange={'startSeconds': 160., 'endSeconds': 200.}),
    lambda current: current['configuration']['refinementPolicy'].update(maxSeeds=9),
    lambda current: current['input'].update(purpose='동점골 직전 다른 빌드업'),
])
def test_proof_rejects_job_input_owner_original_generation_scope_policy_or_purpose_changes(mutate):
    values = list(scenario())
    mutate(values[0])
    assert verdict(values).status == 'unknown'


def test_policy_and_source_sha_are_current_not_historical():
    current, _, proof, *_ = scenario()
    for sha, policy in [('0' * 64, POLICY), (SOURCE_SHA, 'old-policy')]:
        with pytest.raises(ValueError):
            relations.validate_reference_proof(proof, current, sha, policy)


def test_reference_proof_roundtrip_is_immutable_and_checks_its_digest():
    current, _, proof, _, _, actual = scenario()
    restored = relations.ReferenceProof.model_validate_json(proof.model_dump_json())
    assert relations.validate_reference_proof(restored, current, SOURCE_SHA, POLICY, pack=actual) == proof
    with pytest.raises(ValidationError):
        proof.eventEndSeconds = 248.
    forged = proof.model_copy(update={'eventEndSeconds': 248.})
    with pytest.raises(ValueError):
        relations.validate_reference_proof(forged, current, SOURCE_SHA, POLICY)


def test_integer_original_media_metadata_keeps_exact_identity_after_json_roundtrip():
    current = plan()
    actual = pack(current['source'], [(178, 180)])
    observed = event(178., 180., [actual['parts'][0]['id']])
    proof = relations.create_reference_proof(current, SOURCE_SHA, 'reference', observed, actual,
        'a' * 64, 'b' * 64, POLICY, presentation='continuous')
    restored = relations.ReferenceProof.model_validate_json(proof.model_dump_json())
    assert relations.validate_reference_proof(restored, current, SOURCE_SHA, POLICY, pack=actual) == proof


def test_verified_action_context_and_event_are_revalidated_on_read():
    current, _, proof, _, _, actual = scenario()
    for changes in [{'action_digest': '0' * 64}, {'context_digest': '0' * 64},
                    {'event': event(178., 181., list(proof.evidenceIds))}]:
        with pytest.raises(ValueError):
            relations.validate_reference_proof(proof, current, SOURCE_SHA, POLICY, **changes)
    modified = copy.deepcopy(actual)
    modified['parts'][0]['data'] += b'tampered'
    with pytest.raises(ValueError):
        relations.validate_reference_proof(proof, current, SOURCE_SHA, POLICY, pack=modified)


def test_actual_delivered_av_byte_or_scope_tamper_is_rejected():
    values = list(scenario())
    values[5]['parts'][1]['data'] += b'changed'
    assert verdict(values).status == 'unknown'
    values = list(scenario(selected=(150., 200.)))
    values[5]['evidence'].append({'id': 'speech-outside', 'kind': 'speech', 'start': 149., 'end': 151., 'description': '범위 밖'})
    assert verdict(values).status == 'unknown'


def test_no_actual_video_cannot_form_a_reference_even_with_audio_claims():
    current = plan()
    actual = {'parts': [], 'evidence': [{'id': 'speech-only', 'kind': 'speech', 'start': 178., 'end': 180.}],
              'observations': []}
    with pytest.raises(ValueError):
        relations.create_reference_proof(current, SOURCE_SHA, 'reference', event(178., 180., ['speech-only']),
            actual, 'a' * 64, 'b' * 64, POLICY, presentation='continuous')


def test_tile_gap_cannot_be_repaired_by_filling_ids_or_extending_event():
    current = plan()
    actual = pack(current['source'], [(178., 178.9), (179., 180.)])
    with pytest.raises(ValueError):
        relations.create_reference_proof(current, SOURCE_SHA, 'reference',
            event(178., 180., [row['id'] for row in actual['parts']]), actual,
            'a' * 64, 'b' * 64, POLICY, presentation='continuous')


def test_context_cache_is_bound_to_reference_target_actual_av_and_version():
    values = scenario()
    current, structured, reference, target, _, actual = values
    key = relations.relation_dependency_digest(current, SOURCE_SHA, structured, reference, target, actual, POLICY)
    assert verdict(values, expected_dependency_digest=key).status == 'match'
    assert verdict(values, expected_dependency_digest='0' * 64).status == 'unknown'
    for proof_index in [2, 3]:
        changed = list(values)
        observed = event(changed[proof_index].eventStartSeconds, changed[proof_index].eventEndSeconds,
                         list(changed[proof_index].evidenceIds), observation='new actual verification')
        changed[proof_index] = relations.create_reference_proof(current, SOURCE_SHA,
            changed[proof_index].referenceId, observed, actual, '1' * 64, '2' * 64, POLICY,
            presentation='continuous', role='reference' if proof_index == 2 else 'target')
        assert verdict(changed, expected_dependency_digest=key).status == 'unknown'
    altered = copy.deepcopy(actual)
    altered['evidenceRoles'] = {'reference': list(reference.evidenceIds)}
    assert relations.relation_dependency_digest(current, SOURCE_SHA, structured, reference, target, altered, POLICY) != key


@pytest.mark.parametrize('target,reference,scope,expected', [
    ((170., 176.), (178., 180.), (0., 262.757007), (160., 190.)),
    ((0., 1.), (1., 2.), (0., 100.), (0., 30.)),
    ((98., 99.), (99., 100.), (0., 100.), (70., 100.)),
    ((150., 151.), (179., 180.), (150., 200.), (150., 180.)),
    ((150., 151.), (180., 180.000001), (150., 200.), None),
    ((149., 150.), (178., 179.), (150., 200.), None),
    ((178., 179.), (199., 201.), (150., 200.), None),
    ((150., 152.), (158., 160.), (150., 160.), (150., 160.)),
    ((299., 300.), (300., 302.), (0., 600.), (285.5, 315.5)),
    ((300., 302.), (299., 300.), (0., 600.), (285.5, 315.5)),
])
def test_clip_envelope_never_retimes_events_and_respects_selected_and_outer_boundaries(target, reference, scope, expected):
    assert relations.relation_bounds(target, reference, scope) == expected


def test_ordered_but_distant_occurrences_are_unknown_not_empty_success():
    values = scenario(target_time=(100., 105.), reference_time=(178., 180.))
    assert verdict(values).status == 'unknown'


def test_derived_window_is_single_original_side_window_clipped_to_selected_scope():
    assert relations.derived_window((178., 180.), 'before', (150., 200.)) == (150., 178.)
    assert relations.derived_window((178., 180.), 'after', (150., 200.)) == (180., 200.)
    assert relations.derived_window((150., 151.), 'before', (150., 200.)) is None
    with pytest.raises(ValueError):
        relations.derived_window((178., 180.), 'after', (150., 200.), seconds=31)


def test_strict_schema_does_not_coerce_causal_claim_or_accept_unknown_fields():
    response = scenario()[4].model_dump()
    response['sameSequence'] = 'true'
    with pytest.raises(ValidationError):
        relations.TemporalContextResponse.model_validate(response)
    with pytest.raises(ValidationError):
        relations.TemporalIntentResponse(status='ordinary', reason='ordinary', sourceTime=178.)
