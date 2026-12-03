"""Explicit opt-in supplier compatibility probe, never run by tests or web requests."""
import argparse
import hashlib
import json
from pathlib import Path
import uuid

from full_tracking_store import LocalStore
from recommendation_config import configuration, readiness
from recommendation_model import generate
from recommendation_budget import usage


def main():
    parser = argparse.ArgumentParser(description='Gemini 실제 입력/구조화 응답 지원 측정. 추천 품질 평가는 별도입니다.')
    parser.add_argument('--live', action='store_true', help='실제 공급자 요청과 비용 예약을 명시적으로 허용')
    parser.add_argument('--image', type=Path)
    parser.add_argument('--audio', type=Path)
    parser.add_argument('--video', type=Path)
    parser.add_argument('--store-directory', type=Path, help='일간 예산을 보존할 저장 폴더. 실행마다 지우지 마세요.')
    parser.add_argument('--owner-id', type=uuid.UUID)
    args = parser.parse_args()
    if not args.live:
        print(json.dumps({'liveRequested': False, 'readiness': readiness(), 'qualityEvaluated': False}, ensure_ascii=False))
        return
    if not args.image or not args.store_directory or not args.owner_id:
        parser.error('--live requires --image, --store-directory, --owner-id')
    config = configuration()
    if args.audio and 'audio' not in config['capabilities'] or args.video and 'video' not in config['capabilities']:
        parser.error('Probe inputs must match the declared capability profile')
    parts, evidence = [], []
    for path, kind, mime, maximum in ((args.image, 'scene', 'image/jpeg', 256 * 1024),
                                      (args.audio, 'sound', 'audio/wav', 1024 * 1024),
                                      (args.video, 'scene', 'video/mp4', 4 * 1024 * 1024)):
        if path is None:
            continue
        if path.stat().st_size > maximum:
            parser.error('Probe media exceeds the bounded excerpt limit')
        payload = path.read_bytes()
        identity = ('audio-' if mime == 'audio/wav' else 'video-' if mime == 'video/mp4' else 'frame-') + hashlib.sha256(payload).hexdigest()[:24]
        parts.append({'id': identity, 'mimeType': mime, 'data': payload})
        evidence.append({'id': identity, 'kind': kind, 'start': 20, 'end': 40,
                         'description': '공급자 입력 지원 시험. 가상 타임라인이며 실제 후보 품질 판정이 아닙니다.'})
    identity, project, upload = (str(uuid.uuid4()) for _ in range(3))
    plan = {'id': identity, 'input': {'purpose': '관찰 가능한 입력을 확인하되 적절한 후보가 없으면 빈 배열을 반환한다.'},
            'source': {'duration': 60, 'objectKey': f'originals/{args.owner_id}/{project}/{upload}'}, 'configuration': config}
    candidates = generate(LocalStore(args.store_directory), plan, {'parts': parts, 'evidence': evidence}, 0, 60, lambda: None)
    print(json.dumps({'requestSucceeded': True, 'jobId': identity, 'model': config['model'],
                      'inputTypesSent': [item['mimeType'] for item in parts], 'candidateCount': len(candidates),
                      'usage': usage(LocalStore(args.store_directory), identity), 'qualityEvaluated': False}, ensure_ascii=False))


if __name__ == '__main__':
    main()
