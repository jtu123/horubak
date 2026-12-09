"""The shared E4 path retains SFR-007 verified candidates on a late fatal limit."""
import pytest

import recommendation_refinement as refinement
import recommendation_relations as relations
from test_recommendation_e4_integration import e4_setup, model, run
from test_recommendation_scan import observation_payload
from tracking_worker import TrackingFailure


@pytest.mark.parametrize('code', ['INPUT_TOKEN_LIMIT', 'PROVIDER_REJECTED'])
@pytest.mark.parametrize('failure_number', [1, 2])
def test_temporal_fatal_limit_only_partializes_already_verified_candidates(monkeypatch, code, failure_number):
    values = e4_setup(monkeypatch)
    calls = []
    base = model(calls)
    relation_attempts = []

    def request(store, plan, pack, schema, instruction, extra, fps, guard, *, query=None):
        if schema is relations.TemporalContextResponse:
            relation_attempts.append(extra['actionId'])
            if len(relation_attempts) == failure_number:
                raise TrackingFailure(code, '고정 응답의 후속 공급자/입력 상한')
        response = base(store, plan, pack, schema, instruction, extra, fps, guard, query=query)
        if schema is refinement.LocalDiscoveryResponse:
            event = observation_payload(pack, 66., 68.)
            event['action'] = 'prepare'
            response.events.append(refinement.LocalObservation.model_validate(event))
        return response

    if failure_number == 1:
        with pytest.raises(TrackingFailure) as failure:
            run(values, request)
        assert failure.value.code == code
        assert not any('/temporal-relation-' in path for path in values[0].objects)
    else:
        result = run(values, request)
        assert result['errorCode'] == result['stopReason'] == code
        assert len(result['candidates']) == 1 and result['evaluationMedia']
        assert sum('/temporal-relation-' in path for path in values[0].objects) == 1
    assert len(relation_attempts) == failure_number
    assert not values[2]['held']
