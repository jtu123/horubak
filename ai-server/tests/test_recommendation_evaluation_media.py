import copy
import hashlib
import json
from types import SimpleNamespace

import pytest

import recommendation_evaluation as evaluation
from full_tracking_job import digest
from recommendation_budget import usage
from recommendation_dedup import grounded_evidence
from recommendation_evaluation_media import (MAX_MEDIA_BYTES, PROJECTION_VERSION, load_media,
                                             preserve_media, project_candidates)
from test_full_tracking_job import MemoryStore
from test_recommendation_contract import config as budget_config
from test_recommendation_evaluation import plan
from tracking_worker import TrackingFailure

SOURCE_SHA = 'a' * 64


def projected_plan():
    snapshot = plan()
    snapshot['configuration']['evaluation']['mediaProjectionVersion'] = PROJECTION_VERSION
    return snapshot


def media_candidate(store, snapshot, identity='a', start=0, end=30, spans=None):
    spans = spans or [('video/mp4', start + 10, start + 20, b'target-' + identity.encode()),
                      ('audio/wav', start + 10, start + 20, b'target-audio-' + identity.encode()),
                      ('video/mp4', start, start + 15, b'context-left-' + identity.encode()),
                      ('video/mp4', start + 15, end, b'context-right-' + identity.encode()),
                      ('audio/wav', start, start + 15, b'audio-left-' + identity.encode()),
                      ('audio/wav', start + 15, end, b'audio-right-' + identity.encode())]
    refs, parts = [], []
    for mime, left, right, payload in spans:
        prefix, kind = ('video-', 'scene') if mime == 'video/mp4' else ('audio-', 'sound')
        evidence_id = prefix + digest({'source': snapshot['source'], 'start': left, 'end': right,
                                       'sha256': hashlib.sha256(payload).hexdigest()})[:24]
        refs.append({'id': evidence_id, 'kind': kind, 'start': left, 'end': right, 'description': '실제 원본 발췌'})
        parts.append({'id': evidence_id, 'mimeType': mime, 'data': payload})
    item = {'id': identity, 'startSeconds': start, 'endSeconds': end, 'evidence': refs}
    item['_evaluationMedia'] = preserve_media(store, snapshot, SOURCE_SHA, {'parts': parts}, [item], lambda: None)
    return item


def covered(item, mime):
    ids = {row['id'] for row in item['_evaluationMedia'] if row['mimeType'] == mime}
    cursor = item['startSeconds']
    for ref in sorted((ref for ref in item['evidence'] if ref['id'] in ids), key=lambda ref: ref['start']):
        if ref['start'] <= cursor < ref['end']:
            cursor = ref['end']
    return cursor == item['endSeconds']


def rate(batch, pairs):
    return {'assessments': [] if pairs else [
        {'candidateId': row['id'], 'ratings': {'purpose': 4, 'evidence': 4, 'clarity': 4},
         'reason': '실제 원본 발췌에서 확인했습니다.', 'evidenceIds': [grounded_evidence(row)[0]['id']]} for row in batch],
        'judgments': [{'candidateId': pair[1], 'representativeId': pair[0], 'duplicate': False,
                      'reason': '다른 정보를 포함합니다.',
                      'candidateEvidenceIds': [grounded_evidence(next(row for row in batch if row['id'] == pair[1]))[0]['id']],
                      'representativeEvidenceIds': [grounded_evidence(next(row for row in batch if row['id'] == pair[0]))[0]['id']]}
                     for pair in pairs]}


def test_wire_cover_preserves_complete_video_audio_and_immutable_originals():
    store, snapshot = MemoryStore(), projected_plan()
    item = media_candidate(store, snapshot)
    item['evidence'].append({'id': 'speech-1', 'kind': 'speech', 'start': 1, 'end': 2, 'description': '실제 전사'})
    original, objects = copy.deepcopy(item), copy.deepcopy(store.objects)
    viewed = project_candidates(snapshot, [item])[0]
    assert len(viewed['_evaluationMedia']) == 4
    assert covered(viewed, 'video/mp4') and covered(viewed, 'audio/wav')
    assert 'speech-1' in {ref['id'] for ref in grounded_evidence(viewed)}
    assert item == original and store.objects == objects
    assert project_candidates(snapshot, [viewed]) == [viewed]
    assert digest(item) == digest(original)


