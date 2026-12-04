"""Provider grammar stays small while the server keeps the strict contract."""
import copy

import pytest

import recommendation_evaluation as evaluation
import recommendation_scan as scan
from test_recommendation_evaluation import candidate, response


GRAMMAR_BOUNDS = {
    'minimum', 'maximum', 'exclusiveMinimum', 'exclusiveMaximum',
    'minItems', 'maxItems', 'minLength', 'maxLength',
}


def nodes(value):
    if isinstance(value, dict):
        yield value
        for child in value.values():
            yield from nodes(child)
    elif isinstance(value, list):
        for child in value:
            yield from nodes(child)


def descriptions(value):
    return '\n'.join(node.get('description', '') for node in nodes(value))


def assert_compact(wire):
    assert not any(GRAMMAR_BOUNDS.intersection(node) for node in nodes(wire))


def test_projection_copies_schema_and_preserves_shape_references_and_static_enums():
    from recommendation_schema import provider_schema
    base = scan.ScanResponse.model_json_schema()
    original = copy.deepcopy(base)
    projected = provider_schema(base)
    assert_compact(projected)
    assert base == original
    assert projected['type'] == base['type'] == 'object'
    assert projected['additionalProperties'] is False
    assert projected['required'] == base['required']
    assert projected['properties']['events']['items'] == base['properties']['events']['items']
    source = base['$defs']['Observation']
    target = projected['$defs']['Observation']
    assert target['required'] == source['required']
    assert target['properties']['outcomeObserved']['type'] == 'boolean'
    assert target['properties']['presentation']['enum'] == ['continuous', 'repeat', 'uncertain']
    assert 'maxItems' in descriptions(projected['properties']['events'])
    assert '3' in descriptions(projected['properties']['events'])
    assert 'maximum' not in source['properties']['eventStartSeconds']
    assert 'minimum' in descriptions(target['properties']['eventStartSeconds'])


def test_describe_choices_transmits_exact_ids_as_data_without_grammar_enums():
    from recommendation_schema import describe_choices, provider_schema
    field = {'type': 'string', 'description': 'Original field explanation.'}
    choices = ['event-' + str(index).zfill(4) + '-' + 'a' * 64 for index in range(120)]
    describe_choices(field, choices)
    projected = provider_schema({'type': 'object', 'properties': {'id': field}})
    assert 'enum' not in projected['properties']['id']
    assert projected['properties']['id']['type'] == 'string'
    text = descriptions(projected)
    assert 'Original field explanation.' in text
    assert all(identity in text for identity in choices)


@pytest.mark.parametrize('kind', ['discovery', 'verification', 'match'])
def test_dynamic_scan_constraints_are_descriptions_and_base_contracts_stay_immutable(kind):
    models = {'discovery': scan.ScanResponse, 'verification': scan.VerificationResponse, 'match': scan.MatchResponse}
    model = models[kind]
    before = copy.deepcopy(model.model_json_schema())
    ids = ['video-' + str(index).zfill(3) + '-' + 'b' * 64 for index in range(24)]
    if kind == 'match':
        extra = {'observations': [{'eventId': identity} for identity in ids]}
    else:
        extra = {('scanRange' if kind == 'discovery' else 'candidateRange'): {'start': 45.125, 'end': 65.125}}
    wire = scan.response_schema(model, extra, [{'id': identity} for identity in ids])
    assert_compact(wire)
    assert model.model_json_schema() == before
    assert not any(set(node.get('enum', [])) & set(ids) for node in nodes(wire))
    text = descriptions(wire)
    assert all(identity in text for identity in ids)
    if kind != 'match':
        assert '45.125' in text and '65.125' in text
        assert wire['$defs']['Observation' if kind == 'discovery' else 'Event']['properties']['eventStartSeconds']['type'] == 'number'


