import { describe, expect, it } from 'vitest';
import { purposeSuggestionsResult } from './analysis';

const ok = { suggestions: [1, 2, 3].map(i => ({ label: '제안 ' + i, purpose: '이 영상의 ' + i + '번째 핵심 장면을 담는 목적' })), reason: null, generatedAt: '2026-12-13T00:00:00Z', refreshesLeft: 2 };

describe('purposeSuggestionsResult', () => {
  it('accepts three suggestions or an empty low-speech answer', () => {
    expect(purposeSuggestionsResult(ok).suggestions).toHaveLength(3);
    expect(purposeSuggestionsResult({ suggestions: [], reason: 'LOW_SPEECH', generatedAt: 'x', refreshesLeft: 0 }).reason).toBe('LOW_SPEECH');
  });
  it('rejects malformed answers instead of showing them', () => {
    for (const bad of [null, [], { ...ok, suggestions: ok.suggestions.slice(0, 1) }, { ...ok, reason: 'OTHER' }, { ...ok, refreshesLeft: 9 },
      { ...ok, suggestions: [{ label: '', purpose: '충분히 긴 목적 문장입니다' }, ...ok.suggestions.slice(1)] }]) {
      expect(() => purposeSuggestionsResult(bad)).toThrow();
    }
  });
});