def test_minimum_byte_cover_keeps_overlapping_intervals_without_sampling():
    store, snapshot = MemoryStore(), projected_plan()
    item = media_candidate(store, snapshot, spans=[('video/mp4', 0, 30, b'x' * 100),
                                                  ('video/mp4', 0, 18, b'y' * 20),
                                                  ('video/mp4', 15, 30, b'z' * 20)])
    viewed = project_candidates(snapshot, [item])[0]
    assert [(ref['start'], ref['end']) for ref in viewed['evidence']] == [(0, 18), (15, 30)]
    assert evaluation._request_media_bytes(snapshot, [item]) == 40 and covered(viewed, 'video/mp4')


@pytest.mark.parametrize('modality', ['video/mp4', 'audio/wav'])
def test_gap_in_either_modality_fails_closed_without_completing(modality):
    store, snapshot = MemoryStore(), projected_plan()
    spans = [(mime, left, right, f'{mime}-{left}'.encode()) for mime in ['video/mp4', 'audio/wav']
             for left, right in ([(0, 14), (15, 30)] if mime == modality else [(0, 15), (15, 30)])]
    item = media_candidate(store, snapshot, spans=spans)
    with pytest.raises(TrackingFailure, match='연속'):
        project_candidates(snapshot, [item])
    assert not evaluation._fits_request(snapshot, [item], [])
    with pytest.raises(TrackingFailure):
        evaluation.run_evaluation(store, snapshot, SOURCE_SHA, [item], lambda: None,
                                  lambda *_: pytest.fail('Gapped AV reached provider'))
    assert not any('/evaluations/' in key for key in store.objects)


@pytest.mark.parametrize('change', ['source', 'range', 'payload', 'blocks', 'scope', 'missing', 'mime'])
def test_projection_rejects_changed_source_range_or_missing_byte_proof(change):
    store, snapshot = MemoryStore(), projected_plan()
    item = media_candidate(store, snapshot)
    if change == 'source':
        snapshot['source']['generation'] = 'other'
    elif change == 'range':
        item['evidence'][0]['end'] += 1
    elif change == 'payload':
        item['_evaluationMedia'][0]['payloadSha256'] = 'c' * 64
    elif change == 'blocks':
        item['_evaluationMedia'][0]['blocks'] = []
    elif change == 'scope':
        item['_evaluationMedia'][0]['blocks'][0]['key'] = 'other-job/block.json'
    elif change == 'missing':
        item['_evaluationMedia'] = item['_evaluationMedia'][1:]
    else:
        item['_evaluationMedia'][0]['mimeType'] = 'application/octet-stream'
    with pytest.raises(ValueError):
        project_candidates(snapshot, [item])
    assert not evaluation._fits_request(snapshot, [item], [])


def test_projection_rejects_candidate_outside_selected_analysis_bounds():
    store, snapshot = MemoryStore(), projected_plan()
    item = media_candidate(store, snapshot)
    snapshot['input']['analysisRange'] = {'startSeconds': 1, 'endSeconds': 100}
    with pytest.raises(TrackingFailure):
        project_candidates(snapshot, [item])


def test_marker_off_keeps_original_identity_wire_and_byte_count():
    store, snapshot = MemoryStore(), projected_plan()
    items = [media_candidate(store, snapshot, 'a'), media_candidate(store, snapshot, 'b')]
    snapshot['configuration']['evaluation'].pop('mediaProjectionVersion')
    assert project_candidates(snapshot, items) is items
    assert evaluation._request_media_bytes(snapshot, items) == sum(evaluation._media_bytes(row) for row in items)
    original = evaluation.evaluation_input(snapshot, SOURCE_SHA, items)[0]
    snapshot['configuration']['evaluation']['mediaProjectionVersion'] = PROJECTION_VERSION
    assert evaluation.evaluation_input(snapshot, SOURCE_SHA, items)[0] != original


def test_only_actually_transmitted_ids_can_ground_assessments_and_judgments():
    store, snapshot = MemoryStore(), projected_plan()
    originals = [media_candidate(store, snapshot, 'a'), media_candidate(store, snapshot, 'b')]
    wire = project_candidates(snapshot, originals)
    payload = rate(wire, [])
    evaluation.validate_response(payload, wire, [])
    payload['assessments'][0]['evidenceIds'] = [originals[0]['evidence'][0]['id']]
    with pytest.raises(ValueError, match='unavailable evidence'):
        evaluation.validate_response(payload, wire, [])
    payload = rate(wire, [['a', 'b']])
    payload['judgments'][0]['candidateEvidenceIds'] = [originals[1]['evidence'][0]['id']]
    with pytest.raises(ValueError, match='unavailable evidence'):
        evaluation.validate_response(payload, wire, [['a', 'b']])


