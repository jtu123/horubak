from types import SimpleNamespace
import io
import json
import wave

import numpy as np
import pytest

import full_stt_worker as worker
from subtitles import make_subtitle, split_subtitles


def test_bounded_pcm_input_bypasses_second_pyav_decode_and_normalizes_samples(tmp_path):
    path=tmp_path/'window.wav'
    with wave.open(str(path),'wb') as output:
        output.setparams((1,2,16000,0,'NONE','not compressed'))
        output.writeframes(np.array([-32768,0,16384,32767],dtype='<i2').tobytes())
    audio=worker.load_pcm(path)
    assert audio.dtype==np.float32 and audio.shape==(4,)
    assert audio.tolist()==[-1.,0.,.5,32767/32768]


@pytest.mark.parametrize('channels,rate,length',[(2,16000,4),(1,8000,4),(1,16000,304*16000+1)])
def test_unsupported_or_oversize_pcm_is_rejected_before_whisper(tmp_path,channels,rate,length):
    path=tmp_path/'bad.wav'
    with wave.open(str(path),'wb') as output:
        output.setparams((channels,2,rate,0,'NONE','not compressed'))
        output.writeframes(bytes(length*channels*2))
    with pytest.raises(ValueError): worker.load_pcm(path)


def test_overlap_words_have_one_core_owner_and_original_times_are_clamped():
    def segment():
        return SimpleNamespace(words=[SimpleNamespace(start=1.4,end=2.4,word=' 경계'),
                                      SimpleNamespace(start=2.2,end=2.7,word=' 다음.')],text='',start=0,end=4)
    left=worker.owned_segments([segment()],298,0,300,0)
    right=worker.owned_segments([segment()],298,300,600,len(left))
    assert ''.join(item['text'] for item in left)=='경계'
    assert ''.join(item['text'] for item in right)=='다음.'
    assert left[-1]['endSeconds']==300 and right[0]['startSeconds']==300.2
    assert [item['segmentIndex'] for item in left+right]==[0,1]


def test_silence_is_a_valid_empty_transcript():
    assert worker.owned_segments([],0,0,300,10)==[]


def word(start, end, text):
    return SimpleNamespace(start=start, end=end, word=text)


def test_original_word_times_and_text_survive_subtitle_grouping():
    segment = SimpleNamespace(words=[word(.05, .35, ' 오늘'), word(.35, .8, ' 배웁니다.')],
                              text=' 오늘 배웁니다.', start=.05, end=.8)
    result = worker.owned_segments([segment], 300, 300, 600, 7)
    assert result == [{'segmentIndex': 7, 'startSeconds': 300.05, 'endSeconds': 300.8,
                       'text': '오늘 배웁니다.', 'words': [
                           {'startSeconds': 300.05, 'endSeconds': 300.35, 'text': ' 오늘'},
                           {'startSeconds': 300.35, 'endSeconds': 300.8, 'text': ' 배웁니다.'}]}]


def test_word_preservation_is_opt_in_for_existing_short_transcription_callers():
    segment = SimpleNamespace(words=[word(.1, .4, ' 안녕'), word(.4, .7, ' 세상.')],
                              text='', start=.1, end=.7)
    assert split_subtitles(segment) == [{'start': .1, 'end': .7, 'text': '안녕 세상.'}]
    timed = split_subtitles(segment, include_words=True)
    assert timed[0]['words'][0] == {'startSeconds': .1, 'endSeconds': .4, 'text': ' 안녕'}


def test_words_are_intersected_with_the_rounded_utterance_without_time_expansion():
    segment = SimpleNamespace(words=[word(.0004, .1006, ' 앞'), word(.1006, .2004, ' 뒤.')],
                              text='', start=0, end=.2004)
    result = worker.owned_segments([segment], 0, 0, 300, 0)[0]
    assert (result['startSeconds'], result['endSeconds']) == (0, .2)
    assert result['words'] == [
        {'startSeconds': .0004, 'endSeconds': .1006, 'text': ' 앞'},
        {'startSeconds': .1006, 'endSeconds': .2, 'text': ' 뒤.'}]


