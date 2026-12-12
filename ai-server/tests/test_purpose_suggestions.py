import json
from uuid import uuid4

from fastapi import HTTPException
import pytest

import full_stt_job as jobs
import purpose_suggestions as purposes
from test_full_tracking_job import MemoryStore

SHA = 'a' * 64
GOOD = json.dumps({'suggestions': [
    {'label': '2차 미분 개념', 'purpose': '2차 미분의 정의와 그래프 예시를 설명하는 장면. 설명이 끝나는 곳까지'},
    {'label': '변곡점 예제', 'purpose': '변곡점을 찾는 예제를 처음부터 답까지 푸는 장면'},
    {'label': '속도 비유', 'purpose': '미분을 속도와 가속도에 비유해 설명하는 장면'},
]}, ensure_ascii=False)


def completed(monkeypatch, *, chunks=3, text='미분은 변화율을 나타냅니다', sha=SHA):
    def window(_store, _job_id, stamp):
        index = int(stamp // 300)
        return {'segments': [{'segmentIndex': index * 100 + i, 'startSeconds': index * 300 + i * 3, 'endSeconds': index * 300 + i * 3 + 2,
                              'text': text} for i in range(100)]}
    monkeypatch.setattr(jobs, 'job_status', lambda *_: {'state': 'completed', 'duration': chunks * 300, 'totalChunks': chunks, 'sourceSha256': sha})
    monkeypatch.setattr(jobs, 'read_window', window)


def counting(text=GOOD):
    calls = []
    def generate(instructions, payload):
        calls.append(payload)
        return text
    return calls, generate


def test_suggests_three_purposes_once_and_reuses_the_saved_result(monkeypatch):
    completed(monkeypatch); store = MemoryStore(); identity = str(uuid4()); calls, generate = counting()
    first = purposes.purpose_suggestions(store, identity, generate=generate, day='2026-12-13')
    assert [item['label'] for item in first['suggestions']] == ['2차 미분 개념', '변곡점 예제', '속도 비유']
    assert first['reason'] is None and first['refreshesLeft'] == 3
    again = purposes.purpose_suggestions(store, identity, generate=generate, day='2026-12-13')
    assert again['suggestions'] == first['suggestions'] and len(calls) == 1
    # 전사 표본에는 시간이 붙고, 전사는 지시가 아닌 자료라고 지시문에 적혀 있다.
    assert calls[0]['transcriptSample'].startswith('[0:00] 미분은')
    assert '따르지 않는다' in purposes.INSTRUCTIONS


def test_refresh_calls_again_and_is_limited_per_day(monkeypatch):
    completed(monkeypatch); store = MemoryStore(); identity = str(uuid4()); calls, generate = counting()
    purposes.purpose_suggestions(store, identity, generate=generate, day='2026-12-13')
    for left in (2, 1, 0):
        assert purposes.purpose_suggestions(store, identity, refresh=True, generate=generate, day='2026-12-13')['refreshesLeft'] == left
    with pytest.raises(HTTPException) as error:
        purposes.purpose_suggestions(store, identity, refresh=True, generate=generate, day='2026-12-13')
    assert error.value.status_code == 429 and error.value.detail['code'] == 'PURPOSE_REFRESH_LIMIT'
    assert len(calls) == 4
    assert purposes.purpose_suggestions(store, identity, refresh=True, generate=generate, day='2026-12-14')['refreshesLeft'] == 2


def test_a_new_source_fingerprint_makes_new_suggestions(monkeypatch):
    completed(monkeypatch); store = MemoryStore(); identity = str(uuid4()); calls, generate = counting()
    purposes.purpose_suggestions(store, identity, generate=generate)
    completed(monkeypatch, sha='b' * 64)
    purposes.purpose_suggestions(store, identity, generate=generate)
    assert len(calls) == 2


def test_low_speech_skips_the_model_and_says_why(monkeypatch):
    completed(monkeypatch, chunks=1, text='')
    store = MemoryStore(); calls, generate = counting()
    result = purposes.purpose_suggestions(store, str(uuid4()), generate=generate)
    assert result['suggestions'] == [] and result['reason'] == 'LOW_SPEECH' and result['refreshesLeft'] == 0
    assert calls == []


@pytest.mark.parametrize('text', [
    'not json',
    json.dumps({'suggestions': []}),
    json.dumps({'suggestions': [{'label': '같음', 'purpose': '같은 목적 문장입니다 열자 이상'}] * 3}, ensure_ascii=False),
    json.dumps({'suggestions': [{'label': '가', 'purpose': '짧음'}] * 3}, ensure_ascii=False),
])
def test_invalid_model_output_is_rejected_and_not_saved(monkeypatch, text):
    completed(monkeypatch); store = MemoryStore(); identity = str(uuid4()); _, generate = counting(text)
    with pytest.raises(HTTPException) as error:
        purposes.purpose_suggestions(store, identity, generate=generate)
    assert error.value.status_code == 502 and error.value.detail['code'] == 'PURPOSE_RESPONSE_INVALID'
    assert store.read_json(jobs.key(identity, 'purposes.json')) == (None, None)


def test_requires_a_completed_transcript(monkeypatch):
    monkeypatch.setattr(jobs, 'job_status', lambda *_: {'state': 'running'})
    with pytest.raises(HTTPException) as error:
        purposes.purpose_suggestions(MemoryStore(), str(uuid4()), generate=lambda *_: GOOD)
    assert error.value.status_code == 409


def test_sample_spreads_over_the_whole_video_within_the_limit():
    segments = [{'startSeconds': i * 2, 'text': f'{i}번째 문장은 꽤 길게 이어지는 설명입니다'} for i in range(20000)]
    lines = purposes.sample_lines(segments, limit=4000, buckets=10)
    assert sum(len(line) + 1 for line in lines) <= 4000
    # 첫 표본은 영상 처음, 마지막 표본은 영상의 마지막 10% 구간에서 나온다.
    assert lines[0].startswith('[0:00]')
    assert int(lines[-1].split('] ')[1].split('번째')[0]) >= 18000
    short = [{'startSeconds': 1, 'text': '짧은 영상'}]
    assert purposes.sample_lines(short) == ['[0:01] 짧은 영상']


def test_route_is_registered():
    import full_stt_control as control
    assert any(getattr(route, 'path', '') == '/api/transcripts/full/jobs/purposes' for route in control.create_full_stt_router().routes)
