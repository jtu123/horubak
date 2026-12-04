"""Private, content-addressed copies of the exact generation observations."""
import base64
import hashlib
import re

from full_tracking_job import digest
from full_tracking_store import Conflict
from recommendation_range import analysis_bounds, validate_range_evidence
from tracking_worker import TrackingFailure

MAX_MEDIA_BYTES = 8 * 1024 * 1024
BLOCK_BYTES = 1024 * 1024
PROJECTION_VERSION = 'continuous-cover-v1'


def projection_enabled(plan):
    return plan['configuration']['evaluation'].get('mediaProjectionVersion') == PROJECTION_VERSION


def _continuous_cover(start, end, rows):
    """Minimum-byte interval cover, with deterministic ties and no media trimming."""
    best = {start: (0, ())}
    for cursor in sorted({start, *(row[0]['end'] for row in rows)}):
        if cursor not in best:
            continue
        cost, chosen = best[cursor]
        for ref, descriptor in rows:
            if ref['start'] <= cursor < ref['end']:
                option = (cost + descriptor['bytes'], (*chosen, descriptor['id']))
                frontier = ref['end']
                if frontier not in best or (option[0], len(option[1]), option[1]) < (best[frontier][0], len(best[frontier][1]), best[frontier][1]):
                    best[frontier] = option
    return set(best[end][1]) if end in best else None


