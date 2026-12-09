import copy
import uuid

import pytest

from recommendation_scan import scan_spans, candidate_bounds, event_owned


def test_continuous_scans_cover_goal_and_save_outside_old_central_excerpt():
    spans = scan_spans(0, 262.757007, 262.757007)
    for event in [(57.7, 59.6), (178, 180)]:
        assert any(left <= event[0] < event[1] <= right for left, right in spans)
    assert spans[0][0] == 0 and spans[-1][1] == 262.757007
    assert all(0 < end - start <= 20 for start, end in spans)


def test_outer_boundary_event_has_continuous_context_and_single_owner():
    for start, end in [(0, 300), (300, 600)]:
        assert any(left <= 299 < 301 <= right for left, right in scan_spans(start, end, 600))
    assert not event_owned(299, 301, 0, 300)
    assert event_owned(299, 301, 300, 600)


@pytest.mark.parametrize('duration,event', [(30, (0, 1)), (31, (30, 31)), (301, (300, 301))])
def test_candidate_bounds_keep_tail_and_source_times(duration, event):
    start, end = candidate_bounds(*event, duration)
    assert 0 <= start <= event[0] < event[1] <= end <= duration
    assert end - start == 30


def scan_fixture(monkeypatch):
    import uuid
    import recommendation_scan as scan
    from test_full_tracking_job import MemoryStore, source
    store = MemoryStore()
    plan = {'id': str(uuid.uuid4()), 'inputHash': 'b' * 64, 'source': source(262.757007),
            'input': {'purpose': '관측된 사건', 'signals': ['visual'], 'targetCount': 2},
            'transcript': None, 'tracking': None,
            'configuration': {'coverage': {'version': 'continuous-events-v1'}, 'capabilities': ['video']}}
    locks = {'held': False, 'collections': 0}
    def acquire():
        assert not locks['held']
        locks['held'] = True
    def release():
        assert locks['held']
        locks['held'] = False
    def collect(store, source, ranges, config, guard):
        assert locks['held']
        locks['collections'] += 1
        refs = [{'id': f'video-{left}', 'kind': 'scene', 'start': left, 'end': right, 'description': '실제 발췌'} for left, right in ranges]
        return {'parts': [{'id': ref['id'], 'mimeType': 'video/mp4', 'data': b'local-fake-only'} for ref in refs],
                'evidence': refs, 'observations': refs}
    monkeypatch.setattr(scan, 'collect_event_media', collect)
    return scan, store, plan, locks, acquire, release


def event_payload(pack, start=178, end=180):
    return {'eventStartSeconds': start, 'eventEndSeconds': end, 'title': '직접 관측한 사건',
            'observation': '대상 행동과 결과를 직접 확인했습니다.', 'reason': '요청한 사건을 영상으로 확인했습니다.',
            'evidenceIds': [ref['id'] for ref in pack['evidence'] if ref['id'].startswith('video-')]}


def observation_payload(pack, start=178, end=180):
    event = event_payload(pack, start, end)
    return {name: event[name] for name in ('eventStartSeconds', 'eventEndSeconds', 'evidenceIds')} | {
        'subject': '관측한 대상', 'action': '대상이 행동합니다.', 'outcome': '직접 보이는 결과입니다.',
        'outcomeObserved': True, 'uncertainty': '', 'presentation': 'continuous'}


def matched_response(scan, extra):
    return scan.MatchResponse(matches=[{'eventId': row['eventId'], 'relevance': 100 - index}
                                      for index, row in enumerate(extra['observations'])])


def test_continuous_collect_preserves_bounded_optional_tracking_dependency(monkeypatch):
    from test_recommendation_dependencies import dependency
    scan, store, plan, locks, acquire, release = scan_fixture(monkeypatch)
    windows = [{'tracks': [{'id': f'subject-{index}', 'label': '피사체',
                           'observations': [{'time': stamp} for stamp in [0, 49.8, 55, 65, 90]]}
                          for index in range(100)]}]
    _, source, reference = dependency(monkeypatch, windows, duration=60)
    # Keep a long-lived track crossing both excerpt boundaries, with only actual in-range samples cited.
    plan['source'], plan['tracking'] = source, reference
    pack = scan._collect(store, plan, [(50, 55), (55, 60)], lambda: None, acquire, release)
    refs = [row for row in pack['evidence'] if row['id'].startswith('track-')]
    assert len(refs) == 24
    assert all(row['start'] == 50 and row['end'] == 55.5 for row in refs)
    assert all('표본 추적이며 신원/사건 인식이 아닙니다.' in row['description'] for row in refs)
    assert not locks['held']


