import { afterEach, describe, expect, it, vi } from 'vitest';
import { parseRecommendationJob, parseRecommendationResult, recommendationCandidates, recommendationsApi, watchRecommendationJob } from './recommendations';
import contractFixture from '../../../contracts/recommendations-v2.example.json';

const source = () => ({ uploadId: 'upload', filename: 'source.mp4', size: 4 * 1024 ** 3, duration: 36000,
  width: 1920, height: 1080, objectKey: 'originals/owner/project/upload', generation: '123', checksum: 'test-crc' });
const jobValue = () => ({ id: 'job', state: 'completed', source: source(), input: { purpose: '동작 설명', signals: ['visual', 'speech'], targetCount: 5 }, inputHash: 'a'.repeat(64),
  transcript: { jobId: 'stt', sourceSha256: 'b'.repeat(64) }, tracking: null, processedSeconds: 36000, duration: 36000,
  chunkSeconds: 300, completedChunks: 120, totalChunks: 120, sourceSha256: 'b'.repeat(64), phase: 'completed', candidateCount: 1, resultVersion: 2,
  scanRanges: [{ start: 0, end: 36000 }], analyzedRanges: [{ start: 0, end: 36000 }], failedRanges: [],
  usage: { calls: 120, inputTokens: 10000, outputTokens: 1000, reservedUsd: .2 }, resumeAllowed: false,
  error: null, createdAt: '2026-12-03T00:00:00Z', updatedAt: '2026-12-03T01:00:00Z' });
const resultValue = () => ({ jobId: 'job', inputHash: 'a'.repeat(64), sourceSha256: 'b'.repeat(64), resultVersion: 2, emptyReason: null,
  candidates: [{ id: 'candidate', startSeconds: 35960, endSeconds: 36000, title: '마지막 동작', summary: '동작 설명', reason: '설명과 동작을 확인한 구간',
    evidence: [{ id: 'frame', kind: 'scene', start: 35970, end: 35971, description: '화면에서 확인한 동작' },
      { id: 'stt-1', kind: 'speech', start: 35972, end: 35975, description: '설명 발화' }], warnings: [] }] });
const json = (value: unknown, status = 200) => new Response(JSON.stringify(value), { status, headers: { 'Content-Type': 'application/json' } });
const evaluationValue = () => ({ policyVersion: 'purpose-evidence-v1', inputHash: 'c'.repeat(64), purpose: '동작 설명', state: 'completed',
  coverage: { total: 3, evaluated: 3, unevaluated: 0, duplicates: 1, targetLimited: 1, pairsConsidered: 2, pairsEvaluated: 2, truncatedPairs: false },
  assessments: [{ candidateId: 'candidate', status: 'evaluated', score: 90, rank: 2, ratings: { purpose: 4, evidence: 3, clarity: 3 }, reason: '원본 발화가 목적의 동작을 직접 설명한다.', evidenceIds: ['stt-1'] }] });
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); vi.useRealTimers(); });

