import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { RecommendationRange } from './RecommendationRange';

describe('analysis range controls', () => {
  it('labels both original-source handles and displays the selected processing duration', () => {
    const html = renderToStaticMarkup(<RecommendationRange value={{ mode: 'custom', start: '02:30', end: '03:20' }} duration={262.757007} supported disabled={false} onChange={() => {}} />);
    expect(html).toContain('02:30–03:20 · 50초 분석');
    for (const label of ['분석 시작 위치', '분석 종료 위치', '분석 시작 시각', '분석 종료 시각']) expect(html).toContain(`aria-label="${label}"`);
    expect(html).toContain('aria-valuetext="02:30"'); expect(html).toContain('aria-valuetext="03:20"');
    expect(html).toContain('원본 시각 · 최소 30초');
  });
  it('keeps invalid text visible and announces an error without silently changing the selected mode', () => {
    const html = renderToStaticMarkup(<RecommendationRange value={{ mode: 'custom', start: '03:20', end: '02:30' }} duration={262.757007} supported disabled={false} onChange={() => {}} />);
    expect(html).toContain('value="03:20"'); expect(html).toContain('value="02:30"');
    expect(html).toContain('aria-invalid="true"'); expect(html).toContain('role="alert"');
    expect(html).toMatch(/<input(?=[^>]*value="custom")(?=[^>]*checked="")[^>]*>/);
  });
  it('does not fall back to whole source when a selected custom range loses server support', () => {
    const html = renderToStaticMarkup(<RecommendationRange value={{ mode: 'custom', start: '02:30', end: '03:20' }} duration={262.757007} supported={false} disabled={false} onChange={() => {}} />);
    expect(html).toMatch(/<input(?=[^>]*value="custom")(?=[^>]*disabled="")(?=[^>]*checked="")[^>]*>/);
    expect(html).toContain('구간 지정은 분석 서버가 준비된 뒤 사용할 수 있어요.');
    expect(html).toMatch(/aria-label="분석 시작 시각"[^>]*disabled=""/);
  });
});
