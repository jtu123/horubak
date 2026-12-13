from copy import deepcopy

import pytest
from fastapi import HTTPException
from fastapi import FastAPI
from fastapi.testclient import TestClient
import threading
import time

import media_render as media
import media_render_captions as captions
from test_media_render import payload


def canonical_payload():
    body = payload()
    body["edit"].update(subtitleVisible=True, captionVersion=1, subtitleWordHighlight=True,
                        captionSegments=[{"startSeconds": 1, "endSeconds": 3, "text": "고정 응답",
                                          "words": [{"startSeconds": 1, "endSeconds": 1.4, "text": "고정"},
                                                    {"startSeconds": 2, "endSeconds": 3, "text": "응답"}]}])
    return body


def test_canonical_relative_words_and_legacy_defaults():
    edit = media.validate_request(canonical_payload()).edit
    assert edit.subtitleWordHighlight and edit.captionSegments[0].words[0].text == "고정"
    assert not media.validate_request(payload()).edit.subtitleWordHighlight


@pytest.mark.parametrize("change", ["word-outside", "word-reversed", "segment-outside", "zero-word", "zero-segment", "none", "missing-version", "srt", "off", "utf16", "nan", "bool"])
def test_canonical_invalid_before_process(change):
    body = canonical_payload()
    segment = body["edit"]["captionSegments"][0]
    if change == "word-outside":
        segment["words"][0]["startSeconds"] = .999
    elif change == "word-reversed":
        segment["words"].reverse()
    elif change == "segment-outside":
        segment["endSeconds"] = 30.000000001
    elif change == "zero-word":
        segment["words"][0]["endSeconds"] = segment["words"][0]["startSeconds"]
    elif change == "zero-segment":
        segment["endSeconds"] = segment["startSeconds"]
    elif change == "none":
        segment["words"] = []
    elif change == "missing-version":
        body["edit"].pop("captionVersion")
    elif change == "srt":
        body["edit"]["subtitleSrt"] = "legacy"
    elif change == "off":
        body["edit"]["subtitleVisible"] = False
    elif change == "utf16":
        segment["text"] = "😀" * 1001
    else:
        segment["words"][0]["startSeconds"] = float("nan") if change == "nan" else True
    with pytest.raises(HTTPException):
        media.validate_request(body)


def test_caption_count_limit():
    body = canonical_payload()
    body["edit"]["captionSegments"] *= 1001
    with pytest.raises(HTTPException):
        media.validate_request(body)


def assembly_payload(count=2):
    body = payload()
    body["aspectRatio"] = "16:9"
    body["clips"] = [{"clipId": f"clip-{index}", "edit": deepcopy(body["edit"])} for index in range(count)]
    del body["clipId"], body["edit"]
    return body


@pytest.mark.parametrize("audio", [True, False])
def test_assembly_pins_output_frame_rate_even_if_filter_rate_is_lost(tmp_path, monkeypatch, audio):
    value = media.validate_assembly(assembly_payload())
    session = media.AssemblySession(threading.Lock(), value, directory=tmp_path)
    commands = []
    monkeypatch.setattr(session, "run", commands.append)
    session.encode_clip(value.clips[0].edit, "local-source", "segment.mp4", normalized=True, audio=audio)
    command, = commands
    assert command[command.index("-r") + 1] == "30"
    assert command.index("-r") > command.index("-i")
    assert "fps=30,setpts=PTS-STARTPTS" in command[command.index("-vf") + 1]


def test_assembly_accepts_twenty_maximum_clips_without_changing_saved_ratios():
    body = assembly_payload(20)
    for clip in body["clips"]:
        clip["edit"]["endSeconds"] = 60
    value = media.validate_assembly(body)
    assert value.duration == 1200
    assert value.clips[0].edit.aspectRatio == "9:16"
    assert value.aspectRatio == "16:9"


