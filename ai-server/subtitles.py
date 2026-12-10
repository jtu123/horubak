"""Lee's subtitle grouping, retaining original media seconds."""
MAX_SUBTITLE_SECONDS = 3.0
MAX_SUBTITLE_CHARACTERS = 28
MAX_WORD_GAP_SECONDS = 0.6
# Match ECMAScript trim in the optional word contract; legacy subtitle grouping
# continues to use its original text/rounding rules.
WORD_TEXT_WHITESPACE = ('\t\n\v\f\r \u00a0\u1680\u2000\u2001\u2002\u2003\u2004\u2005'
                        '\u2006\u2007\u2008\u2009\u200a\u2028\u2029\u202f\u205f\u3000\ufeff')


def make_subtitle(words, include_words=False):
    subtitle = {
        "start": round(words[0].start, 3),
        "end": round(words[-1].end, 3),
        "text": "".join(word.word for word in words).strip(),
    }
    if include_words:
        if len(words) > 256:
            raise ValueError('Subtitle exceeds its word budget')
        # Preserve recognizer precision. Intersect with the existing rounded
        # subtitle interval rather than extending it with an epsilon.
        timed = [{"startSeconds": max(subtitle["start"], word.start),
                  "endSeconds": min(subtitle["end"], word.end), "text": word.word}
                 for word in words
                 if max(subtitle["start"], word.start) < min(subtitle["end"], word.end)]
        if timed:
            subtitle["words"] = timed
    return subtitle


def split_subtitles(segment, include_words=False):
    words = segment.words or []
    if not words:
        text = segment.text.strip()
        start, end = round(segment.start, 3), round(segment.end, 3)
        return [{"start": start, "end": end, "text": text}] if text and end > start else []
    subtitles, current_words = [], []
    for word in words:
        if current_words:
            text = "".join(item.word for item in current_words) + word.word
            if (word.end - current_words[0].start > MAX_SUBTITLE_SECONDS
                    or len(text.strip()) > MAX_SUBTITLE_CHARACTERS
                    or word.start - current_words[-1].end > MAX_WORD_GAP_SECONDS):
                subtitles.append(make_subtitle(current_words, include_words))
                current_words = []
        current_words.append(word)
        if word.word.rstrip().endswith((".", "?", "!", "。", "？", "！")):
            subtitles.append(make_subtitle(current_words, include_words))
            current_words = []
    if current_words:
        subtitles.append(make_subtitle(current_words, include_words))
    results = []
    for subtitle in subtitles:
        if not subtitle["text"]:
            continue
        if subtitle["end"] <= subtitle["start"]:
            if results:
                results[-1]["text"] += subtitle["text"]
            continue
        results.append(subtitle)
    return results