def test_redundant_large_targets_no_longer_block_pairs_and_retry_uses_same_cover():
    store, snapshot = MemoryStore(), projected_plan()
    snapshot['configuration'].update(budget_config(), maxCalls=100)
    items = [media_candidate(store, snapshot, identity, start, start + 30,
                             [('video/mp4', start, start + 30, identity.encode() * (3 * 1024 * 1024)),
                              ('video/mp4', start + 10, start + 20, identity.upper().encode() * (2 * 1024 * 1024))])
             for identity, start in [('a', 0), ('b', 10)]]
    old = copy.deepcopy(snapshot)
    old['configuration']['evaluation'].pop('mediaProjectionVersion')
    assert not evaluation._fits_request(old, items, [['a', 'b']])
    assert evaluation._fits_request(snapshot, items, [['a', 'b']])
    assert evaluation._request_media_bytes(snapshot, items) == 6 * 1024 * 1024 <= MAX_MEDIA_BYTES
    batches = []
    def request(s, p, batch, pairs, guard):
        wire = project_candidates(p, batch)
        batches.append((len(batch), bool(pairs), evaluation._request_media_bytes(p, batch)))
        return evaluation.validate_response(rate(wire, pairs), wire, pairs)
    # Commit ratings only, then the read-only feasibility function sees the pair.
    snapshot['configuration']['evaluation']['maxBatches'] = 1
    evaluation.run_evaluation(store, snapshot, SOURCE_SHA, items, lambda: None, request)
    assert evaluation.retryable_work(store, snapshot, SOURCE_SHA, items)
    evaluation.run_evaluation(store, snapshot, SOURCE_SHA, items, lambda: None, request)
    result = evaluation.evaluated_result(store, snapshot, SOURCE_SHA, items)[1]
    assert batches == [(2, False, 6 * 1024 * 1024), (2, True, 6 * 1024 * 1024)]
    assert result['state'] == 'completed' and result['coverage']['pairsEvaluated'] == 1
    assert not evaluation.retryable_work(store, snapshot, SOURCE_SHA, items)


@pytest.mark.parametrize('pair_response', [False, True])
def test_injected_request_cannot_commit_dropped_media_citations(pair_response):
    store, snapshot = MemoryStore(), projected_plan()
    items = [media_candidate(store, snapshot, 'a'), media_candidate(store, snapshot, 'b')]
    def request(s, p, batch, pairs, guard):
        wire = project_candidates(p, batch)
        payload = rate(wire, pairs)
        if bool(pairs) == pair_response:
            if pairs:
                payload['judgments'][0]['candidateEvidenceIds'] = [next(row for row in items if row['id'] == pairs[0][1])['evidence'][0]['id']]
            else:
                payload['assessments'][0]['evidenceIds'] = [batch[0]['evidence'][0]['id']]
        # A custom adapter must not bypass the same actual-wire grounding guard.
        return evaluation.validate_response(payload, batch, pairs)
    with pytest.raises(ValueError, match='unavailable evidence'):
        evaluation.run_evaluation(store, snapshot, SOURCE_SHA, items, lambda: None, request)
    identity = evaluation.evaluation_input(snapshot, SOURCE_SHA, items)[0]
    ledger, _ = store.read_json(evaluation._path(snapshot, identity))
    assert ledger is None if not pair_response else not ledger['evaluation']['judgments']


def test_rehashed_checkpoint_cannot_restore_a_dropped_media_citation():
    store, snapshot = MemoryStore(), projected_plan()
    items = [media_candidate(store, snapshot)]
    def request(s, p, batch, pairs, guard):
        wire = project_candidates(p, batch)
        return evaluation.validate_response(rate(wire, pairs), wire, pairs)
    evaluation.run_evaluation(store, snapshot, SOURCE_SHA, items, lambda: None, request)
    identity = evaluation.evaluation_input(snapshot, SOURCE_SHA, items)[0]
    path = evaluation._path(snapshot, identity)
    ledger, version = store.read_json(path)
    ledger['evaluation']['assessments'][0]['evidenceIds'] = [items[0]['evidence'][0]['id']]
    ledger['sha256'] = digest(ledger['evaluation'])
    store.write_json(path, ledger, expected=version)
    with pytest.raises(ValueError, match='unavailable evidence'):
        evaluation.evaluated_result(store, snapshot, SOURCE_SHA, items)