def test_whole_video_scans_and_verifies_goal_outside_old_excerpt_and_reuses_checkpoint(monkeypatch):
    scan, store, plan, locks, acquire, release = scan_fixture(monkeypatch)
    calls = []
    def request(store, plan, pack, schema, instruction, extra, fps, guard):
        assert not locks['held'], 'Provider wait retained CPU lease'
        calls.append((schema.__name__, fps))
        if schema is scan.ScanResponse:
            interval = extra['scanRange']
            events = [observation_payload(pack)] if interval['start'] <= 178 < 180 <= interval['end'] else []
            return schema(events=events)
        if schema is scan.MatchResponse:
            return matched_response(scan, extra)
        return schema(matchesPurpose=True, event=event_payload(pack))
    result = scan.generate_chunk(store, plan, 'a' * 64, 0, 0, plan['source']['duration'], lambda: None,
                                 acquire, release, request)
    assert result['errorCode'] is None and len(result['candidates']) == 1
    item = result['candidates'][0]
    assert item['startSeconds'] <= 178 < 180 <= item['endSeconds']
    assert [fps for kind, fps in calls if kind == 'ScanResponse'] == [4] * 18
    assert calls[-1] == ('VerificationResponse', 3)
    count, collections = len(calls), locks['collections']
    again = scan.generate_chunk(store, plan, 'a' * 64, 0, 0, plan['source']['duration'], lambda: None,
                                acquire, release, request)
    assert again == result and len(calls) == count and locks['collections'] == collections


def test_independent_recheck_rejects_requested_event_hallucination(monkeypatch):
    scan, store, plan, locks, acquire, release = scan_fixture(monkeypatch)
    def request(store, plan, pack, schema, instruction, extra, fps, guard):
        if schema is scan.ScanResponse:
            interval = extra['scanRange']
            return schema(events=[observation_payload(pack)] if interval['start'] <= 178 < 180 <= interval['end'] else [])
        if schema is scan.MatchResponse:
            return matched_response(scan, extra)
        return schema(matchesPurpose=False, event=None)
    result = scan.generate_chunk(store, plan, 'a' * 64, 0, 0, plan['source']['duration'], lambda: None,
                                 acquire, release, request)
    assert result['candidates'] == []
    assert result['errorCode'] is None


def test_new_purpose_reuses_source_facts_but_matches_and_verifies_again(monkeypatch):
    scan, store, plan, locks, acquire, release = scan_fixture(monkeypatch)
    calls = []
    def request(store, current, pack, schema, instruction, extra, fps, guard):
        calls.append((current['id'], schema.__name__))
        if schema is scan.ScanResponse:
            interval = extra['scanRange']
            return schema(events=[observation_payload(pack)] if interval['start'] <= 178 < 180 <= interval['end'] else [])
        if schema is scan.MatchResponse:
            return matched_response(scan, extra)
        assert set(extra) == {'candidateRange', 'eventRange'}
        return schema(matchesPurpose=True, event=event_payload(pack))
    first = scan.generate_chunk(store, plan, 'a' * 64, 0, 0, plan['source']['duration'], lambda: None,
                                acquire, release, request)
    collections = locks['collections']
    next_plan = copy.deepcopy(plan)
    next_plan.update(id=str(uuid.uuid4()), inputHash='c' * 64)
    next_plan['input'].update(purpose='별도 목적', focus='다른 초점')
    second = scan.generate_chunk(store, next_plan, 'a' * 64, 0, 0, plan['source']['duration'], lambda: None,
                                 acquire, release, request)
    assert first['candidates'] and second['candidates']
    assert [kind for job, kind in calls if job == next_plan['id']] == ['MatchResponse', 'VerificationResponse']
    assert locks['collections'] == collections + 1
    # Owner/source version/model changes must not reuse another source's observations.
    other_owner = copy.deepcopy(next_plan)
    other_owner['source']['objectKey'] = other_owner['source']['objectKey'].replace('/owner/', '/other-owner/') + '-other-owner'
    other_owner.update(id=str(uuid.uuid4()), inputHash='d' * 64)
    scan.generate_chunk(store, other_owner, 'a' * 64, 0, 0, plan['source']['duration'], lambda: None,
                        acquire, release, request)
    assert sum(kind == 'ScanResponse' for job, kind in calls if job == other_owner['id']) == 18


