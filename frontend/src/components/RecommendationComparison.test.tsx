import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { RecommendationComparison } from './RecommendationComparison';
import type { useRecommendationComparison } from '../services/useRecommendationComparison';
import { parseRecommendationJob, parseRecommendationResult, recommendationCandidates } from '../services/recommendations';
import fixture from '../../../contracts/recommendations-v2.example.json';

type State = ReturnType<typeof useRecommendationComparison>;
const job = parseRecommendationJob(fixture.job);
const result = parseRecommendationResult(fixture.v2, job);
const reference = { jobId: job.id, resultVersion: 1 };
const state = (patch: Partial<State> = {}): State => ({ history: [job], draft: [reference], groups: [
  { reference, job, result, candidates: recommendationCandidates(result, job), error: '' }],
  saved: { sourceUploadId: job.source.uploadId, version: 1, groups: [reference] },
  dirty: false, loading: false, saving: false, groupsLoading: false, error: '', sourceChanged: false, notice: '',
  select: () => {}, save: async () => {}, resetSource: async () => {}, reload: () => {}, ...patch });

describe('purpose comparison groups', () => {
  it('shows independent frozen result purpose, original rank and group source metadata', () => {
    const html = renderToStaticMarkup(<RecommendationComparison state={state()} currentJob={null} disabled={false} onPreview={() => {}} onAdopt={() => {}} />);
    expect(html).toContain('aria-label="후보 그룹 A"');
    expect(html).toContain('aria-label="후보 그룹 B"');
    expect(html).toContain(job.input.purpose);
    expect(html).toContain('추천 1위');
    expect(html).toContain('결과 v1');
    expect(html).toContain(job.id);
  });
  it('retains A candidates and displays the new purpose failure or cancellation in B', () => {
    for (const status of ['failed', 'cancelled'] as const) {
      const currentJob = { ...job, id: 'new-job', state: status, input: { ...job.input, purpose: '쿠르투아 선방' }, resultVersion: 0,
        error: { code: 'PROVIDER_ERROR', message: '시험 공급자 오류' } };
      const html = renderToStaticMarkup(<RecommendationComparison state={state()} currentJob={currentJob} disabled={false} onPreview={() => {}} onAdopt={() => {}} />);
      expect(html).toContain(fixture.v2.candidates[0].title);
      expect(html).toContain('쿠르투아 선방');
      expect(html).toContain(status === 'failed' ? '실패' : '중단됨');
    }
  });
});
