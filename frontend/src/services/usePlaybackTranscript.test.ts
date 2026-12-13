import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Utterance } from '../types';
import fixture from '../../../contracts/transcript-words-v1.example.json';
import type { FullTranscriptionJob } from '../full-transcription-model';

// Drive effects and state transitions without an installed browser DOM adapter.
const hooks = vi.hoisted(() => {
  let cursor = 0;
  const slots: unknown[] = [];
  const cleanups: Array<(() => void) | void> = [];
  const pending: Array<() => void> = [];
  return {
    render<T>(callback: () => T) { cursor = 0; const result = callback(); pending.splice(0).forEach(run => run()); return result; },
    useRef<T>(value: T) { const index = cursor++; if (!(index in slots)) slots[index] = { current: value }; return slots[index] as { current: T }; },
    useState<T>(initial: T) {
      const index = cursor++;
      if (!(index in slots)) slots[index] = initial;
      return [slots[index] as T, (next: T | ((prev: T) => T)) => {
        slots[index] = typeof next === 'function' ? (next as (prev: T) => T)(slots[index] as T) : next;
      }] as const;
    },
    useEffect(callback: () => (() => void) | void, deps: unknown[]) {
      const index = cursor++; const previous = slots[index] as unknown[] | undefined;
      if (!previous || deps.some((value, offset) => !Object.is(value, previous[offset]))) {
        slots[index] = deps;
        pending.push(() => { cleanups[index]?.(); cleanups[index] = callback(); });
      }
    },
    reset() { cleanups.splice(0).forEach(cleanup => cleanup?.()); slots.length = 0; pending.length = 0; cursor = 0; },
  };
});
vi.mock('react', () => ({ useEffect: hooks.useEffect, useRef: hooks.useRef, useState: hooks.useState }));
import { usePlaybackTranscript } from './usePlaybackTranscript';
import { ApiError } from './api';
import { transcriptPreview } from '../transcript-words';
import { addProjectClip, normalizeProject } from '../workspace-model';

const range = { start: 290, end: 330 };
const project = addProjectClip(normalizeProject({ id: 'playback-project', title: 'Words', source: 'file', sourceName: 'source.mp4', duration: 600 })!, 'clip');
const edit = { ...project.clips![0].edit, ...range };
const first: Utterance = { id: 'before', start: 299, end: 300, text: '경계 전', speaker: '발화', words: [{ startSeconds: 299, endSeconds: 300, text: '경계 전' }] };
const second: Utterance = { id: 'after', start: 300, end: 302, text: '경계 후', speaker: '발화', words: [{ startSeconds: 300, endSeconds: 302, text: '경계 후' }] };
const job = fixture.job as FullTranscriptionJob;
type Reader = (start: number, end: number, signal: AbortSignal) => Promise<Utterance[]>;
const state = (read: Reader = vi.fn(async (_start: number, _end: number, _signal: AbortSignal) => [first, second])) => ({ identity: 'owner:source:job:sha', job, loading: false, error: '', windowItems: [first], contextItems: read });
const settle = async () => { for (let index = 0; index < 5; index++) await Promise.resolve(); };
afterEach(() => hooks.reset());