@pytest.mark.parametrize('change', ['generation', 'sha', 'owner', 'transcript', 'tracking', 'model', 'thinking', 'signals'])
def test_neutral_cache_fingerprint_isolates_source_and_actual_generation_inputs(monkeypatch, change):
    scan, _, plan, _, _, _ = scan_fixture(monkeypatch)
    original = scan.source_fingerprint(plan, 'a' * 64)
    changed = copy.deepcopy(plan)
    sha = 'a' * 64
    if change == 'generation':
        changed['source']['generation'] = 'other-version'
    elif change == 'sha':
        sha = 'b' * 64
    elif change == 'owner':
        changed['source']['objectKey'] += '-other-owner'
    elif change == 'transcript':
        changed['input']['signals'].append('speech')
        changed['transcript'] = {'jobId': str(uuid.uuid4()), 'sourceSha256': sha}
    elif change == 'tracking':
        changed['tracking'] = {'jobId': str(uuid.uuid4()), 'sourceSha256': sha}
    elif change == 'model':
        changed['configuration']['model'] = 'other-model'
    elif change == 'thinking':
        changed['configuration']['thinkingLevel'] = 'low'
    else:
        changed['input']['signals'].append('music')
    assert scan.source_fingerprint(changed, sha) != original
    changed = copy.deepcopy(plan)
    changed['configuration'].update(maxCalls=1, maxCostUsd=.1, ownerDailyCalls=1)
    changed['input'].update(purpose='별도 목적', focus='다른 초점', targetCount=5)
    changed.update(id=str(uuid.uuid4()), inputHash='e' * 64)
    assert scan.source_fingerprint(changed, 'a' * 64) == original


def test_shared_cache_hit_still_checks_dependency_completion(monkeypatch):
    from tracking_worker import TrackingFailure
    scan, store, plan, locks, acquire, release = scan_fixture(monkeypatch)
    plan['input']['signals'].append('speech')
    plan['transcript'] = {'jobId': str(uuid.uuid4()), 'sourceSha256': 'a' * 64}
    invalid = False
    def dependencies(*args, **kwargs):
        if invalid:
            raise TrackingFailure('DEPENDENCY_CHANGED', '의존 작업 변경')
        return []
    monkeypatch.setattr(scan, 'dependency_evidence', dependencies)
    def request(*args):
        return scan.ScanResponse(events=[])
    scan.generate_chunk(store, plan, 'a' * 64, 0, 0, plan['source']['duration'], lambda: None,
                        acquire, release, request)
    collections = locks['collections']
    invalid = True
    with pytest.raises(TrackingFailure) as error:
        scan.generate_chunk(store, plan, 'a' * 64, 0, 0, plan['source']['duration'], lambda: None,
                            acquire, release, request)
    assert error.value.code == 'DEPENDENCY_CHANGED'
    assert locks['collections'] == collections


def test_duplicate_neutral_facts_do_not_consume_verification_slots(monkeypatch):
    scan, store, plan, locks, acquire, release = scan_fixture(monkeypatch)
    verified = []
    def request(store, plan, pack, schema, instruction, extra, fps, guard):
        if schema is scan.ScanResponse:
            interval = extra['scanRange']
            events = [observation_payload(pack)] * 3 if interval['start'] <= 178 < 180 <= interval['end'] else []
            return schema(events=events)
        if schema is scan.MatchResponse:
            assert len(extra['observations']) == 1
            return matched_response(scan, extra)
        verified.append(extra)
        return schema(matchesPurpose=True, event=event_payload(pack))
    result = scan.generate_chunk(store, plan, 'a' * 64, 0, 0, plan['source']['duration'], lambda: None,
                                 acquire, release, request)
    assert len(result['candidates']) == len(verified) == 1


