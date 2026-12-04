import { describe, expect, it } from 'vitest';
import { getClipSubtitleExport, loadClipSubtitleUtterances } from './clip-subtitles';
import type { Project, Utterance } from './types';

const uploaded: Project = {
  id: 'uploaded-sports', title: '경기 원본', genre: 'general', status: 'ready', duration: 300,
  createdAt: '', updatedAt: '', favorite: false, source: 'file', sourceUploaded: true,
  sourceName: 'match.mp4', progress: 100,
};
const transcript: Utterance[] = [
  { id: 'transcript-0', start: 99, end: 103, text: '앞 경계 발화', speaker: '화자 1' },
  { id: 'transcript-1', start: 138, end: 144, text: '뒤 경계 발화', speaker: '화자 1' },
  { id: 'transcript-2', start: 145, end: 148, text: '선택 밖', speaker: '화자 2' },
];

describe('clip subtitle availability for the actual source transcript', () => {
  it('exports a general uploaded video rather than restricting SRT to speech samples', () => {
    const result = getClipSubtitleExport(uploaded, { start: 100, end: 140 }, transcript);
    expect(result.available).toBe(true);
    expect(result.sample).toBe(false);
    expect(result.suffix).toBe('.srt');
    expect(result.description).toContain('원본 전사');
    expect(result.content).toContain('00:00:00,000 --> 00:00:03,000');
    expect(result.content).toContain('00:00:38,000 --> 00:00:40,000');
    expect(result.content).not.toContain('선택 밖');
  });
  it('never substitutes sample captions for a missing uploaded transcript', () => {
    const result = getClipSubtitleExport(uploaded, { start: 100, end: 140 }, []);
    expect(result.available).toBe(false);
    expect(result.content).toBe('');
    expect(result.description).toBe('저장된 전사 없음');
  });
  it('disables export while fetching, outside the source, or during project processing', () => {
    expect(getClipSubtitleExport(uploaded, { start: 100, end: 140 }, transcript, true).available).toBe(false);
    expect(getClipSubtitleExport(uploaded, { start: 290, end: 330 }, transcript).available).toBe(false);
    expect(getClipSubtitleExport({ ...uploaded, status: 'processing' }, { start: 100, end: 140 }, transcript).available).toBe(false);
  });
  it('keeps sample labeling and only offers captions overlapping the selected clip', () => {
    const sample = { ...uploaded, source: 'sample' as const };
    expect(getClipSubtitleExport(sample, { start: 100, end: 140 }, transcript).suffix).toBe('_sample.srt');
    expect(getClipSubtitleExport(uploaded, { start: 10, end: 50 }, transcript).description).toBe('선택 구간 내 발화 없음');
  });
});

describe('complete clip transcript reads', () => {
  it('exports all rows in a later clip window instead of the visible first page', async () => {
    const rows: Utterance[] = Array.from({ length: 150 }, (_, index) => ({
      id: `transcript-job-${index}`, start: 701 + index * .2, end: 701.1 + index * .2,
      text: `클립 발화 ${index + 1}`, speaker: '발화',
    }));
    let requested: number[] = [];
    const items = await loadClipSubtitleUtterances({ start: 700, end: 740 }, async (start, end) => {
      requested = [start, end]; return rows;
    }, new AbortController().signal, () => true);
    const output = getClipSubtitleExport({ ...uploaded, duration: 1000 }, { start: 700, end: 740 }, items);
    expect(requested).toEqual([700, 740]);
    expect(output.available).toBe(true);
    expect(output.content).toContain('클립 발화 150');
    expect(output.content.split('-->')).toHaveLength(151);
  });

  it('does not publish rows returned after the owner, original, job or clip range changes', async () => {
    let identity = 'owner-a:source-1:job-1:700-740';
    const expected = identity;
    let resolve!: (items: Utterance[]) => void;
    const pending = loadClipSubtitleUtterances({ start: 700, end: 740 }, () => new Promise(done => { resolve = done; }),
      new AbortController().signal, () => identity === expected);
    identity = 'owner-b:source-2:job-2:0-40';
    resolve(transcript);
    await expect(pending).rejects.toMatchObject({ name: 'AbortError' });
  });

  it('discards a late response after cancellation even if the reader ignores abort', async () => {
    const abort = new AbortController();
    let resolve!: (items: Utterance[]) => void;
    const pending = loadClipSubtitleUtterances({ start: 100, end: 140 }, () => new Promise(done => { resolve = done; }), abort.signal, () => true);
    abort.abort(); resolve(transcript);
    await expect(pending).rejects.toMatchObject({ name: 'AbortError' });
  });
});
