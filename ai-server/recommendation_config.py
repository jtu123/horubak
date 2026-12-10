"""Opt-in operator profile. An absent price/budget never means unlimited usage."""
import json
import math
import os

from tracking_worker import TrackingFailure
from recommendation_range import ANALYSIS_RANGE_VERSION, SELECTED_MEDIA_VERSION

TRACK_EVIDENCE_LIMIT = 24
VERIFICATION_POLICY_VERSION = 'event-range-v1'
REFINEMENT_POLICY_VERSION = 'fresh-local-v2-observations'
E4_POLICY_VERSION = 'fresh-local-v10'
ORDINARY_ADMISSION_VERSION = 'bounded-child-av-v1'


def analysis_range_enabled():
    return os.getenv('RECOMMENDATION_ANALYSIS_RANGE_ENABLED', '').lower() == 'true'


def compatible_configuration(saved, current):
    if not isinstance(saved, dict) or not isinstance(current, dict):
        return False
    expected = current
    if saved != current:
        if (saved.get('schemaVersion') != 1 or saved.get('promptVersion') != 'purpose-evidence-v2'
                or any(name in saved for name in ('coverage', 'thinkingLevel', 'evaluation', 'refinementPolicy'))):
            return False
        expected = {name: value for name, value in current.items()
                    if name not in {'coverage', 'thinkingLevel', 'evaluation', 'evidenceVersion', 'trackEvidenceLimit',
                                    'verificationPolicyVersion', 'refinementPolicy'}}
        expected['promptVersion'] = 'purpose-evidence-v2'
        if 'evidenceVersion' in saved or 'trackEvidenceLimit' in saved:
            expected.update(evidenceVersion='bounded-tracks-v1', trackEvidenceLimit=TRACK_EVIDENCE_LIMIT)
    try:
        return json.dumps(saved, sort_keys=True, allow_nan=False) == json.dumps(expected, sort_keys=True, allow_nan=False)
    except (TypeError, ValueError):
        return False


def _number(name, low, high, integer=False):
    try:
        value = float(os.environ[name])
        if not math.isfinite(value) or not low <= value <= high or integer and value != int(value):
            raise ValueError()
        return int(value) if integer else value
    except (KeyError, ValueError):
        raise TrackingFailure('RECOMMENDATION_NOT_CONFIGURED', '추천 기능의 유한 예산·단가 프로필이 준비되지 않았습니다.')


