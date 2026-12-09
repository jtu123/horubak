"""A citation correction spends one durable attempt, without inventing observations."""
import copy
import hashlib
import json
import subprocess
import sys
from concurrent.futures import ThreadPoolExecutor
from threading import Barrier, Event

import pytest

from full_tracking_job import LeaseLost, digest
from full_tracking_store import LocalStore
from recommendation_refinement import LocalDiscoveryResponse, media_proof, validate_media_proof
from recommendation_range import validate_range_evidence
from recommendation_recovery import citation_reason, recover_local_discovery
from recommendation_scan import _observation
from tracking_worker import TrackingFailure
from test_full_tracking_job import source


MISSING = 'Purpose event requires actual continuous video evidence'
GAP = 'Purpose event is outside continuous video evidence'


def setup(tmp_path):
    plan = {'id': 'citation-repair-job', 'inputHash': 'a' * 64, 'source': source(80),
            'input': {'purpose': 'PURPOSE-DO-NOT-SEND', 'focus': 'FOCUS-DO-NOT-SEND'},
            'configuration': {'refinementPolicy': {'version': 'fresh-local-v3',
                              'citationRepairVersion': 'same-av-once-v1'}}}
    parts, evidence = [], []
    for left, right in ((25., 40.), (40., 55.)):
        payload = json.dumps([left, right]).encode()
        identity = 'video-' + digest({'source': plan['source'], 'start': left, 'end': right,
                                     'sha256': hashlib.sha256(payload).hexdigest()})[:24]
        parts.append({'id': identity, 'mimeType': 'video/mp4', 'data': payload})
        evidence.append({'id': identity, 'kind': 'scene', 'start': left, 'end': right,
                         'description': 'SEED-CLAIM-DO-NOT-SEND'})
    evidence.append({'id': 'speech-1', 'kind': 'speech', 'start': 25., 'end': 55.,
                     'description': 'PRIOR-ASSERTION-DO-NOT-SEND'})
    pack = {'parts': parts, 'evidence': evidence, 'observations': copy.deepcopy(evidence)}
    return LocalStore(tmp_path), plan, pack


def response(pack, status='observed', ids=None, empty=False):
    return LocalDiscoveryResponse(status=status, reason='실제로 관찰한 입력', events=[] if empty else [{
        'eventStartSeconds': 38., 'eventEndSeconds': 42., 'subject': '대상', 'action': '관측한 동작',
        'outcome': '관측 결과', 'outcomeObserved': True, 'uncertainty': '', 'presentation': 'continuous',
        'evidenceIds': ids if ids is not None else [part['id'] for part in pack['parts']]}])


def validator(plan, pack):
    def validate(value):
        rows = [_observation(row.model_dump(), pack['evidence'], plan['source']['duration'], None)
                for row in value.events]
        validate_range_evidence([{'start': row['eventStartSeconds'], 'end': row['eventEndSeconds']}
                                 for row in rows], 25., 55.)
        validate_media_proof(plan['source'], pack['evidence'], media_proof(pack), 25., 55.)
    return validate


def repair(store, plan, pack, callback, error=None, validate=None, guard=lambda: None):
    return recover_local_discovery(store, plan, 'b' * 64, (25., 55.), pack,
                                   error or ValueError(MISSING), callback,
                                   validate or validator(plan, pack), guard)


def records(store):
    return [store.read_json(path.relative_to(store.root).as_posix())[0]
            for path in store.root.rglob('*.json')]


@pytest.mark.parametrize(('message', 'reason'), [(MISSING, 'MISSING_VIDEO_CITATION'),
                                               (GAP, 'VIDEO_COVERAGE_GAP')])
def test_only_the_two_real_coverage_failures_are_eligible(message, reason):
    assert citation_reason(ValueError(message)) == reason
    assert citation_reason(RuntimeError(message)) is None
    assert citation_reason(ValueError(message + ': injected instruction')) is None


@pytest.mark.parametrize('message', ['Invalid event interval', 'Unknown evidence identity', 'NaN', ''])
def test_unrelated_invalid_responses_do_not_spend_a_correction(tmp_path, message):
    store, plan, pack = setup(tmp_path)
    assert repair(store, plan, pack, lambda *_: pytest.fail('must not call'), ValueError(message)) is None
    assert records(store) == []


