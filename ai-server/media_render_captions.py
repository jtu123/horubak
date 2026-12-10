"""Validate server-canonical caption boundaries and generate bounded ASS."""
from decimal import Decimal, ROUND_CEILING, ROUND_FLOOR
import re

from pydantic import BaseModel, ConfigDict, Field

MAX_JSON_BYTES = 3 * 1024 ** 2
MAX_ASS_BYTES = 8 * 1024 ** 2
MAX_ASS_EVENTS = 50000


class CaptionWord(BaseModel):
    model_config = ConfigDict(extra="forbid", allow_inf_nan=False)
    startSeconds: float = Field(ge=0, strict=True)
    endSeconds: float = Field(gt=0, strict=True)
    text: str = Field(min_length=1, max_length=2000)


class CaptionSegment(CaptionWord):
    words: list[CaptionWord] = Field(default_factory=list, max_length=256)


def decimal(value):
    return Decimal(str(value))


def validate_captions(edit, duration):
    """All coordinates are clip-relative; never round outward to accept data."""
    if edit.captionVersion is None:
        if edit.captionSegments or edit.subtitleWordHighlight:
            raise ValueError("canonical captions required")
        return
    if not edit.subtitleVisible or edit.subtitleSrt:
        raise ValueError("ambiguous caption input")
    real_words = 0
    for segment in edit.captionSegments:
        start, end = decimal(segment.startSeconds), decimal(segment.endSeconds)
        if not 0 <= start < end <= duration:
            raise ValueError("caption outside clip")
        for item in [segment, *segment.words]:
            if (len(item.text.encode("utf-16-le")) // 2 > 2000
                    or not item.text.strip()
                    or re.search(r"[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]", item.text)):
                raise ValueError("invalid caption text")
        previous = start
        for word in segment.words:
            word_start, word_end = decimal(word.startSeconds), decimal(word.endSeconds)
            if not previous <= word_start < word_end <= end:
                raise ValueError("word outside caption or unordered")
            previous = word_start
            real_words += 1
    if edit.subtitleWordHighlight and not real_words:
        raise ValueError("real words required")


def validate_caption_totals(edits):
    if (sum(len(edit.captionSegments) for edit in edits) > 4000
            or sum(len(segment.words) for edit in edits for segment in edit.captionSegments) > 20000):
        raise ValueError("caption input limit")


def ass_literal(text):
    # WORD JOINER prevents a literal backslash followed by N/n/h from becoming
    # a libass command. Escaped braces are libass's literal brace syntax.
    escapes = {"\\": "\\\u2060", "{": "\\{{}", "}": "\\}", "\n": "\\N"}
    return "".join(escapes.get(char, char) for char in text.replace("\r\n", "\n").replace("\r", "\n"))


def _color(value):
    return value[5:7] + value[3:5] + value[1:3]


def _word_spans(segment):
    # A clip may begin/end inside an utterance. In that case the canonical
    # caption intentionally retains the full utterance while its word timings
    # contain only words intersecting the clip. Map those words as an exact,
    # ordered subsequence of the displayed text; never infer missing tokens or
    # attach timing to a merely similar phrase.
    positions = [index for index, char in enumerate(segment.text) if not char.isspace()]
    flattened = "".join(segment.text[index] for index in positions)
    words = ["".join(word.text.split()) for word in segment.words]
    spans, offset = [], 0
    for word, token in zip(segment.words, words):
        if not token:
            return []
        found = flattened.find(token, offset)
        if found < 0:
            return []  # Edited/mismatched text never receives guessed timing.
        spans.append((word, positions[found], positions[found + len(token) - 1] + 1))
        offset = found + len(token)
    return spans


def _keyword_mask(text, keywords):
    # Match SubtitleText: stable longest-first literal alternatives, with one
    # left-to-right non-overlapping scan (not the union of separate searches).
    ordered = sorted(filter(None, keywords), key=lambda word: len(word.encode("utf-16-le", errors="surrogatepass")), reverse=True)
    mask = [False] * len(text)
    if ordered:
        pattern = "|".join(re.escape(keyword) for keyword in ordered)
        for match in re.finditer(pattern, text, re.IGNORECASE):
            mask[match.start():match.end()] = [True] * (match.end() - match.start())
    return mask