def test_all_eight_selected_events_are_verified_before_five_candidate_publication(monkeypatch):
    scan, store, plan, locks, acquire, release = scan_fixture(monkeypatch)
    verified, persisted = [], []
    plan['configuration']['evaluation'] = {'enabled': True}
    monkeypatch.setattr(scan, 'preserve_media', lambda *args: persisted.append(args[4]) or [])
    def request(store, plan, pack, schema, instruction, extra, fps, guard):
        if schema is scan.ScanResponse:
            left, right = extra['scanRange']['start'], extra['scanRange']['end']
            return schema(events=[observation_payload(pack, left + 1, left + 2)] if right - left >= 2 else [])
        if schema is scan.MatchResponse:
            assert len(extra['observations']) <= 8
            return matched_response(scan, extra)
        verified.append(extra)
        return schema(matchesPurpose=True, event=event_payload(pack, extra['eventRange']['start'], extra['eventRange']['end']))
    result = scan.generate_chunk(store, plan, 'a' * 64, 0, 0, plan['source']['duration'], lambda: None,
                                 acquire, release, request)
    assert len(verified) == 8 and len(result['candidates']) == len(persisted) == 5


@pytest.mark.parametrize('duplicate', [False, True])
def test_purpose_matcher_cannot_invent_or_duplicate_neutral_event_ids(monkeypatch, duplicate):
    scan, store, plan, locks, acquire, release = scan_fixture(monkeypatch)
    def request(store, plan, pack, schema, instruction, extra, fps, guard):
        if schema is scan.ScanResponse:
            interval = extra['scanRange']
            return schema(events=[observation_payload(pack)] if interval['start'] <= 178 < 180 <= interval['end'] else [])
        if schema is scan.MatchResponse:
            event_id = extra['observations'][0]['eventId'] if duplicate else 'invented-event'
            return schema(matches=[{'eventId': event_id, 'relevance': 100}] * (2 if duplicate else 1))
        raise AssertionError('Invalid matcher output reached provider verification')
    result = scan.generate_chunk(store, plan, 'a' * 64, 0, 0, plan['source']['duration'], lambda: None,
                                 acquire, release, request)
    assert result['errorCode'] == 'MODEL_RESPONSE_INVALID' and result['candidates'] == []


def test_false_overlapping_proposal_cannot_hide_later_verified_event(monkeypatch):
    scan, store, plan, locks, acquire, release = scan_fixture(monkeypatch)
    verification_ranges = []
    def request(store, plan, pack, schema, instruction, extra, fps, guard):
        if schema is scan.ScanResponse:
            interval = extra['scanRange']
            if interval['start'] <= 170 < 182 <= interval['end']:
                wrong = observation_payload(pack, 170, 182)
                return schema(events=[wrong, observation_payload(pack)])
            return schema(events=[])
        if schema is scan.MatchResponse:
            return matched_response(scan, extra)
        verification_ranges.append([(ref['start'], ref['end']) for ref in pack['evidence']])
        assert 'proposedObservation' not in extra
        confirmed = extra['eventRange']['start'] != 170
        return schema(matchesPurpose=confirmed, event=event_payload(pack) if confirmed else None)
    result = scan.generate_chunk(store, plan, 'a' * 64, 0, 0, plan['source']['duration'], lambda: None,
                                 acquire, release, request)
    assert len(result['candidates']) == 1 and len(verification_ranges) == 2
    assert result['candidates'][0]['startSeconds'] <= 178 < 180 <= result['candidates'][0]['endSeconds']
    assert all(len(ranges) == 2 and ranges[0][1] == ranges[1][0]
               and sum(right - left for left, right in ranges) == 30 for ranges in verification_ranges)


