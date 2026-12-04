import { describe, expect, it } from 'vitest';
import { keyboardTrim, trimBounds, trimRange } from './trim-range';

describe('source timeline trim bounds', () => {
  const range = { start: 20, end: 60 };
  it('clamps both edges to the source and the deployed 30–60 second length', () => {
    expect(trimRange(range, 'start', -30, 100)).toEqual({ start: 0, end: 60 });
    expect(trimRange(range, 'end', 400, 100)).toEqual({ start: 20, end: 80 });
    expect(trimRange(range, 'start', 70, 100)).toEqual({ start: 30, end: 60 });
    expect(trimRange(range, 'end', 1, 100)).toEqual({ start: 20, end: 50 });
    expect(trimRange({ start: 80, end: 120 }, 'start', 0, 150)).toEqual({ start: 60, end: 120 });
  });
  it('uses tenth-second pointer precision without mutating the original range', () => {
    expect(trimRange(range, 'start', 24.267, 100)).toEqual({ start: 24.3, end: 60 });
    expect(range).toEqual({ start: 20, end: 60 });
    expect(trimRange({ start: 100, end: 130 }, 'end', 1000, 140.25)).toEqual({ start: 100, end: 140.25 });
  });
  it('rejects corrupted ranges and nonfinite values rather than silently changing the other edge', () => {
    for (const invalid of [{ start: -1, end: 50 }, { start: 80, end: 50 }, { start: 0, end: 101 }]) {
      expect(trimRange(invalid, 'start', 10, 100)).toBeUndefined();
    }
    expect(trimRange(range, 'start', NaN, 100)).toBeUndefined();
    expect(trimRange(range, 'end', 50, Infinity)).toBeUndefined();
  });
  it('supports keyboard steps, source limits and neighboring handle limits', () => {
    expect(keyboardTrim(range, 'start', 'ArrowRight', 100)).toEqual({ start: 21, end: 60 });
    expect(keyboardTrim(range, 'end', 'ArrowLeft', 100, true)).toEqual({ start: 20, end: 50 });
    expect(keyboardTrim(range, 'start', 'Home', 100)).toEqual({ start: 0, end: 60 });
    expect(keyboardTrim(range, 'start', 'End', 100)).toEqual({ start: 30, end: 60 });
    expect(keyboardTrim(range, 'end', 'Home', 100)).toEqual({ start: 20, end: 50 });
    expect(keyboardTrim(range, 'end', 'End', 100)).toEqual({ start: 20, end: 80 });
    expect(keyboardTrim(range, 'start', 'Tab', 100)).toBeUndefined();
  });
  it('can recover a too-short or too-long numeric selection with a feasible edge', () => {
    expect(trimBounds({ start: 0, end: 20 }, 'start', 100)).toBeUndefined();
    expect(trimBounds({ start: 0, end: 20 }, 'end', 100)).toEqual({ min: 30, max: 60 });
    expect(trimRange({ start: 0, end: 20 }, 'end', 21, 100)).toEqual({ start: 0, end: 30 });
    expect(trimRange({ start: 0, end: 100 }, 'start', 0, 100)).toEqual({ start: 40, end: 100 });
    expect(trimRange({ start: 0, end: 20 }, 'end', 30, 20)).toBeUndefined();
  });
});