describe('recommendation result contract', () => {
  it('rejects array and object evaluation states before completion coverage checks', () => {
    const job = parseRecommendationJob(jobValue());
    for (const state of [['completed'], ['partial'], ['unevaluated'], {}, null, 1]) {
      expect(() => parseRecommendationResult({ ...resultValue(), schemaVersion: 2,
        evaluation: { ...evaluationValue(), state } }, job)).toThrow();
    }
    for (const status of [['evaluated'], ['unevaluated'], {}, null, 1]) {
      const evaluation = evaluationValue();
      expect(() => parseRecommendationResult({ ...resultValue(), schemaVersion: 2,
        evaluation: { ...evaluation, assessments: [{ ...evaluation.assessments[0], status }] } }, job)).toThrow();
    }
  });
  it('reads the same v1 and v2 fixtures as the authenticated backend contract', () => {
    const job = parseRecommendationJob(contractFixture.job);
    expect(parseRecommendationResult(contractFixture.v1, job)).toEqual(contractFixture.v1);
    expect(parseRecommendationResult(contractFixture.v2, job)).toEqual(contractFixture.v2);
  });
  it('retains v2 original ranking and purpose scores with their source evidence', () => {
    const job = parseRecommendationJob(jobValue());
    const result = parseRecommendationResult({ ...resultValue(), schemaVersion: 2, evaluation: evaluationValue() }, job);
    expect(result.evaluation?.purpose).toBe('동작 설명');
    expect(recommendationCandidates(result, job)[0]).toMatchObject({ score: 90, assessment: { rank: 2, evidenceIds: ['stt-1'] } });
    expect(parseRecommendationResult(resultValue(), job)).not.toHaveProperty('schemaVersion');
  });
  it('rejects mismatched scores, unbound or duplicate assessments, and hidden count changes', () => {
    const job = parseRecommendationJob(jobValue());
    const evaluation = evaluationValue();
    for (const patch of [{ purpose: '다른 목적' }, { coverage: { ...evaluation.coverage, total: 2 } },
      { coverage: { ...evaluation.coverage, pairsEvaluated: 3 } }, { assessments: [] },
      { assessments: [{ ...evaluation.assessments[0], score: 99 }] },
      { assessments: [{ ...evaluation.assessments[0], evidenceIds: ['invented'] }] },
      { assessments: [{ ...evaluation.assessments[0], candidateId: 'other' }] },
      { assessments: [{ ...evaluation.assessments[0], rank: 4 }] }]) {
      expect(() => parseRecommendationResult({ ...resultValue(), schemaVersion: 2, evaluation: { ...evaluation, ...patch } }, job)).toThrow();
    }
    expect(() => parseRecommendationResult({ ...resultValue(), schemaVersion: 3 }, job)).toThrow();
    expect(() => parseRecommendationResult({ ...resultValue(), evaluation }, job)).toThrow();
    expect(() => parseRecommendationResult({ ...resultValue(), schemaVersion: 2 }, job)).toThrow();
  });
  it('shows incomplete assessment honestly without inventing a score or ranking', () => {
    const job = parseRecommendationJob(jobValue());
    const evaluation = evaluationValue();
    const result = parseRecommendationResult({ ...resultValue(), schemaVersion: 2, evaluation: { ...evaluation, state: 'unevaluated',
      coverage: { ...evaluation.coverage, total: 1, evaluated: 0, unevaluated: 1, duplicates: 0, targetLimited: 0, pairsConsidered: 0, pairsEvaluated: 0 },
      assessments: [{ candidateId: 'candidate', status: 'unevaluated', score: null, rank: null, ratings: null, reason: '확인할 수 있는 후보 내부 발화가 부족합니다.', evidenceIds: [] }] } }, job);
    expect(recommendationCandidates(result, job)[0]).toMatchObject({ score: null, assessment: { status: 'unevaluated', rank: null } });
  });
  it('accepts ten-hour source and maps an unrated candidate with its original, result and transcript identity', () => {
    const job = parseRecommendationJob(jobValue());
    const result = parseRecommendationResult(resultValue(), job);
    expect(recommendationCandidates(result, job)[0]).toMatchObject({ start: 35960, end: 36000, score: null, evidenceKind: 'speech',
      evidenceIds: ['frame', 'stt-1'], recommendationRef: { jobId: 'job', resultVersion: 2, candidateId: 'candidate', sourceUploadId: 'upload', transcript: job.transcript } });
  });
  it('rejects a replaced source, unbound result, invalid boundaries and missing evidence', () => {
    const job = parseRecommendationJob(jobValue());
    expect(() => parseRecommendationResult({ ...resultValue(), sourceSha256: 'c'.repeat(64) }, job)).toThrow();
    expect(() => parseRecommendationResult({ ...resultValue(), inputHash: 'c'.repeat(64) }, job)).toThrow();
    for (const patch of [{ startSeconds: 35990 }, { endSeconds: 36001 }, { evidence: [] }, { startSeconds: NaN }]) {
      expect(() => parseRecommendationResult({ ...resultValue(), candidates: [{ ...resultValue().candidates[0], ...patch }] }, job)).toThrow();
    }
    expect(() => parseRecommendationJob({ ...jobValue(), source: { ...source(), duration: 36001 } })).toThrow();
    expect(() => parseRecommendationJob({ ...jobValue(), scanRanges: [{ start: 300, end: 600 }, { start: 0, end: 300 }] })).toThrow();
    expect(() => parseRecommendationJob({ ...jobValue(), analyzedRanges: [{ start: 0, end: 300 }] })).toThrow();
    expect(() => parseRecommendationJob({ ...jobValue(), transcript: { jobId: 'stt', sourceSha256: 'c'.repeat(64) } })).toThrow();
  });
  it('keeps immutable older versions readable but rejects future versions and unexplained empty results', () => {
    const job = parseRecommendationJob(jobValue());
    expect(parseRecommendationResult({ ...resultValue(), resultVersion: 1 }, job, 1).resultVersion).toBe(1);
    expect(() => parseRecommendationResult({ ...resultValue(), resultVersion: 3 }, job, 3)).toThrow();
    expect(() => parseRecommendationResult({ ...resultValue(), candidates: [] }, job)).toThrow();
    expect(parseRecommendationResult({ ...resultValue(), candidates: [], emptyReason: '조건에 맞는 장면 없음' }, job).candidates).toEqual([]);
  });
  it('uses authenticated same-origin API and preserves server errors without successful sample fallback', async () => {
    const fetcher = vi.fn(async (path: string) => path === '/api/auth/csrf' ? json({ csrfToken: 'test-csrf' })
      : path.endsWith('/config') ? json({ configured: false, reason: '설정 대기' })
      : json({ code: 'RECOMMENDATIONS_NOT_CONFIGURED', message: '추천 분석 연결 대기' }, 503));
    vi.stubGlobal('fetch', fetcher);
    expect(await recommendationsApi.config('a/b')).toEqual({ configured: false, reason: '설정 대기' });
    await expect(recommendationsApi.create('a/b', { purpose: '장면', signals: ['visual'], targetCount: 1 }, 'request-id')).rejects.toMatchObject({ status: 503, code: 'RECOMMENDATIONS_NOT_CONFIGURED' });
    const call = fetcher.mock.calls.find(([path]) => path.includes('/jobs'))!;
    expect(call[0]).toBe('/api/recommendations/projects/a%2Fb/jobs');
    const options = (fetcher.mock.calls as unknown as Array<[string, RequestInit]>).find(([path]) => path.includes('/jobs'))![1];
    expect(options.credentials).toBe('same-origin');
    expect(JSON.parse(options.body as string).idempotencyKey).toBe('request-id');
  });
  it('restores a previous published job while a new job waits and rejects a previous job from another source', async () => {
    const current = { ...jobValue(), id: 'new-job', state: 'queued', phase: 'queued', processedSeconds: 0, completedChunks: 0, resultVersion: 0, candidateCount: 0 };
    vi.stubGlobal('fetch', vi.fn(async () => json({ job: current, previousJob: jobValue() })));
    expect((await recommendationsApi.latest('project')).previousJob?.id).toBe('job');
    vi.stubGlobal('fetch', vi.fn(async () => json({ job: current, previousJob: { ...jobValue(), source: { ...source(), uploadId: 'replacement' } } })));
    await expect(recommendationsApi.latest('project')).rejects.toMatchObject({ code: 'RECOMMENDATION_SOURCE_CHANGED' });
  });
  it('serially observes to a terminal state and teardown never sends a cancel request', async () => {
    vi.useFakeTimers();
    const job = parseRecommendationJob({ ...jobValue(), state: 'running', phase: 'generating', completedChunks: 119, processedSeconds: 35700 });
    const status = vi.fn(async () => parseRecommendationJob(jobValue()));
    const onJob = vi.fn(); const abort = new AbortController();
    const watching = watchRecommendationJob('project', job, abort.signal, onJob, { status });
    await vi.advanceTimersByTimeAsync(2000); await watching;
    await vi.advanceTimersByTimeAsync(10000);
    expect(status).toHaveBeenCalledTimes(1); expect(onJob).toHaveBeenCalledTimes(1);
    const stopped = new AbortController();
    const pending = watchRecommendationJob('project', job, stopped.signal, onJob, { status }).catch(error => error);
    stopped.abort(); await pending;
    expect(status).toHaveBeenCalledTimes(1);
  });
});
