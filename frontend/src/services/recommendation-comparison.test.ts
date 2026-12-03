import { afterEach, describe, expect, it, vi } from 'vitest';
import { request } from './api';
import { automaticComparisonGroups, comparisonReferenceKey, fillComparisonSlot, parseRecommendationComparison, recommendationComparisonApi } from './recommendation-comparison';
import { loadCandidateGroup } from './useRecommendationComparison';
import { parseRecommendationJob, parseRecommendationResult } from './recommendations';
import fixture from '../../../contracts/recommendations-v2.example.json';

vi.mock('./api', async original => ({ ...await original<typeof import('./api')>(), request: vi.fn() }));
const api = vi.mocked(request);
afterEach(() => api.mockReset());

describe('persisted purpose comparison', () => {
  it('fills only vacant groups and keeps A/B pinned when C or an updated A result arrives', () => {
    const a = { jobId: 'A', resultVersion: 1 }, b = { jobId: 'B', resultVersion: 2 };
    const one = fillComparisonSlot([], a), two = fillComparisonSlot(one, b);
    expect(two).toEqual([a, b]);
    expect(fillComparisonSlot(two, { jobId: 'C', resultVersion: 1 })).toBe(two);
    expect(fillComparisonSlot(one, { jobId: 'A', resultVersion: 2 })).toBe(one);
    expect(comparisonReferenceKey(b)).toBe('B:2');
  });
  it('keeps the B slot vacant for partial empty results and failed or cancelled jobs until a usable new result arrives', () => {
    const saved = { sourceUploadId: fixture.job.source.uploadId, version: 1, groups: [{ jobId: 'saved-A', resultVersion: 1 }] };
    const result = fixture.v2 as Parameters<typeof automaticComparisonGroups>[2];
    const empty = { ...result, candidates: [], emptyReason: '공급자 응답 실패' };
    for (const state of ['queued', 'running', 'partial', 'failed', 'cancelled', 'interrupted', 'paused'] as const) {
      const job = { ...parseRecommendationJob(fixture.job), state };
      expect(automaticComparisonGroups(saved, job, empty)).toBe(saved.groups);
    }
    for (const state of ['failed', 'cancelled'] as const) {
      const job = { ...parseRecommendationJob(fixture.job), state };
      expect(automaticComparisonGroups(saved, job, result)).toBe(saved.groups);
    }
    const succeeded = automaticComparisonGroups(saved, parseRecommendationJob(fixture.job), result);
    expect(succeeded).toEqual([...saved.groups, { jobId: fixture.job.id, resultVersion: 1 }]);
    const partial = { ...parseRecommendationJob(fixture.job), state: 'partial' as const };
    expect(automaticComparisonGroups(saved, partial, result)).toEqual(succeeded);
  });
  it('accepts genuine completed empty results and resumes automatic filling after a new-source reset', () => {
    const saved = { sourceUploadId: fixture.job.source.uploadId, version: 1, groups: [] };
    const job = parseRecommendationJob(fixture.job);
    const result = { ...fixture.v2, candidates: [], emptyReason: '조건에 맞는 후보 없음' } as Parameters<typeof automaticComparisonGroups>[2];
    expect(automaticComparisonGroups(saved, job, result)).toEqual([{ jobId: job.id, resultVersion: 1 }]);
    expect(automaticComparisonGroups(saved, job, { ...result, jobId: 'unrelated' })).toBe(saved.groups);
  });
  it('waits for the current result after resume before automatically pinning B', () => {
    const saved = { sourceUploadId: fixture.job.source.uploadId, version: 1, groups: [{ jobId: 'saved-A', resultVersion: 1 }] };
    const job = parseRecommendationJob({ ...fixture.job, resultVersion: 2 });
    const oldResult = { ...fixture.v2, candidates: [], emptyReason: '이전 부분 결과' } as Parameters<typeof automaticComparisonGroups>[2];
    expect(automaticComparisonGroups(saved, job, oldResult)).toBe(saved.groups);
    const currentResult = { ...fixture.v2, resultVersion: 2 } as Parameters<typeof automaticComparisonGroups>[2];
    expect(automaticComparisonGroups(saved, job, currentResult)).toEqual([...saved.groups, { jobId: job.id, resultVersion: 2 }]);
  });
  it('validates empty, two pinned references and source identity without accepting duplicate or unpublished versions', () => {
    expect(parseRecommendationComparison({ sourceUploadId: null, version: 0, groups: [] })).toEqual({ sourceUploadId: null, version: 0, groups: [] });
    for (const value of [
      { sourceUploadId: null, version: 1, groups: [{ jobId: 'A', resultVersion: 1 }] },
      { sourceUploadId: 'source', version: -1, groups: [] },
      { sourceUploadId: 'source', version: 1, groups: [{ jobId: 'A', resultVersion: 0 }] },
      { sourceUploadId: 'source', version: 1, groups: [{ jobId: 'A', resultVersion: 1 }, { jobId: 'A', resultVersion: 1 }] },
      { sourceUploadId: 'source', version: 1, groups: Array.from({ length: 3 }, (_, i) => ({ jobId: 'job-' + i, resultVersion: 1 })) },
    ]) expect(() => parseRecommendationComparison(value)).toThrow();
  });
  it('restores a saved old result version with GET requests and keeps its purpose, ranking and adoption source', async () => {
    const job = parseRecommendationJob({ ...fixture.job, resultVersion: 3 });
    api.mockImplementation(async path => {
      if (path.endsWith('/jobs/' + job.id)) return { job };
      if (path.endsWith('/result?version=1')) return fixture.v2;
      throw new Error('Unexpected network operation ' + path);
    });
    const group = await loadCandidateGroup('project', { jobId: job.id, resultVersion: 1 }, job.source, new AbortController().signal);
    expect(group.job?.input.purpose).toBe(fixture.job.input.purpose);
    expect(group.reference.resultVersion).toBe(1);
    expect(group.candidates[0]).toMatchObject({ assessment: { rank: 1 }, recommendationRef: { jobId: job.id, resultVersion: 1, sourceUploadId: job.source.uploadId } });
    expect(api.mock.calls).toHaveLength(2);
    expect(api.mock.calls.every(([, options]) => !options?.method || options.method === 'GET')).toBe(true);
  });
  it('rejects a substituted source before fetching an immutable result', async () => {
    const job = parseRecommendationJob(fixture.job);
    api.mockResolvedValue({ job });
    await expect(loadCandidateGroup('project', { jobId: job.id, resultVersion: 1 }, { ...job.source, uploadId: 'replacement' }, new AbortController().signal)).rejects.toThrow();
    expect(api).toHaveBeenCalledTimes(1);
  });
  it('restores disjoint A/B ranges with their own v2 evaluations, original evidence and adoption refs using GET only', async () => {
    const saved = [
      { id: 'A', purpose: '동점골', start: 150, end: 200 },
      { id: 'B', purpose: '선방', start: 300, end: 360 },
    ].map(({ id, purpose, start, end }) => {
      const job = parseRecommendationJob({ ...fixture.job, id, source: { ...fixture.job.source, duration: 600 }, duration: 600,
        input: { ...fixture.job.input, purpose, analysisRange: { startSeconds: start, endSeconds: end } },
        processedSeconds: end - start, scanRanges: [{ start, end }], analyzedRanges: [{ start, end }], resultVersion: 3 });
      const result = { ...fixture.v2, jobId: id, evaluation: { ...fixture.v2.evaluation, purpose }, candidates: [{ ...fixture.v2.candidates[0],
        startSeconds: start, endSeconds: start + 30, evidence: [{ ...fixture.v2.candidates[0].evidence[0], start: start + 10, end: start + 10.001 }] }] };
      return { job, result };
    });
    api.mockImplementation(async path => {
      const entry = saved.find(({ job }) => path.includes('/jobs/' + job.id));
      if (!entry) throw new Error('Unexpected network operation ' + path);
      return path.endsWith('/result?version=1') ? entry.result : { job: entry.job };
    });
    const groups = await Promise.all(saved.map(({ job }) => loadCandidateGroup('project', { jobId: job.id, resultVersion: 1 }, job.source, new AbortController().signal)));
    for (const [index, group] of groups.entries()) {
      const { job, result } = saved[index];
      expect(group.job?.input).toEqual(job.input);
      expect(group.result?.evaluation?.purpose).toBe(job.input.purpose);
      expect(group.candidates[0]).toMatchObject({ start: job.input.analysisRange!.startSeconds,
        evidence: result.candidates[0].evidence, assessment: { rank: 1 },
        recommendationRef: { jobId: job.id, resultVersion: 1, sourceUploadId: job.source.uploadId } });
    }
    expect(() => parseRecommendationResult(saved[0].result, { ...saved[0].job, input: saved[1].job.input }, 1)).toThrow();
    expect(api.mock.calls).toHaveLength(4);
    expect(api.mock.calls.every(([, options]) => !options?.method || options.method === 'GET')).toBe(true);
    const originalA = structuredClone(groups[0]);
    const currentC = { ...saved[0].job, id: 'C', state: 'running' as const,
      input: { ...saved[0].job.input, analysisRange: { startSeconds: 450, endSeconds: 500 } } };
    expect(automaticComparisonGroups({ sourceUploadId: currentC.source.uploadId, version: 1, groups: groups.map(group => group.reference) }, currentC, groups[0].result!))
      .toEqual(groups.map(group => group.reference));
    expect(groups[0]).toEqual(originalA);
  });
  it('reads cached history and saved pins without invoking create or dispatch', async () => {
    const saved = { sourceUploadId: fixture.job.source.uploadId, version: 2, groups: [{ jobId: fixture.job.id, resultVersion: 1 }] };
    api.mockImplementation(async path => path.endsWith('/history') ? { jobs: [fixture.job] } : saved);
    expect((await recommendationComparisonApi.history('project'))[0].id).toBe(fixture.job.id);
    expect(await recommendationComparisonApi.get('project')).toEqual(saved);
    expect(api.mock.calls.map(([path]) => path)).toEqual(['/api/recommendations/projects/project/jobs/history', '/api/recommendations/projects/project/comparison']);
    expect(api.mock.calls.every(([, options]) => !options?.method)).toBe(true);
  });
});
