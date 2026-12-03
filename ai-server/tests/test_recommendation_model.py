import pytest

from recommendation_model import ModelResult, validated_candidates
from tracking_worker import TrackingFailure


def proposal(**patch):
    return {'startSeconds': 10, 'durationSeconds': 35, 'title': '시연 장면', 'reason': '제작 목적과 맞는 시각 자료',
            'evidenceIds': ['frame-one'], 'claimKind': 'observable', **patch}


def evidence():
    return [{'id': 'frame-one', 'kind': 'scene', 'start': 25, 'end': 25.001, 'description': '원본 화면'}]


def test_private_model_schema_requires_a_30_to_60_second_duration():
    schema = ModelResult.model_json_schema()['$defs']['ProposedCandidate']
    assert 'endSeconds' not in schema['properties']
    assert 'durationSeconds' in schema['required']
    duration = schema['properties']['durationSeconds']
    assert duration['minimum'] == 30 and duration['maximum'] == 60


@pytest.mark.parametrize('duration', [20, 29.9999, 60.0001, float('inf'), float('nan')])
def test_excerpt_or_out_of_range_duration_cannot_be_a_model_candidate(duration):
    candidate = proposal(startSeconds=121.3785035, endSeconds=141.3785035, durationSeconds=duration)
    with pytest.raises(ValueError):
        ModelResult.model_validate({'candidates': [candidate]})


def test_model_duration_maps_to_existing_public_end_without_padding():
    candidate = {'startSeconds': 121.3785035, 'durationSeconds': 30, 'title': '검증 후보',
                 'reason': '실제 발췌 근거', 'evidenceIds': ['video-actual', 'audio-actual'], 'claimKind': 'sequence'}
    refs = [{'id': 'video-actual', 'kind': 'scene', 'start': 121.3785035, 'end': 141.3785035, 'description': '무음 발췌'},
            {'id': 'audio-actual', 'kind': 'sound', 'start': 121.3785035, 'end': 141.3785035, 'description': '음성 발췌'}]
    result = validated_candidates({'candidates': [candidate]}, refs, {'duration': 262.757007}, 'job', 0, 262.757007)
    assert result[0]['startSeconds'] == candidate['startSeconds']
    assert result[0]['endSeconds'] == candidate['startSeconds'] + candidate['durationSeconds']
    assert result[0]['endSeconds'] == pytest.approx(151.3785035)
    assert 'durationSeconds' not in result[0]


def test_duration_does_not_relax_candidate_center_guard():
    with pytest.raises(TrackingFailure):
        validated_candidates({'candidates': [proposal(durationSeconds=30)]}, evidence(), {'duration': 100}, 'job', 0, 25)


def test_duration_does_not_relax_audio_containment_guard():
    candidate = proposal(durationSeconds=30, claimKind='sound', evidenceIds=['audio-actual'])
    refs = [{'id': 'audio-actual', 'kind': 'sound', 'start': 20, 'end': 40, 'description': '실제 음성 발췌'}]
    assert validated_candidates({'candidates': [candidate]}, refs, {'duration': 100}, 'job', 0, 100)
    refs[0]['end'] = 41
    with pytest.raises(TrackingFailure):
        validated_candidates({'candidates': [candidate]}, refs, {'duration': 100}, 'job', 0, 100)


def test_candidate_ids_are_stable_and_real_evidence_is_required():
    args = (evidence(), {'duration': 100}, 'job', 0, 100)
    first = validated_candidates({'candidates': [proposal()]}, *args)
    assert first == validated_candidates({'candidates': [proposal()]}, *args)
    assert first[0]['warnings']
    assert first[0]['id'] != validated_candidates({'candidates': [proposal(startSeconds=11)]}, *args)[0]['id']
    for change in ({'evidenceIds': ['fabricated']}, {'startSeconds': 50, 'durationSeconds': 40}, {'startSeconds': 90},
                   {'claimKind': 'sequence'}, {'claimKind': 'sound'}):
        with pytest.raises(TrackingFailure):
            validated_candidates({'candidates': [proposal(**change)]}, *args)


def test_empty_is_not_invalid_model_response():
    assert validated_candidates({'candidates': []}, [], {'duration': 100}, 'job', 0, 100) == []


@pytest.mark.parametrize('field,value', [
    ('title', ' '), ('reason', '\t\n'), ('title', '\ufeff'),
    ('title', 'a\x00b'), ('reason', 'a\x08b'), ('reason', 'a\x1fb'),
])
def test_model_text_rejects_values_the_public_contract_cannot_read(field, value):
    with pytest.raises(ValueError):
        validated_candidates({'candidates': [proposal(**{field: value})]}, evidence(), {'duration': 100}, 'job', 0, 100)


def test_model_text_preserves_korean_and_valid_length_boundaries():
    candidate = proposal(title='가' * 150, reason='설' * 1000)
    result = validated_candidates({'candidates': [candidate]}, evidence(), {'duration': 100}, 'job', 0, 100)
    assert result[0]['title'] == candidate['title']
    assert result[0]['reason'] == candidate['reason']


@pytest.mark.parametrize('field,value', [('title', '😀' * 76), ('reason', '😀' * 501)], ids=['title', 'reason'])
def test_model_text_length_uses_the_public_utf16_limit(field, value):
    with pytest.raises(ValueError):
        validated_candidates({'candidates': [proposal(**{field: value})]}, evidence(), {'duration': 100}, 'job', 0, 100)


def test_model_text_preserves_emoji_at_the_public_utf16_boundary():
    candidate = proposal(title='😀' * 75, reason='😀' * 500)
    result = validated_candidates({'candidates': [candidate]}, evidence(), {'duration': 100}, 'job', 0, 100)
    assert result[0]['title'] == candidate['title']
    assert result[0]['reason'] == candidate['reason']


def test_valid_candidate_still_survives_an_unusable_candidate():
    result = validated_candidates({'candidates': [proposal(evidenceIds=['unknown']), proposal()]},
                                  evidence(), {'duration': 100}, 'job', 0, 100)
    assert len(result) == 1 and result[0]['title'] == '시연 장면'


def test_duplicate_evidence_ids_are_normalized_before_identity_and_publication():
    args = (evidence(), {'duration': 100}, 'job', 0, 100)
    repeated = validated_candidates({'candidates': [proposal(evidenceIds=['frame-one', 'frame-one'])]}, *args)
    original = validated_candidates({'candidates': [proposal()]}, *args)
    assert repeated == original
    assert len(repeated[0]['evidence']) == 1


def test_sequence_requires_actual_contained_video_evidence():
    refs = [{'id': 'video-actual', 'kind': 'scene', 'start': 20, 'end': 40, 'description': '실제 무음 발췌'}]
    candidate = proposal(claimKind='sequence', evidenceIds=['video-actual'])
    assert validated_candidates({'candidates': [candidate]}, refs, {'duration': 100}, 'job', 0, 100)
    refs[0]['start'] = 5
    with pytest.raises(TrackingFailure):
        validated_candidates({'candidates': [candidate]}, refs, {'duration': 100}, 'job', 0, 100)
