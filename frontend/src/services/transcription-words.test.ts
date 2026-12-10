import { describe, expect, it } from 'vitest';
import fixture from '../../../contracts/transcript-words-v1.example.json';
import { parseTranscriptionWindow } from './full-transcription';

const withWords = (words: unknown) => ({ ...fixture, window: { ...fixture.window,
  segments: [{ ...fixture.window.segments[0], words }] } });

describe('word-aware transcript window contract', () => {
  it('keeps recognized source word times through the frontend parser', () => {
    expect(parseTranscriptionWindow(fixture).window?.segments[0]).toEqual(fixture.window.segments[0]);
  });
  it('keeps legacy windows wordless', () => {
    const { words: _words, ...segment } = fixture.window.segments[0];
    const value = { ...fixture, window: { ...fixture.window, segments: [segment] } };
    expect(parseTranscriptionWindow(value).window?.segments[0]).toEqual(segment);
  });
  it.each([
    { startSeconds: 300.124999999 }, { endSeconds: 302.500000001 }, { startSeconds: NaN },
    { endSeconds: Infinity }, { startSeconds: true }, { endSeconds: 300.125 },
    { text: '' }, { text: '   ' }, { text: '\u0000' }, { text: '가'.repeat(2001) },
    { text: '😀'.repeat(1001) }, { unexpected: 'word-field' },
  ].map((patch, index) => ({ patch, index })))('rejects invalid recognized word case $index', ({ patch }) => {
    expect(() => parseTranscriptionWindow(withWords([{ ...fixture.window.segments[0].words[0], ...patch }]))).toThrow();
  });
  it.each([null, {}, [], ['word'], Array(257).fill(fixture.window.segments[0].words[0]),
    [...fixture.window.segments[0].words].reverse()].map((words, index) => ({ words, index })))('rejects invalid word list case $index', ({ words }) => {
    expect(() => parseTranscriptionWindow(withWords(words))).toThrow();
  });
});
