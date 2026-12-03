import { afterEach, describe, expect, it, vi } from 'vitest';
import { parseRecommendationJob, parseRecommendationResult, recommendationCandidates, recommendationInputIdentity, recommendationsApi, watchRecommendationJob } from './recommendations';
import type { RecommendationInput } from './recommendations';
import contractFixture from '../../../contracts/recommendations-v2.example.json';

const source = () => ({ uploadId: 'upload', filename: 'source.mp4', size: 4 * 1024 ** 3, duration: 36000,
  width: 1920, height: 1080, objectKey: 'originals/owner/project/upload', generation: '123', checksum: 'test-crc' });
const jobValue = () => ({ id: 'job', state: 'completed', source: source(), input: { purpose: '동작 설명', signals: ['visual', 'speech'], targetCount: 5 } satisfies RecommendationInput, inputHash: 'a'.repeat(64),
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
    expect(await recommendationsApi.config('a/b')).toEqual({ configured: false, reason: '설정 대기', analysisRangeVersion: 0 });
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

const rangedJob = () => ({ ...jobValue(), source: { ...source(), duration: 262.757007 }, duration: 262.757007,
  input: { ...jobValue().input, analysisRange: { startSeconds: 150, endSeconds: 200 } },
  processedSeconds: 50, completedChunks: 1, totalChunks: 1,
  scanRanges: [{ start: 150, end: 200 }], analyzedRanges: [{ start: 150, end: 200 }], failedRanges: [] });
const rangedResult = () => ({ ...resultValue(), candidates: [{ ...resultValue().candidates[0], startSeconds: 160, endSeconds: 200,
  evidence: [{ id: 'video', kind: 'scene', start: 170, end: 190, description: '지정 구간 안의 실제 플레이' }] }] });

describe('original-source analysis range contract', () => {
  it('keeps omitted legacy range absent and distinguishes explicit range intents', () => {
    const legacy = parseRecommendationJob(jobValue());
    expect(Object.hasOwn(legacy.input, 'analysisRange')).toBe(false);
    const value = rangedJob().input;
    expect(recommendationInputIdentity(value)).not.toBe(recommendationInputIdentity({ ...value, analysisRange: { startSeconds: 151, endSeconds: 201 } }));
    expect(recommendationInputIdentity(value)).toBe(recommendationInputIdentity({ ...value, signals: [...value.signals].reverse() as typeof value.signals }));
    expect(recommendationInputIdentity(value)).toBe(recommendationInputIdentity({ ...value, signals: [...value.signals, 'visual'] }));
  });
  it('accepts fifty-second completion while retaining source duration and absolute candidate times', () => {
    const job = parseRecommendationJob(rangedJob());
    expect(job.duration).toBe(262.757007); expect(job.processedSeconds).toBe(50);
    expect(job.input.analysisRange).toEqual({ startSeconds: 150, endSeconds: 200 });
    const candidate = recommendationCandidates(parseRecommendationResult(rangedResult(), job), job)[0];
    expect(candidate).toMatchObject({ start: 160, end: 200, evidence: [{ start: 170, end: 190 }] });
  });
  it('uses intersections with the original 300-second grid and rejects missing selected coverage', () => {
    const value = { ...rangedJob(), source: { ...source(), duration: 600 }, duration: 600,
      input: { ...rangedJob().input, analysisRange: { startSeconds: 299, endSeconds: 331 } },
      processedSeconds: 32, completedChunks: 2, totalChunks: 2,
      scanRanges: [{ start: 299, end: 300 }, { start: 300, end: 331 }], analyzedRanges: [{ start: 299, end: 331 }] };
    expect(parseRecommendationJob(value).totalChunks).toBe(2);
    expect(() => parseRecommendationJob({ ...value, completedChunks: 1, totalChunks: 1 })).toThrow();
    expect(() => parseRecommendationJob({ ...value, analyzedRanges: [{ start: 300, end: 331 }] })).toThrow();
    expect(() => parseRecommendationJob({ ...rangedJob(), processedSeconds: 200 })).toThrow();
  });
  it.each([null, { startSeconds: 170, endSeconds: 199 }, { startSeconds: 200, endSeconds: 150 },
    { startSeconds: -1, endSeconds: 50 }, { startSeconds: 150, endSeconds: 300 }, { startSeconds: NaN, endSeconds: 200 },
    { startSeconds: 150, endSeconds: 200, currentRange: true }])('rejects invalid requested range %j', analysisRange => {
    expect(() => parseRecommendationJob({ ...rangedJob(), input: { ...rangedJob().input, analysisRange } })).toThrow();
  });
  it('rejects evidence, candidates and processing records outside the selected source range', () => {
    const job = parseRecommendationJob(rangedJob()); const candidate = rangedResult().candidates[0];
    expect(() => parseRecommendationResult({ ...rangedResult(), candidates: [{ ...candidate, startSeconds: 149, endSeconds: 189 }] }, job)).toThrow();
    expect(() => parseRecommendationResult({ ...rangedResult(), candidates: [{ ...candidate, evidence: [{ ...candidate.evidence[0], end: 201 }] }] }, job)).toThrow();
    expect(() => parseRecommendationJob({ ...rangedJob(), scanRanges: [{ start: 149, end: 200 }] })).toThrow();
    expect(() => parseRecommendationJob({ ...rangedJob(), failedRanges: [{ start: 200, end: 210, code: 'PROVIDER_RETRYABLE' }] })).toThrow();
  });
  it('requires an explicit supported capability and rejects unknown capability versions', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => json({ configured: true, reason: null, analysisRangeVersion: 1 })));
    expect((await recommendationsApi.config('project')).analysisRangeVersion).toBe(1);
    vi.stubGlobal('fetch', vi.fn(async () => json({ configured: true, reason: null })));
    expect((await recommendationsApi.config('project')).analysisRangeVersion).toBe(0);
    vi.stubGlobal('fetch', vi.fn(async () => json({ configured: true, reason: null, analysisRangeVersion: 2 })));
    await expect(recommendationsApi.config('project')).rejects.toMatchObject({ code: 'INVALID_RECOMMENDATION_RESPONSE' });
  });
  it('sends the selected range with its retry key and refuses an echoed whole-source request', async () => {
    const fetcher = vi.fn(async (path: string) => path === '/api/auth/csrf' ? json({ csrfToken: 'test-csrf' }) : json({ job: rangedJob() }));
    vi.stubGlobal('fetch', fetcher);
    expect((await recommendationsApi.create('project', rangedJob().input, 'range-request-key')).input.analysisRange).toEqual({ startSeconds: 150, endSeconds: 200 });
    const options = (fetcher.mock.calls as unknown as Array<[string, RequestInit]>).find(([path]) => path.endsWith('/jobs'))![1];
    expect(JSON.parse(options.body as string)).toMatchObject({ analysisRange: { startSeconds: 150, endSeconds: 200 }, idempotencyKey: 'range-request-key' });
    vi.stubGlobal('fetch', vi.fn(async () => json({ job: jobValue() })));
    await expect(recommendationsApi.create('project', rangedJob().input, 'range-request-key')).rejects.toMatchObject({ code: 'INVALID_RECOMMENDATION_RESPONSE' });
  });
  it('refuses a range change during polling even when the job id and input hash are unchanged', async () => {
    vi.useFakeTimers();
    const job = parseRecommendationJob({ ...rangedJob(), state: 'running', phase: 'generating', processedSeconds: 0,
      completedChunks: 0, scanRanges: [], analyzedRanges: [] });
    const next = parseRecommendationJob({ ...rangedJob(), input: { ...rangedJob().input, analysisRange: { startSeconds: 151, endSeconds: 201 } },
      scanRanges: [{ start: 151, end: 201 }], analyzedRanges: [{ start: 151, end: 201 }] });
    const onJob = vi.fn();
    const result = watchRecommendationJob('project', job, new AbortController().signal, onJob, { status: async () => next }).catch(error => error);
    await vi.advanceTimersByTimeAsync(2000);
    expect(await result).toMatchObject({ code: 'INVALID_RECOMMENDATION_RESPONSE' });
    expect(onJob).not.toHaveBeenCalled();
  });
});
