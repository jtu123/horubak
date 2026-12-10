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
  it('keeps each saved group range frozen while C uses a different range, including fractional source times', () => {
    const a = { ...job, id: 'A', duration: 600, input: { ...job.input, purpose: '동점골', analysisRange: { startSeconds: 150.001, endSeconds: 200.001 } } };
    const b = { ...job, id: 'B', duration: 600, input: { ...job.input, purpose: '선방' } };
    const groups = [a, b].map(value => ({ reference: { jobId: value.id, resultVersion: 1 }, job: value, result: null, candidates: [], error: '' }));
    const currentJob = { ...job, id: 'C', state: 'running' as const, input: { ...job.input, purpose: '새 목적', analysisRange: { startSeconds: 420, endSeconds: 480 } } };
    const html = renderToStaticMarkup(<RecommendationComparison state={state({ history: [a, b], draft: groups.map(group => group.reference), groups })}
      currentJob={currentJob} disabled={false} onPreview={() => {}} onAdopt={() => {}} />);
    const aPanel = html.match(/aria-label="후보 그룹 A"[\s\S]*?<\/article>/)![0];
    const bPanel = html.match(/aria-label="후보 그룹 B"[\s\S]*?<\/article>/)![0];
    expect(aPanel).toContain('분석 범위 구간 지정 · 02:30.001–03:20.001');
    expect(bPanel).toContain('분석 범위 전체 원본 · 00:00–10:00');
    expect(aPanel + bPanel).not.toContain('07:00–08:00');
    expect(html).toContain('새 목적');
  });
});


describe('saved comparison empty-result semantics', () => {
  it('does not reveal a provider absence claim in a frozen comparison group', () => {
    const raw = '해당 장면은 원본에 없습니다.';
    const empty = { ...result, candidates: [], emptyReason: raw };
    const html = renderToStaticMarkup(<RecommendationComparison state={state({ groups: [{ reference, job, result: empty, candidates: [], error: '' }] })}
      currentJob={null} disabled={false} onPreview={() => {}} onAdopt={() => {}} />);
    expect(html).not.toContain(raw);
    expect(html).toContain('찾지 못했습니다.');
    expect(html).toContain(job.id);
    expect(empty.emptyReason).toBe(raw);
  });
});
