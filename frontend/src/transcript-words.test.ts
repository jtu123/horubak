import { describe, expect, it } from 'vitest';
import fixture from '../../contracts/transcript-words-v1.example.json';
import { parseTranscriptionWindow } from './services/full-transcription';
import { transcriptUtterances } from './services/useProjectTranscript';
import { buildClipWordTiming, subtitleWordParts, transcriptPreview } from './transcript-words';
import { addProjectClip, normalizeProject } from './workspace-model';

const data = parseTranscriptionWindow(fixture);
const utterances = () => transcriptUtterances(data.window!);
const project = addProjectClip(normalizeProject({ id: 'words-project', title: 'Words', source: 'file', sourceName: 'source.mp4', duration: 600, fileSize: 1000000 })!, 'clip');
const clip = { ...project.clips![0], edit: { ...project.clips![0].edit, start: 300, end: 330, subtitle: '수동 문구' } };

describe('recognized word clock and export', () => {
  it('preserves word metadata while copying full-window utterances', () => {
    const items = utterances();
    expect(items[0].words).toEqual(fixture.window.segments[0].words);
    items[0].words![0].text = 'Changed copy';
    expect(data.window!.segments[0].words![0].text).toBe('질문에');
  });

  it('uses all window utterances independently of the 100-row transcript list page', () => {
    const items = Array.from({ length: 100 }, (_, index) => ({ id: `earlier-${index}`, start: index, end: index + .5, text: '이전 발화', speaker: '' }));
    const preview = transcriptPreview(clip.edit, [...items, ...utterances()], 301.5, true);
    expect(preview.edit.subtitle).toBe('질문에 답합니다');
    expect(preview.words).toEqual(fixture.window.segments[0].words);
    expect(items.slice(0, 100).some(item => 301.5 >= item.start && 301.5 < item.end)).toBe(false);
  });

  it('keeps half-open utterance and word bounds, silent gaps, and manual fallback', () => {
    expect(transcriptPreview(clip.edit, utterances(), 302.5, true).edit.subtitle).toBe('');
    expect(transcriptPreview(clip.edit, [], 301.5, false)).toEqual({ edit: clip.edit, words: undefined });
    expect(subtitleWordParts('질문에 답합니다', utterances()[0].words, 301).some(part => part.active)).toBe(false);
    expect(subtitleWordParts('질문에 답합니다', utterances()[0].words, 301.25).filter(part => part.active).map(part => part.text)).toEqual(['답합니다']);
    expect(subtitleWordParts('수동 문구', utterances()[0].words, 301.5)).toEqual([{ text: '수동 문구', active: false }]);
  });

  it('does not invent timing for legacy utterances or partial text matches', () => {
    const legacy = utterances().map(({ words: _words, ...item }) => item);
    expect(transcriptPreview(clip.edit, legacy, 301.5, true).words).toBeUndefined();
    expect(subtitleWordParts('질문에 다른 문구', utterances()[0].words, 300.5)).toEqual([{ text: '질문에 다른 문구', active: false }]);
  });

  it('exports source and clip-relative word times without rewriting recognized data', () => {
    const items = utterances();
    const timing = buildClipWordTiming({ project, clip, items, source: data.job.source, job: data.job });
    expect(timing.words[0]).toMatchObject({ text: '질문에', sourceStartSeconds: 300.125, sourceEndSeconds: 301, clipStartSeconds: .125, clipEndSeconds: 1 });
    expect(timing.transcription).toEqual({ jobId: data.job.id, sourceSha256: data.job.sourceSha256 });
    expect(JSON.stringify(timing)).not.toContain('objectKey');
    const changed = { ...clip, edit: { ...clip.edit, start: 301.5, end: 331.5 } };
    const clipped = buildClipWordTiming({ project, clip: changed, items, source: data.job.source, job: data.job });
    expect(clipped.words).toHaveLength(1);
    expect(clipped.words[0]).toMatchObject({ sourceStartSeconds: 301.5, sourceEndSeconds: 302.5, clipStartSeconds: 0, clipEndSeconds: 1 });
    expect(items[0].words![1].startSeconds).toBe(301.25);
  });

  it('rejects missing, changed, or wordless source data instead of using another transcript', () => {
    const input = { project, clip, items: utterances(), source: data.job.source, job: data.job };
    expect(() => buildClipWordTiming({ ...input, source: null })).toThrow();
    expect(() => buildClipWordTiming({ ...input, source: { ...data.job.source, generation: 'changed' } })).toThrow();
    expect(() => buildClipWordTiming({ ...input, job: { ...data.job, state: 'running' } })).toThrow();
    expect(() => buildClipWordTiming({ ...input, items: utterances().map(({ words: _words, ...item }) => item) })).toThrow();
    expect(() => buildClipWordTiming({ ...input, clip: { ...clip, edit: { ...clip.edit, end: 601 } } })).toThrow();
    expect(() => buildClipWordTiming({ ...input, items: utterances().map(item => ({ ...item, id: 'another-job' })) })).toThrow();
  });
});