describe('sequence transcript recovery', () => {
  const a = { start: 160, end: 200 }, b = { start: 40, end: 70 }, far = { start: 350, end: 390 };
  const recovered = { ...first, start: 40, end: 41, words: undefined };

  it('recovers a failed shared window on scene change and shares the successful result', async () => {
    const read = vi.fn<Reader>().mockRejectedValueOnce(new Error('일시적 실패')).mockResolvedValue([recovered]);
    const transcript = state(read);
    const render = (clipId: string) => hooks.render(() => usePlaybackTranscript(clipId === 'A' ? a : b, transcript, { clipId }));
    render('A'); await settle();
    expect(render('A')).toMatchObject({ pending: false, error: '일시적 실패' });
    expect(read).toHaveBeenCalledTimes(1);
    expect(render('B')).toMatchObject({ pending: true, error: '', retry: undefined });
    await settle();
    expect(render('B')).toMatchObject({ pending: false, error: '', items: [recovered] });
    expect(render('A').items).toEqual([recovered]);
    expect(read).toHaveBeenCalledTimes(2);
  });

  it('only retries a failed lookahead when promoted to the current scene', async () => {
    const read = vi.fn<Reader>().mockResolvedValueOnce([]).mockRejectedValueOnce(new Error('선조회 실패')).mockResolvedValue([recovered]);
    const transcript = state(read);
    const render = (isFirst: boolean) => hooks.render(() => usePlaybackTranscript(isFirst ? far : b, transcript,
      isFirst ? { clipId: 'far', next: b } : { clipId: 'B' }));
    render(true); await settle();
    expect(render(true)).toMatchObject({ pending: false, error: '', retry: undefined });
    expect(read).toHaveBeenCalledTimes(2);
    expect(render(false).pending).toBe(true);
    await settle();
    expect(render(false).items).toEqual([recovered]);
    expect(read).toHaveBeenCalledTimes(3);
  });

  it('caps automatic retries per retained key and accepts one explicit retry even on repeated clicks', async () => {
    const read = vi.fn<Reader>().mockRejectedValueOnce(new Error('첫 실패')).mockRejectedValueOnce(new Error('계속 실패'))
      .mockResolvedValue([recovered]);
    const transcript = state(read);
    const render = (clipId: string) => hooks.render(() => usePlaybackTranscript(b, transcript, { clipId }));
    render('B'); await settle(); render('other'); await settle();
    for (const clipId of ['other', 'B', 'other', 'B']) {
      expect(render(clipId)).toMatchObject({ error: '계속 실패', pending: false });
      await settle();
    }
    expect(read).toHaveBeenCalledTimes(2);
    const retry = render('B').retry!;
    retry(); retry();
    expect(render('B')).toMatchObject({ pending: true, error: '', retry: undefined });
    await settle();
    expect(render('B')).toMatchObject({ items: [recovered], pending: false, retry: undefined });
    expect(read).toHaveBeenCalledTimes(3);
  });

  it.each([401, 403])('does not retry permission status %i automatically', async status => {
    const read = vi.fn<Reader>().mockRejectedValue(new ApiError(status, 'DENIED', '권한 오류'));
    const transcript = state(read);
    const render = (clipId: string) => hooks.render(() => usePlaybackTranscript(a, transcript, { clipId }));
    render('A'); await settle();
    expect(render('other')).toMatchObject({ pending: false, error: '권한 오류' });
    await settle();
    expect(read).toHaveBeenCalledTimes(1);
  });

  it('aborts a manual retry and discards stale callbacks on transcript replacement', async () => {
    let resolve!: (items: Utterance[]) => void;
    const read = vi.fn<Reader>().mockRejectedValueOnce(new Error('실패'))
      .mockImplementationOnce(() => new Promise(done => { resolve = done; })).mockResolvedValue([]);
    let transcript = state(read);
    const render = () => hooks.render(() => usePlaybackTranscript(b, transcript, { clipId: 'B' }));
    render(); await settle();
    const retry = render().retry!;
    retry(); render();
    transcript = { ...transcript, identity: 'replacement' };
    render();
    expect(read.mock.calls[1][2].aborted).toBe(true);
    retry(); resolve([recovered]); await settle();
    expect(render()).toMatchObject({ items: [], pending: false, retry: undefined });
    expect(read).toHaveBeenCalledTimes(3);
  });
});