def configuration():
    if os.getenv('RECOMMENDATIONS_ENABLED', '').lower() != 'true':
        raise TrackingFailure('RECOMMENDATION_DISABLED', '자동 추천 기능이 아직 활성화되지 않았습니다.')
    model = os.getenv('GEMINI_MODEL', '').strip()
    profile = os.getenv('RECOMMENDATION_PROFILE_VERSION', '').strip()
    capabilities = sorted(set(os.getenv('RECOMMENDATION_CAPABILITIES', '').split(',')))
    if not model or not profile or len(profile) > 100 or 'images' not in capabilities or not set(capabilities) <= {'images', 'audio', 'video'}:
        raise TrackingFailure('RECOMMENDATION_NOT_CONFIGURED', '추천 모델의 입력 지원과 프로필 버전이 준비되지 않았습니다.')
    config = {
        'schemaVersion': 1, 'promptVersion': 'purpose-evidence-v2', 'profileVersion': profile,
        'evidenceVersion': 'bounded-tracks-v1', 'trackEvidenceLimit': TRACK_EVIDENCE_LIMIT,
        'model': model, 'capabilities': capabilities, 'chunkSeconds': 300,
        'maxCalls': _number('RECOMMENDATION_MAX_CALLS', 1, 500, True),
        'ownerDailyCalls': _number('RECOMMENDATION_OWNER_DAILY_CALLS', 1, 2000, True),
        'serviceDailyCalls': _number('RECOMMENDATION_SERVICE_DAILY_CALLS', 1, 5000, True),
        'maxInputTokens': _number('RECOMMENDATION_MAX_INPUT_TOKENS', 256, 100000, True),
        'maxOutputTokens': _number('RECOMMENDATION_MAX_OUTPUT_TOKENS', 128, 3000, True),
        'maxCostUsd': _number('RECOMMENDATION_MAX_COST_USD', .000001, 100),
        'ownerDailyCostUsd': _number('RECOMMENDATION_OWNER_DAILY_COST_USD', .000001, 100),
        'serviceDailyCostUsd': _number('RECOMMENDATION_SERVICE_DAILY_COST_USD', .000001, 1000),
        'inputUsdPerMillion': _number('RECOMMENDATION_INPUT_USD_PER_MILLION', .000001, 1000),
        'outputUsdPerMillion': _number('RECOMMENDATION_OUTPUT_USD_PER_MILLION', .000001, 1000),
        'framesPerWindow': 12, 'audioSeconds': 20, 'deadlineSeconds': 86400,
    }
    continuous = os.getenv('RECOMMENDATION_CONTINUOUS_EVENTS_ENABLED', '').lower() == 'true'
    refinement = os.getenv('RECOMMENDATION_REFINEMENT_ENABLED', '').lower() == 'true'
    if refinement and not continuous or continuous and 'video' not in capabilities:
        raise TrackingFailure('RECOMMENDATION_NOT_CONFIGURED', '연속 사건 탐색과 실제 영상 검증 설정이 준비되지 않았습니다.')
    if os.getenv('RECOMMENDATION_E4_ENABLED', '').lower() == 'true' and not refinement:
        raise TrackingFailure('RECOMMENDATION_NOT_CONFIGURED', '관계 검증에는 실제 타깃 재관찰 프로필이 필요합니다.')
    if continuous:
        config['promptVersion'] = 'neutral-source-events-v5'
        config['verificationPolicyVersion'] = VERIFICATION_POLICY_VERSION
        if os.getenv('RECOMMENDATION_REFINEMENT_ENABLED', '').lower() == 'true':
            config['refinementPolicy'] = {'version': REFINEMENT_POLICY_VERSION, 'maxSeeds': 8, 'maxProposalsPerSeed': 4,
                                          'maxDepth': 1, 'maxVerificationEvents': 8, 'targetPaddingSeconds': 1,
                                          'actionGateVersion': 'direct-action-v1'}
            if os.getenv('RECOMMENDATION_E4_ENABLED', '').lower() == 'true':
                config['refinementPolicy'].update(version=E4_POLICY_VERSION,
                    citationRepairVersion='same-av-once-v1', relationVersion='structured-bound-v1',
                    ordinaryAdmissionVersion=ORDINARY_ADMISSION_VERSION)
        elif os.getenv('RECOMMENDATION_E4_ENABLED', '').lower() == 'true':
            raise TrackingFailure('RECOMMENDATION_NOT_CONFIGURED', '관계 검증에는 실제 타깃 재관찰 프로필이 필요합니다.')
        thinking_level = os.getenv('RECOMMENDATION_THINKING_LEVEL', '').strip().lower()
        if thinking_level:
            if thinking_level not in {'low', 'medium', 'high'}:
                raise TrackingFailure('RECOMMENDATION_NOT_CONFIGURED', '추천 사고 수준 설정을 확인해 주세요.')
            config['thinkingLevel'] = thinking_level
        config['coverage'] = {'version': 'continuous-facts-v3', 'mediaClockVersion': SELECTED_MEDIA_VERSION,
                              'windowSeconds': 20, 'strideSeconds': 15,
                              'discoveryFps': 4, 'verificationFps': 3, 'verificationTileSeconds': 15, 'candidateSeconds': 30,
                              'matchBatchEvents': 8, 'maxVerificationEvents': 8,
                              'maxCandidates': 5, 'maxVerifiedMediaBytesPerChunk': 40 * 1024 * 1024}
    if os.getenv('RECOMMENDATION_EVALUATION_ENABLED', '').lower() == 'true':
        calls = _number('RECOMMENDATION_EVALUATION_MAX_CALLS', 2, 200, True)
        request_cost = (config['maxInputTokens'] * config['inputUsdPerMillion'] + config['maxOutputTokens'] * config['outputUsdPerMillion']) / 1000000
        if calls > config['maxCalls'] - 2 or (calls + 2) * request_cost > config['maxCostUsd'] + 1e-12:
            raise TrackingFailure('RECOMMENDATION_NOT_CONFIGURED', '생성과 평가의 호출 예산을 함께 설정해 주세요.')
        config['evaluation'] = {'policyVersion': 'purpose-evidence-v1', 'providerSchemaVersion': 'compact-rules-v1', 'maxCalls': calls,
                                'maxBatches': calls // 2, 'maxCandidates': 50, 'maxPairs': 120,
                                'maxRequestBytes': 64 * 1024, 'maxSeconds': 300}
        if config.get('refinementPolicy'):
            config['evaluation']['mediaProjectionVersion'] = 'continuous-cover-v1'
    return config


def readiness():
    try:
        config = configuration()
        if not os.getenv('GEMINI_API_KEY', '').strip():
            raise TrackingFailure('RECOMMENDATION_NOT_CONFIGURED', '추천 서버의 모델 연결 설정이 준비되지 않았습니다.')
        return {'configured': True, 'reason': None,
                'analysisRangeVersion': ANALYSIS_RANGE_VERSION if analysis_range_enabled() else 0,
                'continuousEventVersion': 1 if config.get('coverage') else 0,
                **{key: config[key] for key in ('model', 'profileVersion', 'capabilities')}}
    except TrackingFailure as error:
        return {'configured': False, 'reason': error.message, 'analysisRangeVersion': 0}