def test_central_excerpt_cannot_support_outside_goal_and_unknown_evidence():
    import recommendation_scan as scan
    pack = {'evidence': [{'id': 'video-center', 'start': 121, 'end': 141}]}
    with pytest.raises(ValueError, match='outside continuous video'):
        scan._event(event_payload(pack), pack['evidence'], 263)
    value = event_payload(pack, 125, 130)
    value['evidenceIds'] = ['invented']
    with pytest.raises(ValueError, match='Unknown'):
        scan._event(value, pack['evidence'], 263)
    with pytest.raises(ValueError):
        scan.VerificationResponse(matchesPurpose=True)
    audio = {'evidence': [{'id': 'audio-one', 'start': 0, 'end': 20}]}
    value = event_payload(audio, 1, 1.0001)
    value['evidenceIds'] = ['audio-one']
    with pytest.raises(ValueError, match='actual continuous video'):
        scan._event(value, audio['evidence'], 263)
    value = event_payload(pack, 125, 130)
    value['eventStartSeconds'] = True
    with pytest.raises(ValueError):
        scan._event(value, pack['evidence'], 263)
    with pytest.raises(ValueError, match='outside continuous video'):
        scan._event(event_payload(pack, 125, 141.0005), pack['evidence'], 263)


def test_failed_subwindow_is_retried_and_never_marked_full_success(monkeypatch):
    from tracking_worker import TrackingFailure
    scan, store, plan, locks, acquire, release = scan_fixture(monkeypatch)
    failed = False
    calls = []
    def request(store, plan, pack, schema, instruction, extra, fps, guard):
        nonlocal failed
        calls.append(extra)
        if extra['scanRange']['start'] == 45 and not failed:
            failed = True
            raise TrackingFailure('PROVIDER_RETRYABLE', 'local test failure')
        return schema(events=[])
    first = scan.generate_chunk(store, plan, 'a' * 64, 0, 0, plan['source']['duration'], lambda: None,
                                acquire, release, request)
    assert first['errorCode'] == 'PROVIDER_RETRYABLE'
    assert len(calls) == 18
    second = scan.generate_chunk(store, plan, 'a' * 64, 0, 0, plan['source']['duration'], lambda: None,
                                 acquire, release, request)
    assert second['errorCode'] is None and len(calls) == 19


@pytest.mark.parametrize('stage', ['ScanResponse', 'MatchResponse', 'VerificationResponse'])
@pytest.mark.parametrize('code', ['PROVIDER_REJECTED', 'CONFIG_CHANGED'])
def test_permanent_provider_or_configuration_errors_stop_each_stage_immediately(monkeypatch, stage, code):
    from tracking_worker import TrackingFailure
    scan, store, plan, locks, acquire, release = scan_fixture(monkeypatch)
    failed = []
    def request(store, plan, pack, schema, instruction, extra, fps, guard):
        if schema.__name__ == stage:
            failed.append(schema.__name__)
            raise TrackingFailure(code, '단일 영구 실패')
        if schema is scan.ScanResponse:
            left = extra['scanRange']['start']
            return schema(events=[observation_payload(pack, left + 1, left + 2)])
        if schema is scan.MatchResponse:
            return matched_response(scan, extra)
        return schema(matchesPurpose=False)
    with pytest.raises(TrackingFailure) as error:
        scan.generate_chunk(store, plan, 'a' * 64, 0, 0, plan['source']['duration'], lambda: None,
                            acquire, release, request)
    assert error.value.code == code and len(failed) == 1
    assert not locks['held']


@pytest.mark.parametrize('stage,total', [('ScanResponse', 18), ('MatchResponse', 3), ('VerificationResponse', 8)])
def test_two_consecutive_provider_failures_stop_and_resume_reuses_successes(monkeypatch, stage, total):
    from tracking_worker import TrackingFailure
    scan, store, plan, locks, acquire, release = scan_fixture(monkeypatch)
    calls = 0
    failing = True
    def request(store, plan, pack, schema, instruction, extra, fps, guard):
        nonlocal calls
        if schema.__name__ == stage:
            calls += 1
            if failing and calls in {2, 3}:
                raise TrackingFailure('PROVIDER_RETRYABLE', '연속 공급자 오류')
        if schema is scan.ScanResponse:
            left = extra['scanRange']['start']
            return schema(events=[observation_payload(pack, left + 1, left + 2)])
        if schema is scan.MatchResponse:
            return matched_response(scan, extra)
        return schema(matchesPurpose=False)
    with pytest.raises(TrackingFailure) as error:
        scan.generate_chunk(store, plan, 'a' * 64, 0, 0, plan['source']['duration'], lambda: None,
                            acquire, release, request)
    assert error.value.code == 'PROVIDER_RETRYABLE' and calls == 3
    failing = False
    result = scan.generate_chunk(store, plan, 'a' * 64, 0, 0, plan['source']['duration'], lambda: None,
                                 acquire, release, request)
    assert result['errorCode'] is None and calls == total + 2


