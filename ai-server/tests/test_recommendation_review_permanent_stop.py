"""A durable permanent stop outranks earlier retryable window failures."""
import copy

import pytest

import recommendation_job as jobs
import recommendation_refinement as refinement
import recommendation_scan as scan
from full_tracking_job import LeaseLost
from test_recommendation_continuous_job import operator_env
from test_recommendation_review_p2 import _job_transport
from test_recommendation_scan import event_payload, matched_response, observation_payload
from tracking_worker import TrackingFailure


@pytest.mark.parametrize('selected', [None, {'startSeconds': 150, 'endSeconds': 650}])
@pytest.mark.parametrize('refined', [False, True])
@pytest.mark.parametrize('crash_at', [None, 'checkpoint', 'progress'])
def test_late_permanent_stop_cannot_resume_past_earlier_retryable_window(operator_env, monkeypatch, selected, refined, crash_at):
    store, identity, _ = _job_transport(monkeypatch, operator_env, selected, refined, None)
    calls, transient_sent, target_calls = [], False, 0
    original_write, crashed = store.write_json, False

    def write(path, value, expected=None):
        nonlocal crashed
        version = original_write(path, value, expected)
        permanent_checkpoint = (path == jobs.key(identity, 'checkpoint.json')
                                and any(row['errorCode'] == 'PROVIDER_REJECTED' for row in value['manifest']))
        permanent_progress = (path == jobs.key(identity, 'state.json')
                              and any(row['code'] == 'PROVIDER_REJECTED' for row in value['failedRanges']))
        if not crashed and ((crash_at == 'checkpoint' and permanent_checkpoint)
                            or (crash_at == 'progress' and permanent_progress)):
            crashed = True
            raise LeaseLost('permanent checkpoint committed before runner stopped')
        return version

    def request(store, plan, pack, schema, instruction, extra, fps, guard):
        nonlocal transient_sent, target_calls
        calls.append((schema.__name__, copy.deepcopy(extra)))
        if schema in {scan.ScanResponse, refinement.LocalDiscoveryResponse}:
            if schema is scan.ScanResponse and not transient_sent:
                transient_sent = True
                raise TrackingFailure('PROVIDER_RETRYABLE', '한 번의 임시 조사 오류')
            left, right = extra['scanRange'].values()
            rows = [observation_payload(pack, start, end)
                    for start, end in [(160, 162), (178, 180), (460, 462), (478, 480), (610, 612)]
                    if left <= start < end <= right]
            if schema is scan.ScanResponse:
                return schema(events=rows)
            return schema(status='observed', events=rows, reason='고정 원본 관측')
        if schema is scan.MatchResponse:
            return matched_response(scan, extra)
        if schema is refinement.ActionGateResponse:
            return schema(status='direct', action={
                'eventStartSeconds': extra['anchorRange']['start'],
                'eventEndSeconds': extra['anchorRange']['end'],
                'observation': '실제 타깃에서 관측한 합성 직접 행동',
                'evidenceIds': [ref['id'] for ref in pack['evidence'] if ref['id'].startswith('video-')]},
                reason='합성 직접 행동 확인')
        if schema is refinement.ContextResponse:
            interval = extra['actionRange']
        else:
            interval = extra['anchorRange'] if refined else extra['eventRange']
        if 300 <= interval['start'] < 600:
            target_calls += 1
            if target_calls == 2:
                raise TrackingFailure('PROVIDER_REJECTED', '후속 검증의 영구 거부')
        if schema is refinement.ContextResponse:
            return schema(status='match', title='같은 행동의 합성 문맥', reason='실제 타깃 행동 문맥 확인',
                          evidenceIds=[item for item in pack['evidenceRoles']['target'] if item.startswith('video-')])
        event = event_payload(pack, interval['start'], interval['end'])
        if refined:
            event['evidenceIds'] = [item for item in pack['evidenceRoles']['target'] if item.startswith('video-')]
            return schema(status='match', event=event, reason='독립 타깃 AV')
        return schema(matchesPurpose=True, event=event)

    monkeypatch.setattr(scan, 'request', request)
    monkeypatch.setattr(store, 'write_json', write)
    result = jobs.run_job(store, identity)
    if crash_at is not None:
        assert crashed and result['state'] == 'running' and result['resultVersion'] == 0
        before_recovery = len(calls)
        result = jobs.run_job(store, identity)
        assert len(calls) == before_recovery, 'Queue redelivery must not restart a permanent provider stop'
    assert result['state'] == 'partial' and result['error']['code'] == 'PROVIDER_REJECTED'
    assert {row['code'] for row in result['failedRanges']} == {'PROVIDER_RETRYABLE', 'PROVIDER_REJECTED'}
    assert result['candidateCount'] > 0 and result['resultVersion'] == 1
    assert result['completedChunks'] == 0 and result['analyzedRanges'] == []
    published = jobs.read_result(store, identity, 1)
    before = len(calls)
    assert not result['resumeAllowed']
    with pytest.raises(ValueError, match='not resumable'):
        jobs.resume_job(store, identity)
    assert jobs.run_job(store, identity) == result
    assert len(calls) == before and jobs.read_result(store, identity) == published
    assert all(extra['scanRange']['end'] <= 605 for name, extra in calls if name == 'ScanResponse')
    if refined:
        assert any(name == 'ActionGateResponse' for name, _ in calls)
        assert any(name == 'ContextResponse' for name, _ in calls)
    # The immutable error chunk remains authoritative if transient state is replaced.
    jobs.update_state(store, identity, {'state': 'cancelled', 'error': None, 'failedRanges': []})
    assert not jobs.job_status(store, identity)['resumeAllowed']
    with pytest.raises(ValueError, match='not resumable'):
        jobs.resume_job(store, identity)
    assert len(calls) == before and jobs.read_result(store, identity) == published
