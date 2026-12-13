import { describe, expect, it } from 'vitest';
import { elapsedLabel } from './ProjectProgress';

describe('elapsedLabel', () => {
  it('formats job processing time from its timestamps', () => {
    expect(elapsedLabel('2026-12-13T00:00:00Z', '2026-12-13T00:00:42Z')).toBe('42초');
    expect(elapsedLabel('2026-12-13T00:00:00Z', '2026-12-13T00:03:05Z')).toBe('3분 5초');
    expect(elapsedLabel('2026-12-13T00:00:00Z', '2026-12-13T01:10:00Z')).toBe('1시간 10분');
  });
  it('shows nothing for missing or reversed timestamps', () => {
    expect(elapsedLabel(undefined, undefined)).toBe('');
    expect(elapsedLabel('2026-12-13T00:01:00Z', '2026-12-13T00:00:00Z')).toBe('');
  });
});