@pytest.mark.parametrize('stage', ['ScanResponse', 'MatchResponse', 'VerificationResponse'])
def test_successful_response_resets_consecutive_provider_failures(monkeypatch, stage):
    from tracking_worker import TrackingFailure
    scan, store, plan, locks, acquire, release = scan_fixture(monkeypatch)
    calls = 0
    def request(store, plan, pack, schema, instruction, extra, fps, guard):
        nonlocal calls
        if schema.__name__ == stage:
            calls += 1
            if calls in {1, 3}:
                raise TrackingFailure('PROVIDER_RETRYABLE', '분리된 공급자 오류')
        if schema is scan.ScanResponse:
            left = extra['scanRange']['start']
            return schema(events=[observation_payload(pack, left + 1, left + 2)])
        if schema is scan.MatchResponse:
            return matched_response(scan, extra)
        return schema(matchesPurpose=False)
    result = scan.generate_chunk(store, plan, 'a' * 64, 0, 0, plan['source']['duration'], lambda: None,
                                 acquire, release, request)
    assert result['errorCode'] == 'PROVIDER_RETRYABLE' and calls >= 3


def test_source_cache_hit_resets_consecutive_provider_failures(monkeypatch):
    from tracking_worker import TrackingFailure
    scan, store, plan, locks, acquire, release = scan_fixture(monkeypatch)
    scan.generate_chunk(store, plan, 'a' * 64, 0, 0, plan['source']['duration'], lambda: None,
                        acquire, release, lambda *args: scan.ScanResponse(events=[]))
    for path, (record, _) in list(store.objects.items()):
        if path.startswith('source-events/') and record['value']['range']['start'] in {0, 30}:
            del store.objects[path]
    calls = []
    def unavailable(*args):
        calls.append(True)
        raise TrackingFailure('PROVIDER_RETRYABLE', '공급자 오류')
    result = scan.generate_chunk(store, plan, 'a' * 64, 0, 0, plan['source']['duration'], lambda: None,
                                 acquire, release, unavailable)
    assert result['errorCode'] == 'PROVIDER_RETRYABLE' and len(calls) == 2


def test_unnamed_observation_can_reach_strict_identity_verification(monkeypatch):
    scan, store, plan, locks, acquire, release = scan_fixture(monkeypatch)
    plan['input']['purpose'] = '박진수가 발표를 마무리하는 장면'
    verified = []
    def request(store, plan, pack, schema, instruction, extra, fps, guard):
        if schema is scan.ScanResponse:
            left = extra['scanRange']['start']
            fact = observation_payload(pack, 178, 180)
            fact.update(subject='발표하는 사람', action='발표를 마무리한다.', outcome='청중이 박수친다.', uncertainty='발표자 이름은 확인되지 않는다.')
            return schema(events=[fact] if left == 165 else [])
        if schema is scan.MatchResponse:
            assert '잠정 후보' in instruction and '신원 불명확' in instruction
            return schema(matches=[{'eventId': extra['observations'][0]['eventId'], 'relevance': 40}])
        assert 'proposedObservation' not in extra
        verified.append(True)
        item = event_payload(pack)
        item['title'] = '박진수의 발표 마무리'
        return schema(matchesPurpose=True, event=item)
    result = scan.generate_chunk(store, plan, 'a' * 64, 0, 0, plan['source']['duration'], lambda: None,
                                 acquire, release, request)
    assert len(verified) == len(result['candidates']) == 1
    assert result['candidates'][0]['title'] == '박진수의 발표 마무리'