def test_word_times_are_owned_once_and_clipped_at_the_300_second_boundary():
    segment = SimpleNamespace(words=[word(1.4, 2.4, ' 경계'), word(2.2, 2.7, ' 다음.')],
                              text='', start=0, end=4)
    left = worker.owned_segments([segment], 298, 0, 300, 0)
    right = worker.owned_segments([segment], 298, 300, 600, len(left))
    assert left[0]['words'] == [{'startSeconds': 299.4, 'endSeconds': 300, 'text': ' 경계'}]
    assert right[0]['words'] == [{'startSeconds': 300.2, 'endSeconds': 300.7, 'text': ' 다음.'}]


def test_missing_word_times_remain_absent_instead_of_being_estimated():
    segment = SimpleNamespace(words=None, text='구형 전사', start=.1, end=.7)
    assert worker.owned_segments([segment], 300, 300, 600, 0) == [
        {'segmentIndex': 0, 'startSeconds': 300.1, 'endSeconds': 300.7, 'text': '구형 전사'}]


@pytest.mark.parametrize('invalid', [word(True, 2, '예'), word(None, 2, '예'),
                                   word(float('nan'), 2, '예'), word(0, 2, ''),
                                   word(0, 2, ' \t'), word(0, 2, '잘못\x00된'),
                                   word(0, 2, '가' * 2001), word(0, 2, None),
                                   word(0, 2, '제어\x01문자'), word(0, 2, '제어\x7f문자'),
                                   word(0, 2, '😀' * 1001), word(0, 2, '\ufeff'),
                                   word(0, 2, '\ufeff \ufeff\t\ufeff')])
def test_invalid_recognizer_words_are_not_published_or_replaced_with_estimated_times(invalid):
    segment = SimpleNamespace(words=[invalid], text='대신 만들어 넣으면 안 됨', start=0, end=2)
    assert worker.owned_segments([segment], 0, 0, 300, 0) == []


def test_unrepresentable_sub_millisecond_word_does_not_receive_an_invented_interval():
    segment = SimpleNamespace(words=[word(.0001, .0002, ' 짧음.')], text='', start=0, end=.0002)
    assert worker.owned_segments([segment], 0, 0, 300, 0) == []


def test_timed_subtitle_word_budget_is_bounded():
    with pytest.raises(ValueError):
        make_subtitle([word(0, 1, '가')] * 257, include_words=True)


def test_word_text_limit_matches_javascript_utf16_units_without_rewriting_unicode():
    text = '😀' * 1000
    segment = SimpleNamespace(words=[word(0, 1, text)], text='', start=0, end=1)
    assert worker.owned_segments([segment], 0, 0, 300, 0)[0]['words'][0]['text'] == text


def test_worker_rejects_oversized_timed_payload_without_publishing_recognized_text(tmp_path, monkeypatch):
    output = tmp_path / 'result.json'
    segments = [SimpleNamespace(words=[word(index + .1, index + .9, '가' * 2000)],
                                text='', start=index, end=index + 1) for index in range(201)]
    model = SimpleNamespace(transcribe=lambda *_args, **_kwargs: (segments, None))
    monkeypatch.setattr(worker, 'get_model', lambda: model)
    monkeypatch.setattr(worker, 'load_pcm', lambda _: np.zeros(16000, dtype=np.float32))
    monkeypatch.setattr(worker.sys, 'stdin', io.StringIO(json.dumps(
        {'audio': 'fixed-test.wav', 'output': str(output), 'offset': 0, 'start': 0, 'end': 300, 'base': 0}) + '\n'))
    worker.main()
    payload = json.loads(output.read_text(encoding='utf-8'))
    assert payload['error'] == 'STT_FAILED' and payload['errorType'] == 'ValueError'
    assert 'segments' not in payload and '가' * 2000 not in output.read_text(encoding='utf-8')