@pytest.mark.parametrize("change", ["empty", "21", "duplicate", "short", "outside", "ratio"])
def test_invalid_assembly_before_native(change):
    body = assembly_payload(21 if change == "21" else 2)
    if change == "empty":
        body["clips"] = []
    elif change == "duplicate":
        body["clips"][1]["clipId"] = body["clips"][0]["clipId"]
    elif change == "short":
        body["clips"][0]["edit"]["endSeconds"] = 29.9999
    elif change == "outside":
        body["clips"][0]["edit"].update(startSeconds=90, endSeconds=120)
    elif change == "ratio":
        body["aspectRatio"] = "bad"
    with pytest.raises(HTTPException):
        media.validate_assembly(body)


def test_ass_keyword_color_bold_and_word_underlining_are_independent():
    body = canonical_payload()
    body["edit"].update(subtitleBold=False, subtitleHighlightKeywords=["고정"], subtitleHighlightColor="#123456")
    text = captions.build_ass(media.validate_request(body).edit)
    assert "0:00:01.00,0:00:01.40" in text
    assert "{\\c&H563412&\\b-1\\u1}고정" in text
    assert "{\\c&H563412&\\b-1\\u0}고정" in text  # keyword persists during gap
    assert "{\\c&Hffffff&\\b0\\u1}응답" in text
    body["edit"]["subtitleWordHighlight"] = False
    text = captions.build_ass(media.validate_request(body).edit)
    assert "\\u1" not in text and "563412" in text


@pytest.mark.parametrize("text,keywords,expected", [
    ("축구장", ["축구", "구장"], [True, True, False]),
    ("축구장", ["구장", "축구"], [True, True, False]),
    ("축구장", ["축", "축구"], [True, True, False]),
    ("축구구장", ["축구", "구장"], [True] * 4),
    ("Goal goal GOAL", ["goal"], [True] * 4 + [False] + [True] * 4 + [False] + [True] * 4),
    ("a+b [goal]", ["a+b", "[goal]"], [True] * 3 + [False] + [True] * 6),
    ("한 글", ["", " "], [False, True, False]),
])
def test_keyword_longest_nonoverlapping_policy_matches_preview(text, keywords, expected):
    assert captions._keyword_mask(text, keywords) == expected


def test_overlapping_keyword_retains_base_color_on_unmatched_suffix():
    body = canonical_payload()
    body["edit"].update(subtitleWordHighlight=False, subtitleBold=False,
                        subtitleHighlightKeywords=["축구", "구장"], subtitleHighlightColor="#ff0000",
                        captionSegments=[{"startSeconds": 1, "endSeconds": 3, "text": "축구장", "words": []}])
    ass = captions.build_ass(media.validate_request(body).edit)
    assert "{\\c&H0000ff&\\b-1\\u0}축구{\\c&Hffffff&\\b0\\u0}장" in ass


def test_inward_short_word_keeps_entire_base_caption_and_original_times():
    body = canonical_payload()
    segment = body["edit"]["captionSegments"][0]
    segment.update(startSeconds=0, endSeconds=2, text="아주 짧음",
                   words=[{"startSeconds": .100, "endSeconds": .105, "text": "아주"},
                          {"startSeconds": .311, "endSeconds": .329, "text": "짧음"}])
    edit = media.validate_request(body).edit
    text = captions.build_ass(edit)
    assert "0:00:00.32,0:00:00.32" not in text
    assert "\\u1" not in text and "아주 짧음" in text
    assert edit.captionSegments[0].words[0].endSeconds == .105
    assert "0:00:00.00,0:00:02.00" in text


def test_inward_noncollapsed_word_and_mismatched_text_fallback():
    body = canonical_payload()
    body["edit"]["captionSegments"][0]["words"][0].update(startSeconds=1.001, endSeconds=1.409)
    text = captions.build_ass(media.validate_request(body).edit)
    assert "0:00:01.01,0:00:01.40" in text
    body["edit"]["captionSegments"][0]["text"] = "수동 변경"
    text = captions.build_ass(media.validate_request(body).edit)
    assert "\\u1" not in text and "수동 변경" in text


