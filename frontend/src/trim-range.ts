export interface TrimRange { start: number; end: number }
export type TrimEdge = 'start' | 'end';

const MIN_CLIP_SECONDS = 30;
const MAX_CLIP_SECONDS = 60;

/** Feasible values for one edge while leaving the other edge unchanged. */
export function trimBounds(range: TrimRange, edge: TrimEdge, duration: number) {
  if (![range.start, range.end, duration].every(Number.isFinite) || duration < MIN_CLIP_SECONDS
    || range.start < 0 || range.end > duration || range.end <= range.start) return;
  const min = edge === 'start' ? Math.max(0, range.end - MAX_CLIP_SECONDS) : range.start + MIN_CLIP_SECONDS;
  const max = edge === 'start' ? range.end - MIN_CLIP_SECONDS : Math.min(duration, range.start + MAX_CLIP_SECONDS);
  return min <= max ? { min, max } : undefined;
}

/** Match the deployed 30–60 second highlight contract without moving the opposite edge. */
export function trimRange(range: TrimRange, edge: TrimEdge, value: number, duration: number): TrimRange | undefined {
  const bounds = trimBounds(range, edge, duration);
  if (!bounds || !Number.isFinite(value)) return;
  const rounded = Math.round(value * 10) / 10;
  return { ...range, [edge]: Math.max(bounds.min, Math.min(bounds.max, rounded)) };
}

export function keyboardTrim(range: TrimRange, edge: TrimEdge, key: string, duration: number, shift = false): TrimRange | undefined {
  const step = shift || key === 'PageUp' || key === 'PageDown' ? 10 : 1;
  const current = range[edge];
  const bounds = trimBounds(range, edge, duration);
  if (!bounds) return;
  const value = key === 'Home' ? bounds.min
    : key === 'End' ? bounds.max
    : key === 'ArrowRight' || key === 'ArrowUp' || key === 'PageUp' ? current + step
    : key === 'ArrowLeft' || key === 'ArrowDown' || key === 'PageDown' ? current - step : undefined;
  return value === undefined ? undefined : trimRange(range, edge, value, duration);
}
