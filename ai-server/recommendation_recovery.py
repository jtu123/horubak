"""One durable, purpose-blind correction of actual local-video citations."""
from copy import deepcopy

from full_tracking_job import digest
from full_tracking_store import Conflict
from recommendation_refinement import (LOCAL_INSTRUCTION, LocalDiscoveryResponse, media_proof,
                                       require_video_coverage, validate_media_proof)
from tracking_worker import TrackingFailure

REPAIR_VERSION = 'same-av-once-v1'
CORRECTION_INSTRUCTION = LOCAL_INSTRUCTION + (
    ' 이번 요청은 동일한 실제 입력을 다시 독립 관찰하는 영상 인용 보정이다. '
    'citationCorrection의 오류 종류와 실제 전달된 미디어 ID·원본 범위만 참고한다. '
    '관측한 사건 전체를 연속해서 덮는 실제 video- ID를 직접 인용한다. '
    '타일 경계를 넘는 사건은 해당하는 모든 실제 영상 타일을 인용한다. '
    '영상 인용을 맞추려고 사건·시각을 옮기거나 이전 응답의 주장을 추측하지 않는다.'
)
_REASONS = {
    'Purpose event requires actual continuous video evidence': 'MISSING_VIDEO_CITATION',
    'Purpose event is outside continuous video evidence': 'VIDEO_COVERAGE_GAP',
}


def citation_reason(error):
    return _REASONS.get(str(error)) if isinstance(error, ValueError) else None


def _request_details(plan, source_sha256, window, pack):
    left, right = window
    proof = media_proof(pack)
    ids = validate_media_proof(plan['source'], pack['evidence'], proof, left, right)
    require_video_coverage(left, right, pack['evidence'], ids)
    scope = {'jobId': plan['id'], 'inputHash': plan['inputHash'], 'sourceIdentity': digest(plan['source']),
             'sourceSha256': source_sha256, 'range': [left, right],
             'policy': deepcopy(plan['configuration']['refinementPolicy'])}
    # Slot identity deliberately excludes mutable input/source fingerprints: a
    # changed source within this job/window must reject the old claim, not reset it.
    slot = digest({'range': scope['range'], 'policy': scope['policy']})
    path = f'recommendation-jobs/{plan["id"]}/citation-recovery/{slot}.json'
    pack_hash = digest({'proof': proof, 'evidence': pack['evidence'], 'observations': pack['observations']})
    return path, scope, pack_hash, proof


def _checked_record(record, scope, request_hash):
    if (not isinstance(record, dict) or record.get('scope') != scope or record.get('requestHash') != request_hash
            or record.get('attempt') != 1 or type(record.get('attempt')) is not int
            or record.get('status') not in {'pending', 'failed', 'succeeded'}
            or record.get('reasonCode') not in _REASONS.values()
            or record.get('failureHistory') != [{'stage': 'initial', 'reasonCode': record.get('reasonCode')}]):
        raise ValueError('Citation recovery checkpoint changed')


def recover_local_discovery(store, plan, source_sha256, window, pack, error, request_neutral, validate, guard):
    """Return a validated actual response, or None when no correction can run.

    request_neutral(instruction, extra) must use the caller's unchanged pack and
    existing budget/deadline/guard gateway. validate(response) runs the original
    complete grounding checks. Neither callback may save a successful discovery.
    A pending (including crashed) or failed claim is permanently spent. A durable
    success can be revalidated after a crash without another provider request.
    """
    reason = citation_reason(error)
    if reason is None or plan['configuration']['refinementPolicy'].get('citationRepairVersion') != REPAIR_VERSION:
        return None
    guard()
    path, scope, pack_hash, proof = _request_details(plan, source_sha256, window, pack)
    extra = {'scanRange': {'start': window[0], 'end': window[1]},
             'citationCorrection': {'reasonCode': reason, 'availableMedia': [
                 {'id': row['id'], 'start': row['start'], 'end': row['end']} for row in proof]}}
    # The reason is audit metadata, not a new attempt identity. A later failure
    # of the other eligible kind must still consume the same single slot.
    request_hash = digest({'scope': scope, 'packHash': pack_hash, 'instruction': CORRECTION_INSTRUCTION,
                           'schema': LocalDiscoveryResponse.model_json_schema(),
                           'scanRange': extra['scanRange'], 'availableMedia': extra['citationCorrection']['availableMedia']})
    saved, _ = store.read_json(path)
    if saved is None:
        saved = {'scope': scope, 'requestHash': request_hash, 'attempt': 1, 'status': 'pending',
                 'reasonCode': reason, 'failureHistory': [{'stage': 'initial', 'reasonCode': reason}]}
        guard()
        try:
            version = store.write_json(path, saved, expected='0')
        except Conflict:
            saved, _ = store.read_json(path)
        else:
            try:
                guard()
                response = LocalDiscoveryResponse.model_validate(request_neutral(CORRECTION_INSTRUCTION, extra))
                if response.status != 'observed':
                    raise TrackingFailure('MODEL_RESPONSE_INVALID', '동일 입력의 영상 인용 보정을 확정하지 못했습니다.')
                validate(response)
                _, after_scope, after_pack_hash, _ = _request_details(plan, source_sha256, window, pack)
                if after_scope != scope or after_pack_hash != pack_hash:
                    raise ValueError('Citation correction changed its actual input')
                guard()
            except Exception as failed:
                # Bookkeeping cannot replace a budget/provider/cancellation error.
                # If a guard denies the write, pending still cannot be retried.
                try:
                    guard()
                    code = getattr(failed, 'code', None)
                    terminal = {**saved, 'status': 'failed', 'terminalError': {
                        'type': type(failed).__name__,
                        'code': code if isinstance(code, str) and code.isupper() and len(code) <= 80 else 'MODEL_RESPONSE_INVALID'}}
                    store.write_json(path, terminal, expected=version)
                except Exception:
                    pass
                raise
            payload = response.model_dump()
            store.write_json(path, {**saved, 'status': 'succeeded', 'response': payload,
                                   'responseSha256': digest(payload)}, expected=version)
            return response
    _checked_record(saved, scope, request_hash)
    if saved['status'] != 'succeeded':
        return None
    payload = saved.get('response')
    if payload is None or saved.get('responseSha256') != digest(payload):
        raise ValueError('Citation correction response changed')
    response = LocalDiscoveryResponse.model_validate(payload)
    if response.status != 'observed':
        raise ValueError('Unknown citation correction cannot be reused as an observation')
    validate(response)
    guard()
    return response
