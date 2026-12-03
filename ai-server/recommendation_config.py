"""Opt-in operator profile. An absent price/budget never means unlimited usage."""
import math
import os

from tracking_worker import TrackingFailure
from recommendation_range import ANALYSIS_RANGE_VERSION

TRACK_EVIDENCE_LIMIT = 24


def analysis_range_enabled():
    return os.getenv('RECOMMENDATION_ANALYSIS_RANGE_ENABLED', '').lower() == 'true'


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
    return {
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


def readiness():
    try:
        config = configuration()
        if not os.getenv('GEMINI_API_KEY', '').strip():
            raise TrackingFailure('RECOMMENDATION_NOT_CONFIGURED', '추천 서버의 모델 연결 설정이 준비되지 않았습니다.')
        return {'configured': True, 'reason': None,
                'analysisRangeVersion': ANALYSIS_RANGE_VERSION if analysis_range_enabled() else 0,
                **{key: config[key] for key in ('model', 'profileVersion', 'capabilities')}}
    except TrackingFailure as error:
        return {'configured': False, 'reason': error.message, 'analysisRangeVersion': 0}
