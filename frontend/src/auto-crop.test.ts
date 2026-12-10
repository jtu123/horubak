import { describe, expect, it } from 'vitest';
import { cropFrameAt, cropFrameCount, cropFrameIndex, cropVideoStyle, parseCropPlan } from './auto-crop';
import type { CropPlan } from './auto-crop';
const plan: CropPlan = { version: 1, sourceWidth: 1920, sourceHeight: 1080, startSeconds: 29.9, endSeconds: 60.1, fps: 30,
  frames: Array.from({ length: 906 }, (_, n) => n < 903 ? { x: .1, y: 0, width: .3, height: 1, mode: 'crop' } : { x: 0, y: 0, width: 1, height: 1, mode: 'full', reason: 'gap' }) };
describe('server crop frame geometry', () => {
  it('samples fractional clip time once and switches at an output frame boundary', () => {
    expect(cropFrameIndex(plan, 29.9)).toBe(0);
    expect(cropFrameIndex(plan, 59.9)).toBe(900);
    expect(cropFrameIndex(plan, 60)).toBe(903);
    expect(cropFrameAt(plan, plan.startSeconds + 902 / 30).mode).toBe('crop');
    expect(cropFrameAt(plan, 60).mode).toBe('full');
    expect(cropFrameIndex(plan, 100)).toBe(905);
  });
  it('maps displayed-source normalized rectangles to the output viewport', () => {
    expect(cropVideoStyle({ x: .25, y: .1, width: .5, height: .8, mode: 'crop' })).toMatchObject({ left: '-50%', top: '-12.5%', width: '200%', height: '125%', objectFit: 'fill' });
    expect(cropVideoStyle(plan.frames[905])).toMatchObject({ width: '100%', height: '100%', objectFit: 'contain' });
  });
  it('rejects stale range, missing frames and invalid full-source fallbacks', () => {
    const result = { plan, fingerprint: 'a'.repeat(64) };
    expect(parseCropPlan(result, { start: 29.9, end: 60.1 }).fingerprint).toBe(result.fingerprint);
    expect(() => parseCropPlan(result, { start: 30, end: 60.1 })).toThrow();
    expect(() => parseCropPlan({ ...result, plan: { ...plan, frames: plan.frames.slice(1) } }, { start: 29.9, end: 60.1 })).toThrow();
    expect(() => parseCropPlan({ ...result, plan: { ...plan, frames: plan.frames.map((f, i) => i === 0 ? { ...f, x: .9 } : f) } }, { start: 29.9, end: 60.1 })).toThrow();
  });
  it('uses the next plan sample at an off-grid native frame without delaying a low-fps scene cut', () => {
    const cutPlan: CropPlan = { ...plan, startSeconds: .25, endSeconds: 30.25, frames: plan.frames.slice(0, 900) };
    expect(cropFrameIndex(cutPlan, 14.9666667)).toBe(442);
    expect(cropFrameIndex(cutPlan, 15)).toBe(443);
    expect(cropFrameIndex(cutPlan, 15.5)).toBe(458);
    expect(cropFrameIndex(cutPlan, .25)).toBe(0);
    expect(cropFrameIndex(cutPlan, .25 + 1 / 30)).toBe(1);
    expect(cropFrameIndex(cutPlan, .25 + 1 / 120)).toBe(1);
  });

  it.each([[0, 32.2, 966], [0, 32.7, 981], [0, 32.20000000000001, 967], [14.001, 46.201, 966]])('keeps exact decimal frame totals for %s..%s', (start, end, count) => {
    expect(cropFrameCount(start, end)).toBe(count);
    const decimalPlan = { ...plan, startSeconds: start, endSeconds: end, frames: Array.from({ length: count }, () => ({ x: 0, y: 0, width: 1, height: 1, mode: 'full' })) };
    expect(parseCropPlan({ plan: decimalPlan, fingerprint: 'a'.repeat(64) }, { start, end }).plan.frames).toHaveLength(count);
    expect(() => parseCropPlan({ plan: { ...decimalPlan, frames: decimalPlan.frames.slice(1) }, fingerprint: 'a'.repeat(64) }, { start, end })).toThrow();
  });
  it('preserves nominal 30fps grid indices when native timestamps are rounded to microseconds', () => {
    const zero = { ...plan, startSeconds: 0, endSeconds: 30 };
    expect(cropFrameIndex(zero, .033333)).toBe(1);
    expect(cropFrameIndex(zero, .066667)).toBe(2);
    expect(cropFrameIndex(zero, .1)).toBe(3);
    expect(cropFrameIndex(zero, .0668)).toBe(3);
  });

});
