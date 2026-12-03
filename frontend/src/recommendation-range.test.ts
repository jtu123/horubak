import { describe, expect, it } from 'vitest';
import { analysisRangeError, formatAnalysisTimecode, parseAnalysisTimecode, readAnalysisRange } from './recommendation-range';

describe('source-time analysis range', () => {
  it('parses original timecodes through ten hours, including fractional source endpoints', () => {
    expect(parseAnalysisTimecode('02:30')).toBe(150);
    expect(parseAnalysisTimecode('03:20')).toBe(200);
    expect(parseAnalysisTimecode('10:00:00')).toBe(36000);
    expect(parseAnalysisTimecode('04:22.757')).toBe(262.757);
    expect(formatAnalysisTimecode(36000)).toBe('10:00:00');
    expect(formatAnalysisTimecode(262.757007)).toBe('04:22.757');
    expect(readAnalysisRange({ mode: 'custom', start: '02:30', end: '03:20' }, 262.757007)).toEqual({ range: { startSeconds: 150, endSeconds: 200 } });
  });
  it.each(['', '150', '2:60', '-1:00', '00:30.1234', 'NaN', '01:60:00'])('does not reinterpret invalid text %j', value => {
    expect(parseAnalysisTimecode(value)).toBeNull();
  });
  it('omits the range for a whole-source intent and rejects invalid custom boundaries', () => {
    expect(readAnalysisRange({ mode: 'all', start: '', end: '' }, 36000)).toEqual({});
    for (const range of [{ startSeconds: 200, endSeconds: 150 }, { startSeconds: 150, endSeconds: 179.999 },
      { startSeconds: 150, endSeconds: 263 }, { startSeconds: NaN, endSeconds: 200 }, { startSeconds: 0, endSeconds: Infinity }])
      expect(analysisRangeError(range, 262.757007)).toBeTruthy();
    expect(analysisRangeError({ startSeconds: 150, endSeconds: 180 }, 262.757007)).toBeUndefined();
    expect(readAnalysisRange({ mode: 'custom', start: 'bad', end: '03:20' }, 262.757007).error).toContain('MM:SS');
  });
  it('accepts an exact thirty-second millisecond range despite binary subtraction noise', () => {
    const range = { startSeconds: 2.001, endSeconds: 32.001 };
    expect(analysisRangeError(range, 262.757007)).toBeUndefined();
    expect(readAnalysisRange({ mode: 'custom', start: '00:02.001', end: '00:32.001' }, 262.757007)).toEqual({ range });
    expect(analysisRangeError({ startSeconds: 2.001, endSeconds: 32 }, 262.757007)).toBeTruthy();
    expect(analysisRangeError({ startSeconds: 200, endSeconds: 150 }, 262.757007)).toBeTruthy();
    expect(analysisRangeError({ startSeconds: 0, endSeconds: 262.757007 + 1e-12 }, 262.757007)).toBeTruthy();
  });
  it('roundtrips exact millisecond inputs and never formats beyond the source endpoint', () => {
    expect(formatAnalysisTimecode(1.001)).toBe('00:01.001');
    expect(formatAnalysisTimecode(1.003)).toBe('00:01.003');
    for (const seconds of [0.0009999999999999999, 1.001, 1.003, 2.001, 32.001, 262.757007, 36000]) {
      const formatted = formatAnalysisTimecode(seconds);
      const parsed = parseAnalysisTimecode(formatted)!;
      expect(parsed).toBeLessThanOrEqual(seconds);
      expect(seconds - parsed).toBeLessThanOrEqual(.001);
    }
    expect(formatAnalysisTimecode(36000)).toBe('10:00:00');
  });
  it('preserves millisecond timecodes without adding a binary-fraction overshoot', () => {
    for (const wholeSeconds of [1, 30, 31, 60, 35999]) {
      for (let fraction = 0; fraction < 1000; fraction += 1) {
        const seconds = (wholeSeconds * 1000 + fraction) / 1000;
        expect(parseAnalysisTimecode(formatAnalysisTimecode(seconds))).toBe(seconds);
      }
    }
    expect(parseAnalysisTimecode('00:30.5')).toBe(30.5);
    expect(parseAnalysisTimecode('00:30.54')).toBe(30.54);
    expect(parseAnalysisTimecode('00:30.548')).toBe(30.548);
    expect(parseAnalysisTimecode('01:02:03.128')).toBe(3723.128);
    expect(parseAnalysisTimecode('10:00:00')).toBe(36000);
  });
  it('accepts the displayed original endpoint while still rejecting a real boundary excess', () => {
    for (const duration of [30.548, 30.673, 30.798, 30.923, 31.548]) {
      const draft = { mode: 'custom' as const, start: '00:00', end: formatAnalysisTimecode(duration) };
      expect(readAnalysisRange(draft, duration)).toEqual({ range: { startSeconds: 0, endSeconds: duration } });
      expect(readAnalysisRange(draft, duration - 1e-12).error).toContain('원본 안에서');
    }
  });
});