def test_literal_command_characters_are_escaped_without_changing_unicode():
    text = captions.ass_literal("한국어 {\\pos(1,2)} \\N \\n \\h\n두번째")
    assert "\\{{}\\\u2060pos(1,2)\\}" in text
    for suffix in ["N", "n", "h"]:
        assert "\\\u2060" + suffix in text
    assert "\\N두번째" in text and "한국어" in text


def test_ass_byte_and_event_caps(monkeypatch):
    edit = media.validate_request(canonical_payload()).edit
    monkeypatch.setattr(captions, "MAX_ASS_BYTES", 200)
    with pytest.raises(ValueError, match="byte"):
        captions.build_ass(edit)
    monkeypatch.setattr(captions, "MAX_ASS_BYTES", 8 * 1024 ** 2)
    monkeypatch.setattr(captions, "MAX_ASS_EVENTS", 1)
    with pytest.raises(ValueError, match="event"):
        captions.build_ass(edit)


@pytest.mark.parametrize("kind", ["caption", "word", "ass"])
def test_request_aggregate_limits_before_storage(tmp_path, monkeypatch, kind):
    body = assembly_payload(5 if kind == "caption" else 1)
    edit = canonical_payload()["edit"]
    if kind == "caption":
        edit["captionSegments"] *= 1000
        for clip in body["clips"]:
            clip["edit"] = deepcopy(edit)
    elif kind == "word":
        edit["captionSegments"][0]["words"] = [{"startSeconds": 1, "endSeconds": 2, "text": "단어"}] * 256
        edit["captionSegments"] *= 79
        body["clips"][0]["edit"] = edit
    else:
        body["clips"][0]["edit"] = edit
        monkeypatch.setattr(media, "MAX_ASS_BYTES", 100)
    if kind != "ass":
        with pytest.raises(HTTPException):
            media.validate_assembly(body)
    else:
        lock = threading.Lock()
        lock.acquire()
        session = media.AssemblySession(lock, media.validate_assembly(body), directory=tmp_path / "render")
        monkeypatch.setattr(media, "create_store", lambda: pytest.fail("ASS limit before storage"))
        try:
            with pytest.raises(HTTPException) as error:
                session.encode()
            assert error.value.detail["code"] == "MEDIA_RENDER_INVALID"
        finally:
            session.close()


def test_internal_json_limit_rejects_before_storage(monkeypatch):
    monkeypatch.setenv("MEDIA_RENDER_ENABLED", "1")
    monkeypatch.setattr(media, "MAX_JSON_BYTES", 1000)
    monkeypatch.setattr(media, "create_store", lambda: pytest.fail("storage must not start"))
    app = FastAPI()
    app.include_router(media.create_media_router(threading.Lock()))
    with TestClient(app) as client:
        response = client.post("/api/media/render-assembly", content=b" " * 1001)
    assert response.status_code == 422


def test_assembly_temporary_observation_and_deadlines(tmp_path, monkeypatch):
    lock = threading.Lock()
    lock.acquire()
    session = media.AssemblySession(lock, media.validate_assembly(assembly_payload()), directory=tmp_path / "assembly")
    assert 898 < session.processing_deadline - time.monotonic() <= 900
    assert 958 < session.deadline - time.monotonic() <= 960
    monkeypatch.setattr(media, "MAX_TEMPORARY_BYTES", 100)
    (session.directory / "segment-000.mp4").write_bytes(b"x" * 101)
    try:
        with pytest.raises(HTTPException) as error:
            session.run(["unused"])
        assert error.value.detail["code"] == "MEDIA_RENDER_TOO_LARGE"
        with pytest.raises(HTTPException) as error:
            session.check_files()
        assert error.value.detail["code"] == "MEDIA_RENDER_TOO_LARGE"
    finally:
        session.close()
    assert not lock.locked() and not session.directory.exists()
