import { service, type AnalysisOptions } from './analysis.js';
import { MAX_TRANSCRIPT_WINDOW_BYTES, transcriptionWindow, type TranscriptWindow } from './full-transcription-contract.js';
import { record } from './media-render-contract.js';
import { renderChanged, semanticHash, type RenderSnapshot } from './render-snapshot.js';
import { HttpError } from './security.js';

export const MAX_INTERNAL_RENDER_BYTES = 3 * 1024 * 1024;
export interface RenderCaption { startSeconds: number; endSeconds: number; text: string; words?: { startSeconds: number; endSeconds: number; text: string }[] }
const limit = () => new HttpError(413, 'MEDIA_RENDER_INPUT_LIMIT', '출력할 자막이 처리 한도를 초과했습니다. 장면 수를 줄여 주세요.');

/** JSON endpoint reads are bounded and share the render session's cancellation. */
export async function renderProviderJson(analysis: AnalysisOptions | undefined, path: string, input: unknown, signal: AbortSignal, recheck: () => void, maximum: number) {
  const target = service(analysis);
  const upstream = await fetch(new URL(path, target.url), { method: input === undefined ? 'GET' : 'POST', redirect: 'manual',
    signal: AbortSignal.any([signal, AbortSignal.timeout(60_000)]), headers: { Authorization: `Bearer ${target.token}`, 'Content-Type': 'application/json' },
    ...(input !== undefined ? { body: JSON.stringify(input) } : {}) });
  let reader: ReadableStreamDefaultReader<Uint8Array> | undefined;
  try {
    reader = upstream.body?.getReader(); recheck(); signal.throwIfAborted();
    if (!upstream.ok) throw new HttpError([409, 413, 422, 429, 503, 504].includes(upstream.status) ? upstream.status : 502,
      'MEDIA_RENDER_DEPENDENCY_FAILED', '출력 서버의 자막 또는 연결 설정을 확인하지 못했습니다.');
    if (!reader) throw new HttpError(502, 'INVALID_RENDER_RESPONSE', '출력 서버의 응답이 비어 있습니다.');
    let bytes = 0; const chunks: Uint8Array[] = [];
    while (true) {
      const item = await reader.read(); recheck(); signal.throwIfAborted(); if (item.done) break;
      bytes += item.value.byteLength; if (bytes > maximum) throw limit(); chunks.push(item.value);
    }
    try { return record(JSON.parse(Buffer.concat(chunks).toString('utf8'))); }
    catch (error) { if (error instanceof HttpError) throw error; throw new HttpError(502, 'INVALID_RENDER_RESPONSE', '출력 서버의 JSON 응답을 확인하지 못했습니다.'); }
  } finally { await reader?.cancel().catch(() => undefined); }
}

// Subtract the decimal endpoints as received, rather than expanding a boundary
// through IEEE subtraction (for example 49.001000000000005).
export function decimalDifference(end: number, start: number): number {
  const decimal = (value: number) => {
    const [coefficient, e = '0'] = String(value).split(/e/i), [whole, fraction = ''] = coefficient!.split('.');
    return { units: BigInt(whole! + fraction), exponent: Number(e) - fraction.length };
  };
  const a = decimal(end), b = decimal(start), exponent = Math.min(a.exponent, b.exponent);
  return Number(`${a.units * 10n ** BigInt(a.exponent - exponent) - b.units * 10n ** BigInt(b.exponent - exponent)}e${exponent}`);
}

export function captionsForClip(windows: TranscriptWindow[], start: number, end: number): RenderCaption[] {
  const captions: RenderCaption[] = [];
  for (const window of windows) for (const segment of window.segments) {
    const from = Math.max(start, segment.startSeconds), to = Math.min(end, segment.endSeconds);
    if (to <= from) continue;
    const words = segment.words?.flatMap(word => {
      const a = Math.max(from, word.startSeconds), b = Math.min(to, word.endSeconds);
      return b > a ? [{ startSeconds: decimalDifference(a, start), endSeconds: decimalDifference(b, start), text: word.text }] : [];
    });
    captions.push({ startSeconds: decimalDifference(from, start), endSeconds: decimalDifference(to, start), text: segment.text,
      ...(words?.length ? { words } : {}) });
    if (captions.length > 1000) throw limit();
  }
  return captions;
}

export async function prepareRenderCaptions(snapshot: RenderSnapshot, analysis: AnalysisOptions | undefined, signal: AbortSignal, recheck: () => void) {
  const starts = new Set<number>();
  if (snapshot.transcript) for (const clip of snapshot.clips) if (clip.edit.subtitleVisible) {
    for (let start = Math.floor(clip.edit.startSeconds / 300) * 300; start < clip.edit.endSeconds; start += 300) starts.add(start);
  }
  const windows = new Map<number, TranscriptWindow>();
  const load = async (start: number) => {
    const value = await renderProviderJson(analysis, '/api/transcripts/full/jobs/window', { jobId: snapshot.transcript!.id, start }, signal, recheck, MAX_TRANSCRIPT_WINDOW_BYTES + 16 * 1024);
    recheck();
    if (value.state !== 'ready') throw new HttpError(409, 'TRANSCRIPT_NOT_READY', '완료된 전사 구간을 다시 불러온 뒤 출력해 주세요.');
    return transcriptionWindow(value.window, snapshot.transcript!, start);
  };
  for (const start of [...starts].sort((a, b) => a - b)) { windows.set(start, await load(start)); recheck(); }
  let captionCount = 0, wordCount = 0;
  const clips = snapshot.clips.map(clip => {
    // The analysis ID belongs to the saved project. The renderer only accepts resolved layout data.
    const { subtitle, informationAnalysisId: _analysisId, ...edit } = clip.edit;
    // OFF keeps the receiver's legacy empty-caption shape, even if a previous
    // saved ON setting left the word flag enabled. No hidden caption is sent.
    if (!edit.subtitleVisible) return { clipId: clip.clipId, edit: { ...edit, subtitleWordHighlight: false } };
    const captionSegments: RenderCaption[] = snapshot.transcript
      ? captionsForClip([...windows.values()], edit.startSeconds, edit.endSeconds)
      : subtitle.trim() ? [{ startSeconds: 0, endSeconds: decimalDifference(edit.endSeconds, edit.startSeconds), text: subtitle }] : [];
    const words = captionSegments.reduce((sum, caption) => sum + (caption.words?.length ?? 0), 0);
    if (captionSegments.some(caption => caption.text.length > 2000 || /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/u.test(caption.text))) throw limit();
    if (edit.subtitleWordHighlight && !words) throw new HttpError(422, 'TRANSCRIPT_WORDS_REQUIRED', '이 클립에는 실제 어절 시각이 없어 어절 강조를 출력할 수 없습니다.');
    captionCount += captionSegments.length; wordCount += words;
    if (captionCount > 4000 || wordCount > 20000) throw limit();
    return { clipId: clip.clipId, edit: { ...edit, captionVersion: 1, captionSegments } };
  });
  if (Buffer.byteLength(JSON.stringify(clips), 'utf8') > MAX_INTERNAL_RENDER_BYTES) throw limit();
  return { clips, async reverify() {
    for (const [start, window] of windows) {
      const current = await load(start); recheck();
      if (semanticHash(current) !== semanticHash(window)) throw renderChanged();
    }
  } };
}