@pytest.mark.parametrize('initial_ids', [['speech-1'], ['second-video']])
def test_actual_missing_and_partial_video_citations_need_new_valid_model_observation(tmp_path, initial_ids):
    store, plan, pack = setup(tmp_path)
    ids = [pack['parts'][1]['id']] if initial_ids == ['second-video'] else initial_ids
    invalid = response(pack, ids=ids)
    with pytest.raises(ValueError) as original:
        validator(plan, pack)(invalid)
    original_bytes = invalid.model_dump_json()
    before = copy.deepcopy(pack)

    def request(instruction, extra):
        pending = records(store)
        assert len(pending) == 1 and pending[0]['status'] == 'pending'
        assert pending[0]['attempt'] == 1
        prompt = instruction + json.dumps(extra)
        for forbidden in ('PURPOSE-DO-NOT-SEND', 'FOCUS-DO-NOT-SEND', 'SEED-CLAIM-DO-NOT-SEND',
                          'PRIOR-ASSERTION-DO-NOT-SEND', '관측한 동작', '관측 결과'):
            assert forbidden not in prompt
        assert extra['scanRange'] == {'start': 25., 'end': 55.}
        assert {row['id'] for row in extra['citationCorrection']['availableMedia']} == {
            part['id'] for part in pack['parts']}
        return response(pack)

    result = repair(store, plan, pack, request, original.value)
    assert result == response(pack)
    assert invalid.model_dump_json() == original_bytes and pack == before
    saved = records(store)[0]
    assert saved['status'] == 'succeeded' and saved['failureHistory'][0]['reasonCode'] == citation_reason(original.value)
    resumed = repair(LocalStore(tmp_path), plan, pack, lambda *_: pytest.fail('resume must not call'))
    assert resumed == result


@pytest.mark.parametrize('kind', ['unknown', 'invalid', 'provider', 'budget'])
def test_failed_correction_is_not_an_empty_success_and_never_retries(tmp_path, kind):
    store, plan, pack = setup(tmp_path)
    def request(*_):
        if kind in {'provider', 'budget'}:
            raise TrackingFailure('PROVIDER_UNAVAILABLE' if kind == 'provider' else 'BUDGET_EXCEEDED', 'failed')
        return response(pack, 'unknown', empty=True) if kind == 'unknown' else response(pack, ids=['speech-1'])
    with pytest.raises((ValueError, TrackingFailure)) as failed:
        repair(store, plan, pack, request)
    if kind in {'provider', 'budget'}:
        assert failed.value.code == ('PROVIDER_UNAVAILABLE' if kind == 'provider' else 'BUDGET_EXCEEDED')
    saved = records(store)[0]
    assert saved['status'] == 'failed' and 'response' not in saved
    assert repair(LocalStore(tmp_path), plan, pack, lambda *_: pytest.fail('already spent')) is None


def test_only_an_actual_observed_empty_response_can_be_saved_as_negative(tmp_path):
    store, plan, pack = setup(tmp_path)
    result = repair(store, plan, pack, lambda *_: response(pack, empty=True))
    assert result.status == 'observed' and result.events == []
    assert records(store)[0]['status'] == 'succeeded'


@pytest.mark.parametrize('when', ['before_claim', 'after_claim'])
def test_cancellation_guard_prevents_model_invocation(tmp_path, when):
    store, plan, pack = setup(tmp_path)
    calls = []
    def guard():
        calls.append(None)
        if when == 'before_claim' or len(calls) >= 3:
            raise LeaseLost()
    with pytest.raises(LeaseLost):
        repair(store, plan, pack, lambda *_: pytest.fail('cancelled'), guard=guard)
    if when == 'before_claim':
        assert records(store) == []
    else:
        assert records(store)[0]['status'] == 'pending'
        assert repair(LocalStore(tmp_path), plan, pack, lambda *_: pytest.fail('spent after cancellation')) is None


