import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { transcriptionWindow } from '../src/full-transcription-contract.js';

const fixture = () => JSON.parse(readFileSync(new URL('../../contracts/transcript-words-v1.example.json', import.meta.url), 'utf8'));
const result = (words: unknown) => {
  const data = fixture();
  data.window.segments[0].words = words;
  return transcriptionWindow(data.window, data.job, 300);
};

test('public transcript serialization preserves recognized original word times', () => {
  const data = fixture();
  const window = transcriptionWindow(data.window, data.job, 300);
  assert.deepEqual(window.segments[0], data.window.segments[0]);
});

test('legacy transcript windows remain wordless without inferred timing', () => {
  const data = fixture();
  delete data.window.segments[0].words;
  assert.deepEqual(transcriptionWindow(data.window, data.job, 300).segments[0], data.window.segments[0]);
});

test('word times outside the parent are rejected without an epsilon allowance', () => {
  const words = fixture().window.segments[0].words;
  for (const update of [{ startSeconds: 300.124999999 }, { endSeconds: 302.500000001 },
    { startSeconds: NaN }, { endSeconds: Infinity }, { startSeconds: true }, { endSeconds: 300.125 },
    { text: '' }, { text: '   ' }, { text: '\u0000' }, { text: '가'.repeat(2001) }, { extra: 'not-a-word-field' }]) {
    assert.throws(() => result([{ ...words[0], ...update }]), JSON.stringify(update));
  }
});

test('empty, excessive, malformed and reversed word arrays are rejected', () => {
  const words = fixture().window.segments[0].words;
  for (const invalid of [null, {}, [], Array(257).fill(words[0]), [words[1], words[0]], ['word']]) {
    assert.throws(() => result(invalid));
  }
});
