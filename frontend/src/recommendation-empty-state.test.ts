import { describe, expect, it } from 'vitest';
import { recommendationEmptyMessage } from './recommendation-empty-state';
import type { RecommendationJob, RecommendationResult } from './services/recommendations';
import { parseRecommendationJob, parseRecommendationResult } from './services/recommendations';
import fixture from '../../contracts/recommendations-v2.example.json';

const original = parseRecommendationJob(fixture.job);
const unknown = '분석이 완료되지 않았거나 일부 구간을 확인하지 못해 장면 유무를 판단할 수 없습니다.';
const notFound = '조건에 맞는 장면을 찾지 못했습니다. 원본에 해당 장면이 없다는 뜻은 아닙니다.';
const saved = '저장된 결과에서 후보를 찾지 못했습니다. 분석 범위와 오류 여부를 다시 확인해 주세요.';
function job(patch: Partial<RecommendationJob> = {}): RecommendationJob {
  return { ...structuredClone(original), state: 'completed', resultVersion: 2,
    inputHash: 'a'.repeat(64), sourceSha256: 'b'.repeat(64), duration: 262.757007,
    input: { purpose: '득점 장면을 제외한 슈팅', signals: ['visual'], targetCount: 2,
      analysisRange: { startSeconds: 150, endSeconds: 200 } },
    analyzedRanges: [{ start: 150, end: 175 }, { start: 175, end: 200 }], failedRanges: [], error: null, ...patch };
}
const result = (patch: Partial<RecommendationResult> = {}): RecommendationResult => ({
  jobId: original.id, resultVersion: 2, inputHash: 'a'.repeat(64), sourceSha256: 'b'.repeat(64),
  candidates: [], emptyReason: '해당 장면은 원본에 없습니다.', ...patch,
});

describe('empty recommendation evidence boundaries', () => {
  it('does not add an empty-state claim without a result or when candidates exist', () => {
    expect(recommendationEmptyMessage(null, job())).toBeNull();
    expect(recommendationEmptyMessage(undefined, job())).toBeNull();
    const malformed = result();
    delete (malformed as Partial<RecommendationResult>).candidates;
    expect(recommendationEmptyMessage(malformed, job())).toBeNull();
    expect(recommendationEmptyMessage(result({ candidates: parseRecommendationResult(fixture.v2, original).candidates }), job())).toBeNull();
  });
  it('uses complete contiguous selected-range coverage for not-found, never source absence', () => {
    expect(recommendationEmptyMessage(result(), job())).toBe(notFound);
  });
  it('uses the whole original boundary when the requested range was omitted', () => {
    const whole = job({ input: { purpose: '장면', signals: ['visual'], targetCount: 2 },
      analyzedRanges: [{ start: 0, end: 262.757007 }] });
    expect(recommendationEmptyMessage(result(), whole)).toBe(notFound);
    expect(recommendationEmptyMessage(result(), { ...whole, analyzedRanges: [{ start: 150, end: 200 }] })).toBe(unknown);
  });
  it.each(['queued', 'running', 'cancelling', 'cancelled', 'interrupted', 'failed', 'partial', 'paused'] as const)(
    'does not turn a %s execution into completed search coverage', state => {
      expect(recommendationEmptyMessage(result(), job({ state }))).toBe(unknown);
    });
  it.each([
    { analyzedRanges: [] },
    { analyzedRanges: [{ start: 150, end: 199 }] },
    { analyzedRanges: [{ start: 151, end: 200 }] },
    { analyzedRanges: [{ start: 150, end: 175 }, { start: 150, end: 175 }] },
    { analyzedRanges: [{ start: 150, end: 180 }, { start: 175, end: 195 }] },
    { analyzedRanges: [{ start: 150, end: 175 }, { start: 175.0000000001, end: 200 }] },
  ])('keeps missing coverage or even a small real gap unknown: %j', ({ analyzedRanges }) => {
    expect(recommendationEmptyMessage(result(), job({ analyzedRanges }))).toBe(unknown);
  });
  it('keeps an error or failed range visible as uncertainty even with completed state and claimed full coverage', () => {
    expect(recommendationEmptyMessage(result(), job({ error: { code: 'PROVIDER_RETRYABLE', message: '재시도 필요' } }))).toBe(unknown);
    expect(recommendationEmptyMessage(result(), job({ failedRanges: [{ start: 175, end: 180, code: 'PROVIDER_ERROR' }] }))).toBe(unknown);
  });
  it.each([
    { id: 'another-job' }, { resultVersion: 3 }, { inputHash: 'c'.repeat(64) }, { sourceSha256: 'd'.repeat(64) },
  ])('does not attribute an older result to a new job, version or source: %j', patch => {
    expect(recommendationEmptyMessage(result(), job(patch))).toBe(saved);
  });
  it('reads an older saved empty result without fabricating its execution or coverage', () => {
    expect(recommendationEmptyMessage(result())).toBe(saved);
    expect(recommendationEmptyMessage(result(), null)).toBe(saved);
  });
  it.each(['해당 장면은 원본에 없습니다.', 'There is no such event in the video.', '공급자 오류: 조사를 완료하지 못했습니다.', null])(
    'does not display or rewrite a provider diagnostic as a semantic label: %s', emptyReason => {
      const input = result({ emptyReason }); const before = structuredClone(input);
      expect(recommendationEmptyMessage(input, job())).toBe(notFound);
      expect(input).toEqual(before);
    });
});