@pytest.mark.parametrize('marker_on', [False, True])
def test_assembled_request_counts_exact_raw_bytes_and_delivered_evidence_ids(monkeypatch, marker_on):
    store, snapshot = MemoryStore(), projected_plan()
    snapshot['configuration'].update(budget_config(), maxCalls=100)
    snapshot['_evaluationSourceSha256'] = SOURCE_SHA
    # Identical raw bytes, ranges, and evidence IDs shared by both candidates.
    items = [media_candidate(store, snapshot, identity, spans=[
        ('video/mp4', 10, 20, b'target'), ('video/mp4', 0, 30, b'context'),
        ('audio/wav', 0, 30, b'audio')]) for identity in ['a', 'b']]
    if not marker_on:
        snapshot['configuration']['evaluation'].pop('mediaProjectionVersion')
    wire = project_candidates(snapshot, items)
    expected_response = rate(wire, [])
    calls = []
    class Client:
        def __init__(self, **kwargs): self.models = self
        def __enter__(self): return self
        def __exit__(self, *_): pass
        def count_tokens(self, **kwargs):
            calls.append('count')
            return SimpleNamespace(total_tokens=200)
        def generate_content(self, **kwargs):
            calls.append('generate')
            parts = kwargs['contents']
            sent = json.loads(parts[0].text)
            assert sent == evaluation._request_payload(snapshot, items, [])
            blobs = [part.inline_data for part in parts if part.inline_data]
            assert sum(len(part.data) for part in blobs) == evaluation._request_media_bytes(snapshot, items)
            assert [part.data for part in blobs] == ([b'context', b'audio'] if marker_on else [b'target', b'context', b'audio'] * 2)
            labels = '\n'.join(part.text for part in parts[1:] if part.text)
            for item in wire:
                for ref in grounded_evidence(item):
                    assert 'Candidate ID: ' + item['id'] + '; Evidence ID: ' + ref['id'] in labels
            if marker_on:
                assert items[0]['evidence'][0]['id'] not in json.dumps(sent)
                assert items[0]['evidence'][0]['id'] not in labels
            return SimpleNamespace(text=json.dumps(expected_response), usage_metadata=SimpleNamespace(
                prompt_token_count=200, candidates_token_count=50, thoughts_token_count=0))
    monkeypatch.setattr(evaluation.genai, 'Client', Client)
    monkeypatch.setattr(evaluation, 'gemini_settings', lambda: ('offline-only', 'unit-test'))
    evaluation.request_evaluation(store, snapshot, items, [], lambda: None)
    assert calls == ['count', 'generate'] and usage(store, snapshot['id'])['calls'] == 2


@pytest.mark.parametrize('change', ['inputHash', 'sourceSha256', 'data'])
def test_dropped_target_blocks_are_validated_before_any_provider_call(monkeypatch, change):
    store, snapshot = MemoryStore(), projected_plan()
    snapshot['_evaluationSourceSha256'] = SOURCE_SHA
    item = media_candidate(store, snapshot)
    block = item['_evaluationMedia'][0]['blocks'][0]
    value, version = store.read_json(block['key'])
    value[change] = 'tampered'
    store.write_json(block['key'], value, expected=version)
    monkeypatch.setattr(evaluation, 'gemini_settings', lambda: ('offline-only', 'unit-test'))
    monkeypatch.setattr(evaluation.genai, 'Client', lambda **_: pytest.fail('Corrupt omitted proof reached provider'))
    with pytest.raises(TrackingFailure) as error:
        evaluation.request_evaluation(store, snapshot, [item], [], lambda: None)
    assert error.value.code == 'MODEL_RESPONSE_INVALID' and usage(store, snapshot['id'])['calls'] == 0


@pytest.mark.parametrize('field', ['mimeType', 'bytes', 'payloadSha256', 'blocks', 'extra'])
def test_identical_descriptor_ids_are_coalesced_but_conflicting_proof_fails_closed(field):
    store, snapshot = MemoryStore(), projected_plan()
    item = media_candidate(store, snapshot)
    duplicate = copy.deepcopy(item['_evaluationMedia'][0])
    item['_evaluationMedia'].append(duplicate)
    original = copy.deepcopy(item)
    wire = project_candidates(snapshot, [item])[0]
    assert len({row['id'] for row in wire['_evaluationMedia']}) == len(wire['_evaluationMedia'])
    assert item == original
    if field == 'mimeType':
        duplicate[field] = 'audio/wav'
    elif field == 'bytes':
        duplicate[field] += 1
    elif field == 'payloadSha256':
        duplicate[field] = 'c' * 64
    elif field == 'blocks':
        duplicate[field] = []
    else:
        duplicate[field] = 'conflicting-extra-metadata'
    with pytest.raises(ValueError, match='Conflicting evaluation media identity'):
        project_candidates(snapshot, [item])
    assert not evaluation._fits_request(snapshot, [item], [])
    snapshot['configuration']['evaluation'].pop('mediaProjectionVersion')
    assert project_candidates(snapshot, [item])[0] is item


