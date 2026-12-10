import { describe, expect, it } from 'vitest';
import { buildAutoCropKeyframes } from './auto-crop';
import type { TrackingResult } from './tracking-model';

const result: TrackingResult = {
  schemaVersion: 1, analysisId: 'job-1', sourceRevision: 'rev-1', createdAt: '2026-12-10T00:00:00Z', sourceSha256: 'a'.repeat(64),
  source: { duration: 20, width: 1920, height: 1080 }, range: { start: 0, end: 20, sampleFps: 2 },
  model: { name: 'tracker', version: '1', sha256: 'b'.repeat(64) },
  scenes: [{ id: 's1', start: 0, end: 10 }, { id: 's2', start: 10, end: 20 }],
  tracks: [
    { id: 't1', sceneId: 's1', classId: 0, label: 'person', start: 0, end: 8, meanConfidence: .9,
      observations: [
        { time: 0, bbox: [.1, .2, .2, .2], confidence: .9 },
        { time: 1, bbox: [.2, .2, .2, .2], confidence: .9 },
        { time: 2, bbox: [.3, .2, .2, .2], confidence: .9 },
        { time: 7, bbox: [.4, .2, .2, .2], confidence: .9 },
      ], gaps: [{ start: 2.5, end: 6 }] },
    { id: 't2', sceneId: 's2', classId: 0, label: 'person', start: 10, end: 18, meanConfidence: .9,
      observations: [{ time: 10, bbox: [.6, .2, .2, .2], confidence: .9 }], gaps: [] },
  ], recommendations: [], warnings: [],
};

describe('automatic crop keyframes', () => {
  it('uses only explicitly selected tracks and returns normalized centers in source time', () => {
    expect(buildAutoCropKeyframes(result, [{ sceneId: 's1', trackId: 't1' }], 0, 3)).toEqual([
      { time: 0, x: .25, y: .3 }, { time: 1, x: .3, y: .3 }, { time: 2, x: .35, y: .3 },
    ]);
  });
  it('does not bridge tracker gaps or scene cuts', () => {
    const frames = buildAutoCropKeyframes(result, [
      { sceneId: 's1', trackId: 't1' }, { sceneId: 's2', trackId: 't2' },
    ], 0, 20);
    expect(frames.map(frame => frame.time)).toEqual([0, 1, 2, 7, 10]);
  });
  it('rejects a selection missing from the result and invalid clip ranges', () => {
    expect(() => buildAutoCropKeyframes(result, [{ sceneId: 's1', trackId: 'missing' }], 0, 5)).toThrow();
    expect(() => buildAutoCropKeyframes(result, [], -1, 5)).toThrow();
  });
});
