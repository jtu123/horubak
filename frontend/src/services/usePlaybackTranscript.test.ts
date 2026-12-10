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
    useState<T>(initial: T) { const index = cursor++; if (!(index in slots)) slots[index] = initial; return [slots[index] as T, (next: T) => { slots[index] = next; }] as const; },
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
