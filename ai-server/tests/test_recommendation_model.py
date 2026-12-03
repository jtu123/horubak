import pytest

from recommendation_model import validated_candidates
from tracking_worker import TrackingFailure


def proposal(**patch):
    return {'startSeconds': 10, 'endSeconds': 45, 'title': '시연 장면', 'reason': '제작 목적과 맞는 시각 자료',
            'evidenceIds': ['frame-one'], 'claimKind': 'observable', **patch}


def evidence():
    return [{'id': 'frame-one', 'kind': 'scene', 'start': 25, 'end': 25.001, 'description': '원본 화면'}]


def test_candidate_ids_are_stable_and_real_evidence_is_required():
    args = (evidence(), {'duration': 100}, 'job', 0, 100)
    first = validated_candidates({'candidates': [proposal()]}, *args)
    assert first == validated_candidates({'candidates': [proposal()]}, *args)
    assert first[0]['warnings']
    assert first[0]['id'] != validated_candidates({'candidates': [proposal(startSeconds=11)]}, *args)[0]['id']
    for change in ({'evidenceIds': ['fabricated']}, {'startSeconds': 50, 'endSeconds': 90}, {'endSeconds': 1000},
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
