import assert from 'node:assert/strict';
import { test } from 'node:test';
import { validateTrackingResult } from '../src/tracking-validation.js';

const source = { source: 'file', sourceName: 'source.mp4', duration: 60, fileSize: 10 };
const range = { start: 0, end: 10, sampleFps: 2 };
function result() {
  return { schemaVersion: 1, sourceSha256: 'a'.repeat(64), source: { duration: 60, width: 640, height: 360 }, range,
    model: { name: 'opencv-zoo-nanodet', version: '2022nov', sha256: 'b'.repeat(64) },
    scenes: [{ id: 's1', start: 0, end: 10 }],
    tracks: [{ id: 's1-t1', sceneId: 's1', classId: 0, label: 'person', start: 0, end: 1, meanConfidence: 0.9,
      observations: [0, 0.5, 1].map(time => ({ time, bbox: [0.1 + time / 10, 0.2, 0.2, 0.5], confidence: 0.9 })), gaps: [] }],
    recommendations: [{ sceneId: 's1', trackId: 's1-t1', reason: '가장 지속적으로 관측된 대상' }], warnings: [] };
}

test('추적 외부 응답의 크기·시간·좌표·ID 참조를 거부한다', () => {
  assert.equal(validateTrackingResult(result(), 60, range).tracks.length, 1);
  const invalid = (mutate: (value: any) => void) => {
    const payload = result(); mutate(payload);
    assert.throws(() => validateTrackingResult(payload, 60, range), { code: 'TRACKING_RESPONSE_INVALID' });
  };
  invalid(value => { value.tracks[0].observations[0].bbox = [0.9, 0.2, 0.2, 0.5]; });
  invalid(value => { value.tracks[0].observations[0].bbox[0] = NaN; });
  invalid(value => { value.tracks[0].observations.reverse(); });
  invalid(value => { value.tracks[0].sceneId = 'missing'; });
  invalid(value => { value.tracks[0].classId = 80; });
  invalid(value => { value.tracks.push(structuredClone(value.tracks[0])); });
  invalid(value => { value.tracks = Array.from({ length: 13 }, (_, index) => ({ ...value.tracks[0], id: 't' + index })); });
  invalid(value => { value.recommendations[0].trackId = 'missing'; });
  invalid(value => { value.tracks = Array.from({ length: 65 }, (_, index) => ({ ...value.tracks[0], id: 't' + index })); });
  invalid(value => { value.range = { ...range, end: 11 }; });
  invalid(value => { value.source.duration = 120; });
  invalid(value => { value.sourceSha256 = 'invalid'; });
  invalid(value => { value.warnings = [{ code: 'X', message: 'x'.repeat(1_600_000) }]; });
  const empty = result(); empty.tracks = []; empty.recommendations = [];
  assert.equal(validateTrackingResult(empty, 60, range).tracks.length, 0);
  const singleton = result(); singleton.tracks[0].end = 0; singleton.tracks[0].observations = [singleton.tracks[0].observations[0]!];
  assert.equal(validateTrackingResult(singleton, 60, range).tracks[0]!.end, 0);
});