def test_sdk_count_and_generation_receive_identical_explicit_video_sampling(monkeypatch):
    import json
    from types import SimpleNamespace
    from recommendation_budget import usage
    from test_recommendation_contract import config as budget_config
    scan, store, plan, locks, acquire, release = scan_fixture(monkeypatch)
    plan['configuration'] = {**budget_config(), 'model': 'unit-test'}
    monkeypatch.setattr(scan, 'gemini_settings', lambda: ('unit-test-key-only', 'unit-test'))
    counted = []
    class Models:
        def count_tokens(self, *, model, contents):
            counted.extend(contents[2:])
            self.counted_schema = json.loads(contents[1].text)
            payload = json.loads(contents[2].text)
            assert 'purpose' not in payload and 'focus' not in payload
            media = [part for part in contents if part.inline_data is not None]
            assert media[0].video_metadata.fps == 4
            return SimpleNamespace(total_tokens=100)
        def generate_content(self, *, model, contents, config):
            assert counted == contents
            assert config.response_json_schema == self.counted_schema
            bounds = self.counted_schema['$defs']['Observation']['properties']
            assert json.loads(bounds['eventStartSeconds']['description'].split(': ', 1)[1]) == {'minimum': 0, 'maximum': 20}
            assert json.loads(bounds['eventEndSeconds']['description'].split(': ', 1)[1]) == {'exclusiveMinimum': 0, 'maximum': 20}
            assert json.loads(bounds['evidenceIds']['items']['description'].split(': ', 1)[1]) == ['video-one']
            assert 'minimum' not in bounds['eventStartSeconds'] and 'enum' not in bounds['evidenceIds']['items']
            assert config.automatic_continuation is False
            return SimpleNamespace(text=json.dumps({'events': []}),
                                   usage_metadata=SimpleNamespace(prompt_token_count=100, candidates_token_count=20))
    class Client:
        models = Models()
        def __enter__(self):
            return self
        def __exit__(self, *_):
            return False
    monkeypatch.setattr(scan.genai, 'Client', lambda **kwargs: Client())
    pack = {'parts': [{'id': 'video-one', 'mimeType': 'video/mp4', 'data': b'fake-only'}],
            'evidence': [{'id': 'video-one', 'kind': 'scene', 'start': 0, 'end': 20, 'description': '시험'}]}
    result = scan.request(store, plan, pack, scan.ScanResponse, scan.SCAN_INSTRUCTION,
                          {'scanRange': {'start': 0, 'end': 20}}, 4, lambda: None)
    assert result.events == []
    assert usage(store, plan['id'])['calls'] == 2


def test_wire_time_bounds_do_not_mutate_stable_source_schema_or_fingerprint(monkeypatch):
    import json
    scan, _, plan, _, _, _ = scan_fixture(monkeypatch)
    original_schema = scan.ScanResponse.model_json_schema()
    fingerprint = scan.source_fingerprint(plan, 'a' * 64)
    wire = scan.response_schema(scan.ScanResponse, {'scanRange': {'start': 45, 'end': 65}})
    assert json.loads(wire['$defs']['Observation']['properties']['eventStartSeconds']['description'].split(': ', 1)[1])['minimum'] == 45
    assert json.loads(wire['$defs']['Observation']['properties']['eventEndSeconds']['description'].split(': ', 1)[1])['maximum'] == 65
    verified = scan.response_schema(scan.VerificationResponse, {'candidateRange': {'start': 100.25, 'end': 130.25}})
    assert json.loads(verified['$defs']['Event']['properties']['eventStartSeconds']['description'].split(': ', 1)[1])['minimum'] == 100.25
    assert json.loads(verified['$defs']['Event']['properties']['eventEndSeconds']['description'].split(': ', 1)[1])['maximum'] == 130.25
    assert scan.ScanResponse.model_json_schema() == original_schema
    assert scan.source_fingerprint(plan, 'a' * 64) == fingerprint
    match = scan.response_schema(scan.MatchResponse, {'observations': [{'eventId': 'event-a'}, {'eventId': 'event-b'}]})
    assert json.loads(match['$defs']['MatchedEvent']['properties']['eventId']['description'].splitlines()[0].split(': ', 1)[1]) == ['event-a', 'event-b']