def test_evaluation_wire_retains_small_rubric_enums_and_describes_opaque_ids_and_mode():
    items = [candidate('candidate-' + str(index).zfill(3) + '-' + 'c' * 64, index * 40) for index in range(5)]
    before = evaluation.Response.model_json_schema()
    for pairs in ([], [[items[0]['id'], items[1]['id']]]):
        wire = evaluation.response_schema(items, pairs)
        assert_compact(wire)
        assert evaluation.Response.model_json_schema() == before
        assert not any(set(node.get('enum', [])) & {item['id'] for item in items} for node in nodes(wire))
        text = descriptions(wire)
        assert all(item['id'] in text and item['evidence'][0]['id'] in text for item in items)
        mode_field = wire['properties']['assessments' if pairs else 'judgments']
        assert 'maxItems' in descriptions(mode_field) and '0' in descriptions(mode_field)
        for field in ('purpose', 'evidence', 'clarity'):
            rubric = wire['$defs']['Ratings']['properties'][field]
            assert rubric['type'] == 'integer'
            assert rubric['enum'] == [0, 1, 2, 3, 4]


def observation():
    return {'eventStartSeconds': 50.0, 'eventEndSeconds': 52.0, 'subject': '보이는 대상',
            'action': '대상이 행동합니다.', 'outcome': '결과를 확인했습니다.', 'outcomeObserved': True,
            'uncertainty': '', 'presentation': 'continuous', 'evidenceIds': ['video-one']}


@pytest.mark.parametrize('patch', [
    {'eventStartSeconds': 44.0}, {'eventEndSeconds': 66.0},
    {'eventStartSeconds': 53.0}, {'eventEndSeconds': float('nan')},
    {'eventStartSeconds': True}, {'evidenceIds': ['invented']},
    {'evidenceIds': ['video-one', 'video-one']}, {'evidenceIds': ['audio-one']},
    {'evidenceIds': []}, {'evidenceIds': ['video-one'] * 21},
])
def test_projected_scan_wire_does_not_relax_actual_time_or_continuous_video_guards(patch):
    refs = [{'id': 'video-one', 'kind': 'scene', 'start': 45.0, 'end': 65.0},
            {'id': 'audio-one', 'kind': 'music', 'start': 45.0, 'end': 65.0}]
    assert scan._observation(observation(), refs, 120)['eventStartSeconds'] == 50.0
    scan.response_schema(scan.ScanResponse, {'scanRange': {'start': 45.0, 'end': 65.0}}, refs)
    with pytest.raises(ValueError):
        scan._observation({**observation(), **patch}, refs, 120)


def test_projected_scan_still_rejects_excess_observation_and_match_counts():
    with pytest.raises(ValueError):
        scan.ScanResponse.model_validate({'events': [observation()] * 4})
    with pytest.raises(ValueError):
        scan.MatchResponse.model_validate({'matches': [{'eventId': 'event-a', 'relevance': 1}] * 9})


@pytest.mark.parametrize('patch', [
    {'candidateId': 'invented'}, {'evidenceIds': ['invented']},
    {'ratings': {'purpose': 5, 'evidence': 4, 'clarity': 4}},
    {'ratings': {'purpose': -1, 'evidence': 4, 'clarity': 4}},
    {'ratings': {'purpose': True, 'evidence': 4, 'clarity': 4}},
    {'ratings': {'purpose': 1.5, 'evidence': 4, 'clarity': 4}},
])
def test_projected_evaluation_wire_keeps_candidate_evidence_and_rubric_rejections(patch):
    items = [candidate()]
    evaluation.response_schema(items, [])
    payload = response(items, [])
    payload['assessments'][0].update(patch)
    with pytest.raises(ValueError):
        evaluation.validate_response(payload, items, [])


def test_evaluation_count_and_oriented_pair_guards_remain_local():
    items = [candidate('a'), candidate('b', 40)]
    evaluation.response_schema(items, [['a', 'b']])
    with pytest.raises(ValueError):
        evaluation.Response.model_validate({'assessments': response([items[0]], [])['assessments'] * 11, 'judgments': []})
    with pytest.raises(ValueError, match='Unexpected evaluation pair'):
        evaluation.validate_response(response(items, [['b', 'a']]), items, [['a', 'b']])


def test_matcher_rejects_invented_event_ids_after_wire_enum_removal(monkeypatch):
    from test_recommendation_scan import scan_fixture
    _, store, plan, _, _, _ = scan_fixture(monkeypatch)
    events = [{'eventId': 'event-known', **observation()}]
    def request(*args):
        return scan.MatchResponse(matches=[{'eventId': 'event-invented', 'relevance': 100}])
    selected, failures = scan._match_events(store, plan, 0, events, 'a' * 64, lambda: None, request)
    assert selected == [] and failures == ['MODEL_RESPONSE_INVALID']
