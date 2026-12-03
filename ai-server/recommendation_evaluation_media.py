"""Private, content-addressed copies of the exact generation observations."""
import base64
import hashlib

from full_tracking_job import digest
from full_tracking_store import Conflict
from tracking_worker import TrackingFailure

MAX_MEDIA_BYTES = 8 * 1024 * 1024
BLOCK_BYTES = 1024 * 1024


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