def test_two_generated_actions_sharing_context_pass_chunk_pool_wire_and_ledger(monkeypatch):
    import recommendation_job as jobs
    import test_recommendation_refinement as refinement_fixture

    store, snapshot, locks, acquire, release = refinement_fixture.gated_setup(monkeypatch)
    snapshot['configuration']['evaluation'] = projected_plan()['configuration']['evaluation']
    snapshot['configuration'].update(budget_config(), model='unit-test', maxCalls=100,
                                     ownerDailyCalls=100, serviceDailyCalls=100)
    generated = refinement_fixture.run(store, snapshot, acquire, release,
        refinement_fixture.program([], [(4, 6), (12, 14)], [(4, 6), (12, 14)]))
    assert not locks['held'] and generated['errorCode'] is None
    assert len(generated['candidates']) == 2
    assert {(row['startSeconds'], row['endSeconds']) for row in generated['candidates']} == {(0, 30)}
    assert len(generated['evaluationMedia']) == 6
    assert len({row['id'] for row in generated['evaluationMedia']}) == 4
    chunk = {'index': 0, 'inputHash': snapshot['inputHash'], 'sourceSha256': SOURCE_SHA, 'start': 0, 'end': 300,
             'observations': generated['observations'], 'errorCode': None, 'candidates': generated['candidates'],
             'evaluationMedia': generated['evaluationMedia']}
    checksum = digest(chunk)
    path = f'recommendation-jobs/{snapshot["id"]}/chunks/0-{checksum}.json'
    store.write_json(path, chunk, expected='0')
    checkpoint = {'sourceSha256': SOURCE_SHA, 'manifest': [
        {'index': 0, 'key': path, 'start': 0, 'end': 300, 'sha256': checksum, 'errorCode': None}]}
    pool = jobs.candidate_pool(store, snapshot, checkpoint)
    original = copy.deepcopy(pool)
    assert all(len(row['_evaluationMedia']) == 5 for row in pool)
    assert all(len({ref['id'] for ref in row['_evaluationMedia']}) == 3 for row in pool)
    identity, pairs, _ = evaluation.evaluation_input(snapshot, SOURCE_SHA, pool)
    wire = project_candidates(snapshot, pool)
    assert all(len(row['_evaluationMedia']) == 2 for row in wire)
    calls = []
    class Client:
        def __init__(self, **kwargs): self.models = self
        def __enter__(self): return self
        def __exit__(self, *_): pass
        def count_tokens(self, **kwargs):
            calls.append('count')
            return SimpleNamespace(total_tokens=200)
        def generate_content(self, **kwargs):
            calls.append('generate')
            contents = kwargs['contents']
            payload = json.loads(contents[0].text)
            assert len([part for part in contents if part.inline_data]) == 2
            assert {row['id'] for row in payload['candidates']} == {row['id'] for row in pool}
            assert all(len(row['evidence']) == 2 for row in payload['candidates'])
            return SimpleNamespace(text=json.dumps(rate(wire, payload['pairs'])), usage_metadata=SimpleNamespace(
                prompt_token_count=200, candidates_token_count=50, thoughts_token_count=0))
    monkeypatch.setattr(evaluation.genai, 'Client', Client)
    monkeypatch.setattr(evaluation, 'gemini_settings', lambda: ('offline-only', 'unit-test'))
    evaluation.run_evaluation(store, snapshot, SOURCE_SHA, pool, lambda: None)
    ledger, _ = store.read_json(evaluation._path(snapshot, identity))
    assert len(ledger['evaluation']['assessments']) == 2 and len(ledger['evaluation']['judgments']) == len(pairs) == 1
    selected, result = evaluation.evaluated_result(store, snapshot, SOURCE_SHA, pool)
    assert result['state'] == 'completed' and len(selected) == 2
    assert calls == ['count', 'generate', 'count', 'generate']
    assert pool == original and store.read_json(path)[0] == chunk
    monkeypatch.setattr(evaluation.genai, 'Client', lambda **_: pytest.fail('Restoration called provider'))
    assert evaluation.evaluated_result(store, snapshot, SOURCE_SHA, pool) == (selected, result)
    evaluation.run_evaluation(store, snapshot, SOURCE_SHA, pool, lambda: None)
    assert not evaluation.retryable_work(store, snapshot, SOURCE_SHA, pool)