def project_candidates(plan, candidates):
    """Wire clones only; immutable candidate/media/evidence records are never changed."""
    if not projection_enabled(plan):
        return candidates
    left, right = analysis_bounds(plan['source'], plan['input'])
    projected = []
    for candidate in candidates:
        start, end = candidate['startSeconds'], candidate['endSeconds']
        validate_range_evidence([{'start': start, 'end': end}], left, right)
        validate_range_evidence(candidate['evidence'], start, end)
        refs = {ref['id']: ref for ref in candidate['evidence']}
        by_id = {}
        for row in candidate.get('_evaluationMedia', []):
            if row['id'] in by_id and digest(row) != digest(by_id[row['id']]):
                raise ValueError('Conflicting evaluation media identity')
            by_id.setdefault(row['id'], row)
        descriptors = list(by_id.values())
        if len(refs) != len(candidate['evidence']):
            raise ValueError('Duplicate evaluation evidence identity')
        # Independent actions can share the same retained context tiles. Keep
        # their immutable chunk records while canonicalizing identical wire proof.
        if len(descriptors) != len(candidate.get('_evaluationMedia', [])):
            candidate = {**candidate, '_evaluationMedia': descriptors}
        modalities = {'video/mp4': [], 'audio/wav': []}
        for row in descriptors:
            ref = refs.get(row['id'])
            if (ref is None or type(row['bytes']) is not int or not 0 < row['bytes'] <= MAX_MEDIA_BYTES
                    or not isinstance(row['payloadSha256'], str) or not re.fullmatch('[a-f0-9]{64}', row['payloadSha256'])
                    or len(row['blocks']) != (row['bytes'] + BLOCK_BYTES - 1) // BLOCK_BYTES):
                raise ValueError('Evaluation media proof changed')
            for block in row['blocks']:
                if (not re.fullmatch('[a-f0-9]{64}', block['sha256'])
                        or block['key'] != f'recommendation-jobs/{plan["id"]}/evaluation-media/{block["sha256"]}.json'):
                    raise ValueError('Evaluation media scope changed')
            if row['mimeType'] in modalities:
                prefix, kind = ('video-', 'scene') if row['mimeType'] == 'video/mp4' else ('audio-', 'sound')
                expected = prefix + digest({'source': plan['source'], 'start': ref['start'], 'end': ref['end'],
                                             'sha256': row['payloadSha256']})[:24]
                if row['id'] != expected or ref['kind'] != kind:
                    raise ValueError('Evaluation media source or range changed')
                modalities[row['mimeType']].append((ref, row))
            elif row['mimeType'] != 'image/jpeg':
                raise ValueError('Unsupported evaluation media')
        media_ids = {row['id'] for row in descriptors}
        if not {identity for identity in refs if identity.startswith(('video-', 'audio-'))} <= media_ids:
            raise ValueError('Actual evaluation media is missing its byte proof')
        # Images and text keep the original behavior; AV must cover every moment
        # of the candidate in each supplied modality before any bytes are omitted.
        if not modalities['video/mp4'] and not modalities['audio/wav']:
            projected.append(candidate)
            continue
        covers = [_continuous_cover(start, end, rows) for rows in modalities.values() if rows]
        if any(cover is None for cover in covers):
            raise TrackingFailure('EVALUATION_MEDIA_LIMIT', '후보 전체를 연속해서 확인할 원본 근거가 부족합니다.')
        if any(row['mimeType'] == 'image/jpeg' for row in descriptors):
            projected.append(candidate)
            continue
        selected = set().union(*covers)
        projected.append({**candidate, '_evaluationMedia': [row for row in descriptors if row['id'] in selected],
                          'evidence': [ref for ref in candidate['evidence'] if ref['id'] not in media_ids or ref['id'] in selected]})
    return projected


def attachment_key(descriptor):
    return descriptor['mimeType'], descriptor['payloadSha256'], descriptor['bytes']


def preserve_media(store, plan, source_sha256, pack, candidates, guard):
    cited = {ref['id']: ref for item in candidates for ref in item['evidence']}
    selected = [part for part in pack['parts'] if part['id'] in cited]
    if sum(len(part['data']) for part in selected) > MAX_MEDIA_BYTES:
        raise TrackingFailure('RESULT_LIMIT', '평가 원본 근거 저장 상한에 도달했습니다.')
    manifest = []
    for part in selected:
        guard()
        if part['mimeType'] not in {'image/jpeg', 'video/mp4', 'audio/wav'}:
            raise ValueError('Unsupported evaluation media')
        payload_sha = hashlib.sha256(part['data']).hexdigest()
        reference = {'id': part['id'], 'mimeType': part['mimeType'], 'payloadSha256': payload_sha,
                     'bytes': len(part['data']), 'blocks': []}
        for index, offset in enumerate(range(0, len(part['data']), BLOCK_BYTES)):
            guard()
            block = {'inputHash': plan['inputHash'], 'sourceSha256': source_sha256, 'evidenceId': part['id'],
                     'index': index, 'data': base64.b64encode(part['data'][offset:offset + BLOCK_BYTES]).decode('ascii')}
            checksum = digest(block)
            path = f'recommendation-jobs/{plan["id"]}/evaluation-media/{checksum}.json'
            try:
                store.write_json(path, block, expected='0')
            except Conflict:
                existing, _ = store.read_json(path)
                if digest(existing) != checksum:
                    raise ValueError('Evaluation media changed')
            reference['blocks'].append({'key': path, 'sha256': checksum})
        manifest.append(reference)
    return manifest


def load_media(store, plan, source_sha256, descriptor, guard):
    if type(descriptor['bytes']) is not int or not 0 < descriptor['bytes'] <= MAX_MEDIA_BYTES:
        raise ValueError('Unbounded evaluation media')
    blocks = descriptor['blocks']
    if len(blocks) != (descriptor['bytes'] + BLOCK_BYTES - 1) // BLOCK_BYTES:
        raise ValueError('Evaluation media block count changed')
    payload = bytearray()
    for index, reference in enumerate(blocks):
        guard()
        expected_key = f'recommendation-jobs/{plan["id"]}/evaluation-media/{reference["sha256"]}.json'
        if reference['key'] != expected_key:
            raise ValueError('Evaluation media scope changed')
        block, _ = store.read_json(expected_key)
        if (not block or digest(block) != reference['sha256'] or block['inputHash'] != plan['inputHash']
                or block['sourceSha256'] != source_sha256 or block['evidenceId'] != descriptor['id'] or block['index'] != index):
            raise ValueError('Evaluation media identity changed')
        data = base64.b64decode(block['data'], validate=True)
        if not 0 < len(data) <= BLOCK_BYTES:
            raise ValueError('Evaluation media block size changed')
        payload.extend(data)
    if len(payload) != descriptor['bytes'] or hashlib.sha256(payload).hexdigest() != descriptor['payloadSha256']:
        raise ValueError('Evaluation media payload changed')
    return bytes(payload)
