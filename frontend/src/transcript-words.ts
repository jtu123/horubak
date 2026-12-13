import type { Clip, EditState, Project, TranscriptWord, Utterance } from './types';
import type { FullSource } from './full-tracking-model';
import { sameStoredSource } from './full-tracking-model';
import type { FullTranscriptionJob } from './full-transcription-model';
import { validClipSpan } from './lib';

/** Optional recognized words use source seconds; legacy utterances stay wordless. */
export function validTranscriptWords(value: unknown, start: number, end: number): value is TranscriptWord[] {
  if (!Array.isArray(value) || value.length < 1 || value.length > 256) return false;
  let previous = start;
  for (const raw of value) {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return false;
    const word = raw as Record<string, unknown>;
    if (Object.keys(word).length !== 3 || Object.keys(word).some(key => !['startSeconds', 'endSeconds', 'text'].includes(key))
      || typeof word.startSeconds !== 'number' || !Number.isFinite(word.startSeconds)
      || typeof word.endSeconds !== 'number' || !Number.isFinite(word.endSeconds)
      || word.startSeconds < start || word.endSeconds > end || word.endSeconds <= word.startSeconds || word.startSeconds < previous
      || typeof word.text !== 'string' || !word.text.trim() || word.text.length > 2000
      || /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/u.test(word.text)) return false;
    previous = word.startSeconds;
  }
  return true;
}

/** The playback clock uses the whole current window, never a list's page/filter. */
export function transcriptPreview(edit: EditState, items: Utterance[], time: number, hasTranscript: boolean): {
  edit: EditState; words: TranscriptWord[] | undefined; nextChange?: number;
} {
  if (!edit.subtitleVisible || !hasTranscript) return { edit, words: undefined };
  // Compute the next boundary once per caption update, not on every video frame.
  let nextChange = edit.end;
  for (const item of items) {
    if (item.end <= time) continue;
    if (item.start > time) {
      nextChange = Math.min(nextChange, item.start);
      continue;
    }
    const word = edit.subtitleWordHighlight ? item.words?.find(w => w.endSeconds > time) : undefined;
    const boundary = word ? (time < word.startSeconds ? word.startSeconds : word.endSeconds) : item.end;
    return { edit: { ...edit, subtitle: item.text }, words: item.words, nextChange: Math.min(nextChange, boundary) };
  }
  return { edit: { ...edit, subtitle: '' }, words: undefined, nextChange };
}

export function subtitleWordParts(text: string, words: TranscriptWord[] | undefined, time: number): Array<{ text: string; active: boolean }> {
  const fallback = [{ text, active: false }];
  if (!validTranscriptWords(words, 0, 36000)) return fallback;
  const parts: Array<{ text: string; active: boolean }> = [];
  let cursor = 0;
  for (const word of words) {
    const token = word.text.trim();
    const index = text.indexOf(token, cursor);
    // Do not apply another utterance's timing to edited or mismatched text.
    if (index < 0) return fallback;
    if (index > cursor) parts.push({ text: text.slice(cursor, index), active: false });
    parts.push({ text: token, active: time >= word.startSeconds && time < word.endSeconds });
    cursor = index + token.length;
  }
  if (cursor < text.length) parts.push({ text: text.slice(cursor), active: false });
  return parts;
}

export function buildClipWordTiming({ project, clip, items, source, job }: {
  project: Project; clip: Clip; items: Utterance[]; source: FullSource | null; job: FullTranscriptionJob | null;
}) {
  if (!source || !job || job.state !== 'completed' || !job.sourceSha256 || !sameStoredSource(source, job.source)
    || source.filename.normalize('NFC') !== project.sourceName.normalize('NFC')
    || Math.abs(source.duration - project.duration) > .5 || project.fileSize !== undefined && source.size !== project.fileSize) {
    throw new Error('완료된 전사와 현재 원본을 먼저 확인해 주세요.');
  }
  const { start, end } = clip.edit;
  if (!Number.isFinite(start) || !Number.isFinite(end) || start < 0 || end > source.duration || end > project.duration || !validClipSpan(start, end)) {
    throw new Error('어절 자료를 받을 클립 구간을 확인해 주세요.');
  }
  const pinned = clip.recommendationRef?.transcript;
  if (clip.recommendationRef && clip.recommendationRef.sourceUploadId !== source.uploadId
    || pinned && (pinned.jobId !== job.id || pinned.sourceSha256 !== job.sourceSha256)) {
    throw new Error('클립 근거의 전사나 원본이 바뀌었어요.');
  }
  const words: Array<{ utteranceId: string; text: string; sourceStartSeconds: number; sourceEndSeconds: number; clipStartSeconds: number; clipEndSeconds: number }> = [];
  let missingWordTimingSegments = 0;
  for (const item of items.filter(item => item.end > start && item.start < end)) {
    if (!item.id.startsWith(`transcript-${job.id}-`)) throw new Error('다른 전사 작업의 발화가 포함돼 있어요.');
    if (!item.words) { missingWordTimingSegments++; continue; }
    if (!validTranscriptWords(item.words, item.start, item.end)) throw new Error('인식 어절의 시각을 확인하지 못했어요.');
    for (const word of item.words) {
      const left = Math.max(start, word.startSeconds), right = Math.min(end, word.endSeconds);
      if (left < right) words.push({ utteranceId: item.id, text: word.text,
        sourceStartSeconds: left, sourceEndSeconds: right, clipStartSeconds: left - start, clipEndSeconds: right - start });
    }
  }
  if (!words.length) throw new Error('선택 구간에 인식 어절 시간 자료가 없어요. 구형 전사는 발화 자막으로 사용할 수 있어요.');
  return { schemaVersion: 1, kind: 'clip-word-timing', timeBase: 'source_seconds', relativeTimeBase: 'clip_seconds',
    rendered: false, projectId: project.id, clipId: clip.id, clip: { startSeconds: start, endSeconds: end },
    source: { uploadId: source.uploadId, generation: source.generation, checksum: source.checksum },
    transcription: { jobId: job.id, sourceSha256: job.sourceSha256 }, missingWordTimingSegments, words };
}