def _styled_text(text, keywords, active, edit):
    underlined = [False] * len(text)
    for left, right in active:
        underlined[left:right] = [True] * (right - left)
    boundaries = [0, *(index for index in range(1, len(text))
                        if (keywords[index], underlined[index]) != (keywords[index - 1], underlined[index - 1])), len(text)]
    runs = []
    for start, end in zip(boundaries, boundaries[1:]):
        keyword, underline = keywords[start], underlined[start]
        color = _color(edit.subtitleHighlightColor if keyword else edit.subtitleColor)
        tags = f"{{\\c&H{color}&\\b{-1 if keyword or edit.subtitleBold else 0}\\u{int(underline)}}}"
        runs.append(tags + ass_literal(text[start:end]))
    return "".join(runs)


def build_ass(edit, check=None):
    """Use actual word boundaries, rounded inward only for active underline."""
    alignment = {"bottom": 2, "center": 5, "top": 8}[edit.subtitlePosition]
    header = ("[Script Info]\nScriptType: v4.00+\nPlayResX: 384\nPlayResY: 288\nScaledBorderAndShadow: yes\nYCbCr Matrix: None\nWrapStyle: 0\n"
              "[V4+ Styles]\nFormat: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding\n"
              f"Style: Default,Noto Sans CJK KR,{edit.subtitleSize},&H00{_color(edit.subtitleColor)},&H00FFFFFF,&H00000000,&H00000000,{-1 if edit.subtitleBold else 0},0,0,0,100,100,0,0,1,1,0,{alignment},10,10,40,1\n"
              "[Events]\nFormat: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text\n")
    plans = []
    for segment in edit.captionSegments:
        if check:
            check()
        start = int((decimal(segment.startSeconds) * 100).to_integral_value(rounding=ROUND_CEILING))
        end = int((decimal(segment.endSeconds) * 100).to_integral_value(rounding=ROUND_FLOOR))
        if start >= end:
            continue
        active = []
        if edit.subtitleWordHighlight:
            for word, left, right in _word_spans(segment):
                first = int((decimal(word.startSeconds) * 100).to_integral_value(rounding=ROUND_CEILING))
                last = int((decimal(word.endSeconds) * 100).to_integral_value(rounding=ROUND_FLOOR))
                if first < last:
                    active.append((first, last, left, right))
        boundaries = sorted({start, end, *(point for first, last, _, _ in active for point in (first, last))})
        plans.append((segment, active, boundaries))
    if sum(max(0, len(boundaries) - 1) for _, _, boundaries in plans) > MAX_ASS_EVENTS:
        raise ValueError("ASS event limit")
    lines, size = [header], len(header.encode("utf-8"))
    if size > MAX_ASS_BYTES:
        raise ValueError("ASS byte limit")
    for segment, active, boundaries in plans:
        keywords = _keyword_mask(segment.text, edit.subtitleHighlightKeywords)
        for start, end in zip(boundaries, boundaries[1:]):
            if check:
                check()
            if start >= end:
                continue
            selected = [(left, right) for first, last, left, right in active if first <= start < last]
            line = f"Dialogue: 0,{_ass_time(start)},{_ass_time(end)},Default,,0,0,0,,{_styled_text(segment.text, keywords, selected, edit)}\n"
            size += len(line.encode("utf-8"))
            if size > MAX_ASS_BYTES:
                raise ValueError("ASS byte limit")
            lines.append(line)
    return "".join(lines)


def _ass_time(centiseconds):
    hours, remainder = divmod(centiseconds, 360000)
    minutes, remainder = divmod(remainder, 6000)
    seconds, fraction = divmod(remainder, 100)
    return f"{hours}:{minutes:02}:{seconds:02}.{fraction:02}"