describe('independent playback transcript', () => {
  it('keeps both sides of a 290–330 clip when playback crosses 300 seconds or seeks back', async () => {
    const transcript = state();
    const render = () => hooks.render(() => usePlaybackTranscript(range, transcript));
    expect(render().items).toEqual([]); await settle();
    const result = render();
    expect(transcript.contextItems).toHaveBeenCalledWith(290, 330, expect.any(AbortSignal));
    for (const [time, text] of [[299.9, '경계 전'], [300.2, '경계 후'], [299.1, '경계 전']] as const) {
      expect(transcriptPreview(edit, result.items, time, true).edit.subtitle).toBe(text);
      expect(transcriptPreview(edit, result.items, time, true).words).toHaveLength(1);
    }
  });

  it('does not let another browsed window, list page or reader identity replace playback items or start a loop', async () => {
    let transcript = state();
    const render = () => hooks.render(() => usePlaybackTranscript(range, transcript));
    render(); await settle(); const items = render().items;
    const nextReader = vi.fn(async () => [second]);
    transcript = { ...transcript, windowItems: [second], contextItems: nextReader };
    expect(render().items).toBe(items); await settle(); render();
    expect(nextReader).not.toHaveBeenCalled();
    expect(transcriptPreview(edit, items, 299.5, true).edit.subtitle).toBe('경계 전');
  });

  it('keeps valid playback captions when an unrelated transcript list window fails', async () => {
    let transcript = state();
    const render = () => hooks.render(() => usePlaybackTranscript(range, transcript));
    render(); await settle(); const loaded = render().items;
    const reader = vi.fn(async () => { throw new Error('탐색 창 조회 실패'); });
    transcript = { ...transcript, windowItems: [], error: '다른 300초 전사 창 조회 실패', contextItems: reader };
    const result = render();
    expect(result.items).toBe(loaded);
    expect(result.error).toBe('');
    expect(transcriptPreview(edit, result.items, 300.2, true).edit.subtitle).toBe('경계 후');
    await settle(); render(); expect(reader).not.toHaveBeenCalled();
  });

  it('shows a replacement source or job read error without restoring the previous captions', async () => {
    let transcript = state();
    const render = () => hooks.render(() => usePlaybackTranscript(range, transcript));
    render(); await settle(); expect(render().items).toHaveLength(2);
    transcript = { ...transcript, identity: 'owner:replacement-source:replacement-job:sha',
      contextItems: vi.fn(async () => { throw new Error('재생 원본이 바뀌었어요.'); }) };
    expect(render().items).toEqual([]); await settle();
    expect(render()).toMatchObject({ items: [], error: '재생 원본이 바뀌었어요.' });
  });

  it.each(['owner/source replacement', 'job replacement', 'clip range change'])('aborts and rejects late data after %s', async change => {
    let resolve!: (items: Utterance[]) => void;
    const read = vi.fn((_start: number, _end: number, _signal: AbortSignal) => new Promise<Utterance[]>(done => { resolve = done; }));
    let transcript = state(read); let currentRange = range;
    const render = () => hooks.render(() => usePlaybackTranscript(currentRange, transcript));
    render(); const signal = read.mock.calls[0][2] as AbortSignal;
    if (change === 'clip range change') currentRange = { start: 310, end: 350 };
    else transcript = { ...transcript, identity: change, job: { ...job, id: change } };
    // A new reader returns the current transcript while the old one ignores abort.
    transcript = { ...transcript, contextItems: vi.fn(async () => [second]) };
    expect(render().items).toEqual([]); expect(signal.aborted).toBe(true);
    resolve([first]); await settle();
    expect(render().items).toEqual([second]);
  });

  it('aborts on unmount and keeps legacy/sample captions wordless without server reads', async () => {
    let signal!: AbortSignal;
    const read = vi.fn((_start: number, _end: number, value: AbortSignal) => { signal = value; return new Promise<Utterance[]>(() => {}); });
    const transcript = state(read); hooks.render(() => usePlaybackTranscript(range, transcript)); hooks.reset();
    expect(signal.aborted).toBe(true);
    const legacy = { ...transcript, job: null, windowItems: [{ ...first, words: undefined }] };
    expect(hooks.render(() => usePlaybackTranscript(range, legacy)).items).toEqual(legacy.windowItems);
    expect(read).toHaveBeenCalledTimes(1); await settle();
  });
});