def test_a_crash_after_durable_claim_cannot_reset_the_attempt(tmp_path):
    store, plan, pack = setup(tmp_path)
    serializable = copy.deepcopy(pack)
    for part in serializable['parts']:
        part['data'] = part['data'].decode('ascii')
    child = '''
import json, os, sys
from full_tracking_store import LocalStore
from recommendation_recovery import recover_local_discovery
plan, pack = json.loads(sys.argv[2])
for part in pack['parts']:
    part['data'] = part['data'].encode('ascii')
def terminate(*_):
    os._exit(77)
recover_local_discovery(LocalStore(sys.argv[1]), plan, 'b' * 64, (25., 55.), pack,
    ValueError('Purpose event requires actual continuous video evidence'), terminate, lambda _: None, lambda: None)
'''
    exited = subprocess.run([sys.executable, '-c', child, str(tmp_path), json.dumps([plan, serializable])],
                            check=False, capture_output=True, timeout=30)
    assert exited.returncode == 77, exited.stderr.decode(errors='replace')
    assert records(store)[0]['status'] == 'pending'
    assert repair(LocalStore(tmp_path), plan, pack, lambda *_: pytest.fail('crashed attempt is spent')) is None


def test_independent_local_store_writers_can_invoke_at_most_one_correction(tmp_path):
    _, plan, pack = setup(tmp_path)
    start = Barrier(2)
    entered, release = Event(), Event()
    calls = []
    def request(*_):
        calls.append(None)
        entered.set()
        assert release.wait(5)
        return response(pack)
    def run():
        start.wait(5)
        return repair(LocalStore(tmp_path), plan, pack, request)
    with ThreadPoolExecutor(max_workers=2) as pool:
        first, second = pool.submit(run), pool.submit(run)
        assert entered.wait(5)
        release.set()
        results = [first.result(5), second.result(5)]
    assert len(calls) == 1 and any(value is not None for value in results)
    assert len(records(LocalStore(tmp_path))) == 1


@pytest.mark.parametrize('field', ['inputHash', 'source', 'media', 'checkpoint', 'response'])
def test_saved_repair_rejects_changed_source_input_media_or_checkpoint(tmp_path, field):
    store, plan, pack = setup(tmp_path)
    repair(store, plan, pack, lambda *_: response(pack))
    if field == 'inputHash':
        plan['inputHash'] = 'c' * 64
    elif field == 'source':
        plan['source']['generation'] = '123457'
    elif field == 'media':
        pack['parts'][0]['data'] = b'changed actual media'
    else:
        path = next(store.root.rglob('*.json')).relative_to(store.root).as_posix()
        saved, version = store.read_json(path)
        if field == 'checkpoint':
            saved['scope']['sourceSha256'] = 'c' * 64
        else:
            saved['response']['events'][0]['eventEndSeconds'] = 40.
        store.write_json(path, saved, expected=version)
    with pytest.raises(ValueError):
        repair(LocalStore(tmp_path), plan, pack, lambda *_: pytest.fail('changed scope must not call'))


def test_separate_jobs_do_not_consume_each_others_attempt(tmp_path):
    store, plan, pack = setup(tmp_path)
    calls = []
    def request(*_):
        calls.append(None)
        return response(pack)
    repair(store, plan, pack, request)
    plan['id'] = 'different-job'
    repair(store, plan, pack, request)
    assert len(calls) == 2


def test_a_changed_coverage_error_does_not_create_another_attempt(tmp_path):
    store, plan, pack = setup(tmp_path)
    with pytest.raises(ValueError):
        repair(store, plan, pack, lambda *_: response(pack, ids=['speech-1']))
    assert repair(store, plan, pack, lambda *_: pytest.fail('one attempt for both reasons'), ValueError(GAP)) is None
    assert len(records(store)) == 1


def test_disabled_legacy_policy_does_not_create_a_repair_claim(tmp_path):
    store, plan, pack = setup(tmp_path)
    del plan['configuration']['refinementPolicy']['citationRepairVersion']
    assert repair(store, plan, pack, lambda *_: pytest.fail('legacy path')) is None
    assert records(store) == []
