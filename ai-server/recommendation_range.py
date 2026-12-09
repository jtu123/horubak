"""Original-time processing boundaries; omission preserves the legacy contract."""
from decimal import Decimal
import math

from recommendation_contract import AnalysisRange
from tracking_worker import TrackingFailure

ANALYSIS_RANGE_VERSION = 1
SELECTED_MEDIA_VERSION = 'container-audio-stt-v5-exact-audio'
CHUNK_SECONDS = 300


def analysis_bounds(source, input_value):
    if 'analysisRange' not in input_value:
        return 0., source['duration']
    selected = AnalysisRange.model_validate(input_value['analysisRange'])
    if selected.endSeconds > source['duration']:
        raise ValueError('Analysis range exceeds the registered source')
    return selected.startSeconds, selected.endSeconds


def analysis_windows(source, input_value):
    left, right = analysis_bounds(source, input_value)
    return [(index, max(left, index * CHUNK_SECONDS), min(right, (index + 1) * CHUNK_SECONDS))
            for index in range(math.floor(left / CHUNK_SECONDS), math.ceil(right / CHUNK_SECONDS))]


def range_configuration(config, input_value):
    return {**config, 'analysisRangeVersion': ANALYSIS_RANGE_VERSION,
            'analysisMediaVersion': SELECTED_MEDIA_VERSION} if 'analysisRange' in input_value else config


def context_bounds(source, start, end, selected=None):
    left, right = analysis_bounds(source, {'analysisRange': selected} if selected is not None else {})
    if not left <= start < end <= right:
        raise ValueError('Recommendation window exceeds the analysis range')
    return max(left, start - 60), min(right, end + 60)


def excerpt_bounds(source, start, end, seconds, selected=None):
    left, right = context_bounds(source, start, end, selected)
    if selected is None:
        excerpt_start = max(left, (start + end - seconds) / 2)
        return excerpt_start, min(right, excerpt_start + seconds)
    # Match candidate arithmetic before converting extraction/metadata to floats.
    first, last, length = (Decimal(str(value)) for value in (start, end, seconds))
    excerpt_start = max(Decimal(str(left)), (first + last - length) / 2)
    excerpt_end = min(Decimal(str(right)), excerpt_start + length)
    return float(excerpt_start), float(excerpt_end)


def validate_range_evidence(items, left, right):
    for item in items:
        start, end = item.get('start'), item.get('end')
        if (not isinstance(start, (int, float)) or isinstance(start, bool)
                or not isinstance(end, (int, float)) or isinstance(end, bool)
                or not math.isfinite(start) or not math.isfinite(end) or not left <= start < end <= right):
            raise TrackingFailure('EVIDENCE_OUT_OF_RANGE', '추천 근거가 지정한 분석 범위를 벗어났습니다.')
