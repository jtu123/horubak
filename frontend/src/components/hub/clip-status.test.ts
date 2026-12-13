import { describe, expect, it } from 'vitest';
import { matchesClipStatus } from './ClipsTab';
import type { Clip } from '../../types';

const clip = (patch: Partial<Clip> = {}, edit: Partial<Clip['edit']> = {}) => ({ id: 'c', title: 't', createdAt: '2026-12-13T00:00:00Z', updatedAt: '2026-12-13T00:00:00Z',
  edit: { start: 0, end: 30, ...edit }, ...patch }) as Clip;

describe('matchesClipStatus', () => {
  it('separates recommended and manual clips', () => {
    const recommended = clip({ recommendationRef: { jobId: 'j' } as Clip['recommendationRef'] });
    expect(matchesClipStatus(recommended, 'recommended')).toBe(true);
    expect(matchesClipStatus(recommended, 'manual')).toBe(false);
    expect(matchesClipStatus(clip(), 'manual')).toBe(true);
  });
  it('finds edited and context-corrected clips', () => {
    expect(matchesClipStatus(clip({ updatedAt: '2026-12-13T00:05:00Z' }), 'edited')).toBe(true);
    expect(matchesClipStatus(clip(), 'edited')).toBe(false);
    expect(matchesClipStatus(clip({}, { contextApplied: true }), 'context')).toBe(true);
    expect(matchesClipStatus(clip(), 'all')).toBe(true);
  });
});
