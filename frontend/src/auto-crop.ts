import type { TrackingResult, TrackingSelection } from './tracking-model';

export interface AutoCropKeyframe {
  /** Absolute time in the original source timeline, in seconds. */
  time: number;
  /** Normalized subject center (0..1) in the original source frame. */
  x: number;
  y: number;
}

/**
 * Build crop targets only from explicitly selected tracks. Observations are
 * kept inside the requested clip and their scene; tracker gaps are never
 * interpolated across. A short moving average damps detector jitter.
 */
export function buildAutoCropKeyframes(
  result: TrackingResult,
  selections: TrackingSelection[],
  clipStart: number,
  clipEnd: number,
): AutoCropKeyframe[] {
  if (!Number.isFinite(clipStart) || !Number.isFinite(clipEnd) || clipStart < 0 || clipEnd <= clipStart || clipEnd > result.source.duration + 0.001) {
    throw new Error('자동 크롭 구간이 원본 영상 범위를 벗어났어요.');
  }
  const selected = new Map(selections.map(item => [item.sceneId, item.trackId]));
  const points: AutoCropKeyframe[] = [];
  for (const scene of result.scenes) {
    const trackId = selected.get(scene.id);
    if (!trackId) continue;
    const track = result.tracks.find(item => item.sceneId === scene.id && item.id === trackId);
    if (!track) throw new Error('선택한 피사체가 현재 추적 결과에 없어요. 다시 불러와 주세요.');
    for (const observation of track.observations) {
      if (observation.time < clipStart || observation.time > clipEnd || observation.time < scene.start || observation.time >= scene.end) continue;
      if (track.gaps.some(gap => observation.time > gap.start && observation.time < gap.end)) continue;
      const [left, top, width, height] = observation.bbox;
      points.push({ time: observation.time, x: Math.min(1, Math.max(0, left + width / 2)), y: Math.min(1, Math.max(0, top + height / 2)) });
    }
  }
  points.sort((a, b) => a.time - b.time);
  // Remove duplicate timestamps deterministically; prefer the later observation.
  const unique = points.filter((point, index) => index === points.length - 1 || point.time !== points[index + 1]!.time);
  // Three-point smoothing reduces detector jitter without inventing timestamps.
  return unique.map((point, index) => {
    const maxNeighborGap = 1.5 / result.range.sampleFps;
    const window = [point];
    const previous = unique[index - 1]; const next = unique[index + 1];
    if (previous && point.time - previous.time <= maxNeighborGap) window.unshift(previous);
    if (next && next.time - point.time <= maxNeighborGap) window.push(next);
    return { time: point.time, x: window.reduce((sum, item) => sum + item.x, 0) / window.length,
      y: window.reduce((sum, item) => sum + item.y, 0) / window.length };
  });
}