def test_mixed_valid_and_outside_observations_record_raw_failure_without_clamping_or_completion(monkeypatch):
    import json
    scan, store, plan, locks, acquire, release = scan_fixture(monkeypatch)
    plan['configuration']['maxCalls'] = 20
    def request(store, plan, pack, schema, instruction, extra, fps, guard):
        if schema is scan.ScanResponse and extra['scanRange']['start'] == 45:
            return schema(events=[observation_payload(pack, 57, 59), observation_payload(pack, 64, 66)])
        return scan.ScanResponse(events=[])
    result = scan.generate_chunk(store, plan, 'a' * 64, 0, 0, plan['source']['duration'], lambda: None,
                                 acquire, release, request)
    assert result['errorCode'] == 'MODEL_RESPONSE_INVALID'
    records = [value[0]['diagnostic'] for key, value in store.objects.items() if '/diagnostics/' in key]
    assert len(records) == 1 and records[0]['stage'] == 'discovery.grounding'
    assert 'outside continuous video' in records[0]['errors'][0]['message']
    raw = json.loads(records[0]['rawResponse'])
    assert raw['events'][0]['eventStartSeconds'] == 57 and raw['events'][1]['eventEndSeconds'] == 66
    assert not any(value[0].get('value', {}).get('range', {}).get('start') == 45
                   for key, value in store.objects.items() if key.startswith('source-events/'))


@pytest.mark.parametrize('budget_code', ['GENERATION_BUDGET_EXHAUSTED', 'BUDGET_EXHAUSTED', 'DAILY_BUDGET_EXHAUSTED', 'INPUT_TOKEN_LIMIT'])
@pytest.mark.parametrize('earlier_invalid', [False, True])
def test_every_late_budget_stop_preserves_verified_candidate_and_prioritizes_stop_reason(monkeypatch, budget_code, earlier_invalid):
    from tracking_worker import TrackingFailure
    scan, store, plan, locks, acquire, release = scan_fixture(monkeypatch)
    checked = []
    def request(store, plan, pack, schema, instruction, extra, fps, guard):
        if schema is scan.ScanResponse:
            left = extra['scanRange']['start']
            if earlier_invalid and left == 45:
                bad = observation_payload(pack, 46, 47)
                bad['evidenceIds'] = ['unavailable-evidence']
                return schema(events=[bad])
            return schema(events=[observation_payload(pack, 10, 11)] if left == 0 else
                          [observation_payload(pack, 40, 41)] if left == 30 else [])
        if schema is scan.MatchResponse:
            return matched_response(scan, extra)
        checked.append(extra)
        if len(checked) == 2:
            raise TrackingFailure(budget_code, '후속 검증 예약 상한')
        return schema(matchesPurpose=True, event=event_payload(pack, extra['eventRange']['start'], extra['eventRange']['end']))
    result = scan.generate_chunk(store, plan, 'a' * 64, 0, 0, plan['source']['duration'], lambda: None,
                                 acquire, release, request)
    assert len(result['candidates']) == 1 and len(checked) == 2
    assert result['errorCode'] == result['stopReason'] == budget_code


@pytest.mark.parametrize('stage', ['ScanResponse', 'MatchResponse'])
def test_input_token_limit_before_verification_stops_immediately(monkeypatch, stage):
    from tracking_worker import TrackingFailure
    scan, store, plan, locks, acquire, release = scan_fixture(monkeypatch)
    failed = []
    def request(store, plan, pack, schema, instruction, extra, fps, guard):
        if schema.__name__ == stage:
            failed.append(stage)
            raise TrackingFailure('INPUT_TOKEN_LIMIT', '현재 입력 토큰 상한')
        if schema is scan.ScanResponse:
            left = extra['scanRange']['start']
            return schema(events=[observation_payload(pack, left + 1, left + 2)])
        raise AssertionError('Input token limit reached a later stage')
    with pytest.raises(TrackingFailure) as error:
        scan.generate_chunk(store, plan, 'a' * 64, 0, 0, plan['source']['duration'], lambda: None,
                            acquire, release, request)
    assert error.value.code == 'INPUT_TOKEN_LIMIT' and failed == [stage]
    assert not locks['held']
