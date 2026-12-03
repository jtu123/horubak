import { ApiError, request } from './api';
import { parseFullSource } from './full-tracking';
import { sameStoredSource } from '../full-tracking-model';
import type { FullSource } from '../full-tracking-model';
import type { Candidate, CandidateAssessment, ContentSignal, RecommendationEvidence } from '../types';
import { analysisBounds, analysisRangeError } from '../recommendation-range';
import type { RecommendationAnalysisRange } from '../recommendation-range';

export interface RecommendationInput { purpose: string; focus?: string; signals: ContentSignal[]; targetCount: number; analysisRange?: RecommendationAnalysisRange }
export interface RecommendationDependency { jobId: string; sourceSha256: string }
export interface RecommendationRange { start: number; end: number }
export type RecommendationState = 'queued' | 'running' | 'cancelling' | 'cancelled' | 'interrupted' | 'failed' | 'completed' | 'partial' | 'paused';
export interface RecommendationJob {
  id: string; state: RecommendationState; source: FullSource; input: RecommendationInput; inputHash: string | null;
  transcript: RecommendationDependency | null; tracking: RecommendationDependency | null;
  duration: number; processedSeconds: number; chunkSeconds: 300; completedChunks: number; totalChunks: number; sourceSha256: string | null;
  phase: 'queued' | 'evidence' | 'generating' | 'completed'; candidateCount: number; resultVersion: number;
  scanRanges: RecommendationRange[]; analyzedRanges: RecommendationRange[]; failedRanges: Array<RecommendationRange & { code: string }>;
  usage: { calls: number; inputTokens: number; outputTokens: number; reservedUsd: number }; resumeAllowed: boolean;
  error: { code: string; message: string } | null; createdAt: string; updatedAt: string;
}
export interface RecommendationResult {
  jobId: string; inputHash: string; sourceSha256: string; resultVersion: number; emptyReason: string | null;
  candidates: Array<{ id: string; startSeconds: number; endSeconds: number; title: string; summary: string; reason: string; evidence: RecommendationEvidence[]; warnings: string[] }>;
  schemaVersion?: 2;
  evaluation?: RecommendationEvaluation;
}
export interface RecommendationEvaluation {
  policyVersion: 'purpose-evidence-v1'; inputHash: string; purpose: string; state: 'completed' | 'partial' | 'unevaluated';
  coverage: { total: number; evaluated: number; unevaluated: number; duplicates: number; targetLimited: number;
    pairsConsidered: number; pairsEvaluated: number; truncatedPairs: boolean };
  assessments: CandidateAssessment[];
}

function invalid(): never { throw new ApiError(502, 'INVALID_RECOMMENDATION_RESPONSE', '추천 결과 정보를 확인하지 못했어요. 다시 불러와 주세요.'); }
const object = (value: unknown): Record<string, unknown> => value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : invalid();
const finite = (value: unknown, min = 0, max = Number.MAX_SAFE_INTEGER): value is number => typeof value === 'number' && Number.isFinite(value) && value >= min && value <= max;
const integer = (value: unknown, min = 0, max = Number.MAX_SAFE_INTEGER) => finite(value, min, max) && Number.isSafeInteger(value);
const text = (value: unknown, maximum: number): value is string => typeof value === 'string' && value.trim().length > 0 && value.length <= maximum && !/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/u.test(value);
const sha = (value: unknown): value is string => typeof value === 'string' && /^[a-f0-9]{64}$/i.test(value);
const date = (value: unknown) => typeof value === 'string' && value.length <= 40 && Number.isFinite(Date.parse(value));

function input(value: unknown, duration: number): RecommendationInput {
  const row = object(value);
  if (!text(row.purpose, 1000) || row.focus !== undefined && !text(row.focus, 200)
    || !Array.isArray(row.signals) || row.signals.length > 4 || !row.signals.some(signal => ['visual', 'screen'].includes(signal))
    || row.signals.some(signal => !['speech', 'visual', 'music', 'screen'].includes(signal))
    || new Set(row.signals).size !== row.signals.length || !integer(row.targetCount, 1, 10)) invalid();
  let analysisRange: RecommendationAnalysisRange | undefined;
  if (row.analysisRange !== undefined) {
    const selected = object(row.analysisRange);
    if (Object.keys(selected).some(key => !['startSeconds', 'endSeconds'].includes(key))
      || !finite(selected.startSeconds) || !finite(selected.endSeconds)) invalid();
    analysisRange = { startSeconds: selected.startSeconds, endSeconds: selected.endSeconds };
    if (analysisRangeError(analysisRange, duration)) invalid();
  }
  return { purpose: row.purpose, ...(row.focus ? { focus: row.focus as string } : {}), signals: row.signals as ContentSignal[], targetCount: row.targetCount as number,
    ...(analysisRange ? { analysisRange } : {}) };
}
function dependency(value: unknown): RecommendationDependency | null {
  if (value === null) return null;
  const row = object(value); if (!text(row.jobId, 128) || !sha(row.sourceSha256)) invalid();
  return { jobId: row.jobId, sourceSha256: row.sourceSha256 };
}
function ranges(value: unknown, bounds: RecommendationRange, failures = false) {
  if (!Array.isArray(value) || value.length > 240) invalid();
  let previous = -1;
  return value.map(raw => {
    const row = object(raw);
    if (!finite(row.start, bounds.start, bounds.end) || !finite(row.end, bounds.start, bounds.end) || row.end <= row.start || row.start < previous
      || failures && !text(row.code, 100)) invalid();
    previous = row.end;
    return { start: row.start, end: row.end, ...(failures ? { code: row.code as string } : {}) };
  });
}
export const activeRecommendationJob = (job: RecommendationJob | null) => !!job && ['queued', 'running', 'cancelling'].includes(job.state);
export const recommendationInputIdentity = (value: RecommendationInput) => JSON.stringify([
  value.purpose.trim(), value.focus?.trim() || null, [...new Set(value.signals)].sort(), value.targetCount,
  value.analysisRange ? [value.analysisRange.startSeconds, value.analysisRange.endSeconds] : null,
]);
export function requireRecommendationSource(job: RecommendationJob, source: FullSource) {
  if (!sameStoredSource(job.source, source) || job.source.filename !== source.filename || job.source.duration !== source.duration
    || job.source.width !== source.width || job.source.height !== source.height) throw new ApiError(409, 'RECOMMENDATION_SOURCE_CHANGED', '추천의 원본이 바뀌었어요. 현재 원본으로 다시 추천해 주세요.');
}
export function parseRecommendationJob(value: unknown): RecommendationJob {
  const row = object(value); const source = parseFullSource(row.source);
  const settings = input(row.input, source.duration);
  const bounds = analysisBounds(settings.analysisRange, source.duration), analysisDuration = bounds.end - bounds.start;
  const totalChunks = Math.ceil(bounds.end / 300) - Math.floor(bounds.start / 300);
  if (!text(row.id, 128) || !['queued', 'running', 'cancelling', 'cancelled', 'interrupted', 'failed', 'completed', 'partial', 'paused'].includes(String(row.state))
    || row.duration !== source.duration || row.chunkSeconds !== 300 || !finite(row.processedSeconds, 0, analysisDuration + .001)
    || !integer(row.completedChunks, 0, totalChunks) || row.totalChunks !== totalChunks
    || row.inputHash !== null && !sha(row.inputHash) || row.sourceSha256 !== null && !sha(row.sourceSha256)
    || !['queued', 'evidence', 'generating', 'completed'].includes(String(row.phase)) || !integer(row.candidateCount, 0, 10)
    || !integer(row.resultVersion) || typeof row.resumeAllowed !== 'boolean' || !date(row.createdAt) || !date(row.updatedAt)) invalid();
  const usage = object(row.usage);
  if (!integer(usage.calls) || !integer(usage.inputTokens) || !integer(usage.outputTokens) || !finite(usage.reservedUsd)) invalid();
  if ((row.completedChunks as number) > 0 && (!sha(row.sourceSha256) || !sha(row.inputHash))) invalid();
  if (row.state === 'completed' && (row.completedChunks !== row.totalChunks || Math.abs((row.processedSeconds as number) - analysisDuration) > .001 || !integer(row.resultVersion, 1))) invalid();
  let error: RecommendationJob['error'] = null;
  if (row.error !== null) { const failure = object(row.error); if (!text(failure.code, 128) || !text(failure.message, 2000)) invalid(); error = { code: failure.code, message: failure.message }; }
  const result = { ...row, source, input: settings, transcript: dependency(row.transcript), tracking: dependency(row.tracking),
    scanRanges: ranges(row.scanRanges, bounds), analyzedRanges: ranges(row.analyzedRanges, bounds),
    failedRanges: ranges(row.failedRanges, bounds, true), error } as RecommendationJob;
  const coversSource = (values: RecommendationRange[]) => {
    let cursor = bounds.start;
    for (const range of values) { if (Math.abs(range.start - cursor) > .001) return false; cursor = range.end; }
    return Math.abs(cursor - bounds.end) <= .001;
  };
  if (result.candidateCount > result.input.targetCount || result.resultVersion > 0 && (!result.inputHash || !result.sourceSha256)
    || result.state === 'completed' && (result.failedRanges.length > 0 || !coversSource(result.scanRanges) || !coversSource(result.analyzedRanges))) invalid();
  for (const ref of [result.transcript, result.tracking]) if (ref && result.sourceSha256 && ref.sourceSha256 !== result.sourceSha256) invalid();
  return result;
}
export function parseRecommendationResult(value: unknown, job: RecommendationJob, version = job.resultVersion): RecommendationResult {
  const row = object(value);
  const bounds = analysisBounds(job.input.analysisRange, job.duration);
  if (row.jobId !== job.id || row.inputHash !== job.inputHash || row.sourceSha256 !== job.sourceSha256
    || !sha(row.inputHash) || !sha(row.sourceSha256) || row.resultVersion !== version || !integer(version, 1, job.resultVersion)
    || !Array.isArray(row.candidates) || row.candidates.length > job.input.targetCount || row.emptyReason !== null && !text(row.emptyReason, 2000)) invalid();
  const ids = new Set<string>();
  const candidates = row.candidates.map(raw => {
    const candidate = object(raw);
    if (!text(candidate.id, 128) || ids.has(candidate.id) || !finite(candidate.startSeconds, bounds.start, bounds.end) || !finite(candidate.endSeconds, bounds.start, bounds.end)
      || candidate.endSeconds - candidate.startSeconds < 30 - .001 || candidate.endSeconds - candidate.startSeconds > 60 + .001
      || !text(candidate.title, 150) || !text(candidate.summary, 2000) || !text(candidate.reason, 2000)
      || !Array.isArray(candidate.evidence) || !candidate.evidence.length || candidate.evidence.length > 20
      || !Array.isArray(candidate.warnings) || candidate.warnings.length > 10 || candidate.warnings.some(item => !text(item, 1000))) invalid();
    ids.add(candidate.id);
    const startSeconds = candidate.startSeconds, endSeconds = candidate.endSeconds;
    const evidenceIds = new Set<string>();
    const evidence = candidate.evidence.map(rawEvidence => {
      const item = object(rawEvidence);
      if (!text(item.id, 128) || evidenceIds.has(item.id) || !['speech', 'scene', 'sound', 'track'].includes(String(item.kind))
        || !finite(item.start, bounds.start, bounds.end) || !finite(item.end, bounds.start, bounds.end) || item.end <= item.start
        || item.start >= endSeconds || item.end <= startSeconds || !text(item.description, 1000)) invalid();
      evidenceIds.add(item.id);
      return { id: item.id, kind: item.kind, start: item.start, end: item.end, description: item.description } as RecommendationEvidence;
    });
    return { id: candidate.id, startSeconds: candidate.startSeconds, endSeconds: candidate.endSeconds, title: candidate.title,
      summary: candidate.summary, reason: candidate.reason, evidence, warnings: candidate.warnings as string[] };
  });
  if (!candidates.length && !row.emptyReason) invalid();
  if (row.schemaVersion !== undefined && row.schemaVersion !== 2 || row.schemaVersion === undefined && row.evaluation !== undefined) invalid();
  const evaluation = row.schemaVersion === 2 ? parseEvaluation(row.evaluation, candidates, job.input.purpose) : undefined;
  return { jobId: row.jobId, inputHash: row.inputHash, sourceSha256: row.sourceSha256, resultVersion: row.resultVersion as number,
    candidates, emptyReason: row.emptyReason as string | null, ...(evaluation ? { schemaVersion: 2 as const, evaluation } : {}) };
}
function exactKeys(row: Record<string, unknown>, keys: string[]) {
  if (Object.keys(row).length !== keys.length || Object.keys(row).some(key => !keys.includes(key))) invalid();
}
function parseEvaluation(value: unknown, candidates: RecommendationResult['candidates'], purpose: string): RecommendationEvaluation {
  const row = object(value);
  exactKeys(row, ['policyVersion', 'inputHash', 'purpose', 'state', 'coverage', 'assessments']);
  if (row.policyVersion !== 'purpose-evidence-v1' || !sha(row.inputHash) || row.purpose !== purpose
    || typeof row.state !== 'string' || !['completed', 'partial', 'unevaluated'].includes(row.state) || !Array.isArray(row.assessments)
    || row.assessments.length !== candidates.length) invalid();
  const coverage = object(row.coverage);
  exactKeys(coverage, ['total', 'evaluated', 'unevaluated', 'duplicates', 'targetLimited', 'pairsConsidered', 'pairsEvaluated', 'truncatedPairs']);
  for (const key of ['total', 'evaluated', 'unevaluated', 'duplicates', 'targetLimited']) if (!integer(coverage[key], 0, 600)) invalid();
  if (!integer(coverage.pairsConsidered, 0, 179700) || !integer(coverage.pairsEvaluated, 0, coverage.pairsConsidered as number)
    || typeof coverage.truncatedPairs !== 'boolean'
    || (coverage.evaluated as number) + (coverage.unevaluated as number) !== coverage.total
    || (coverage.duplicates as number) + (coverage.targetLimited as number) + candidates.length !== coverage.total
    || (coverage.pairsConsidered as number) > (coverage.total as number) * ((coverage.total as number) - 1) / 2
    || row.state === 'completed' && (coverage.unevaluated !== 0 || coverage.pairsEvaluated !== coverage.pairsConsidered || coverage.truncatedPairs)
    || row.state === 'unevaluated' && coverage.evaluated !== 0 || row.state === 'partial' && coverage.total === 0) invalid();
  const seen = new Set<string>(), ranks = new Set<number>();
  const assessments = row.assessments.map(raw => {
    const item = object(raw);
    exactKeys(item, ['candidateId', 'status', 'score', 'rank', 'ratings', 'reason', 'evidenceIds']);
    const candidate = candidates.find(candidate => candidate.id === item.candidateId);
    if (!candidate || seen.has(candidate.id) || !text(item.reason, 2000) || !Array.isArray(item.evidenceIds)
      || item.evidenceIds.length > 20 || new Set(item.evidenceIds).size !== item.evidenceIds.length
      || item.evidenceIds.some(id => !candidate.evidence.some(evidence => evidence.id === id))) invalid();
    seen.add(candidate.id);
    if (item.status === 'unevaluated') {
      if (item.score !== null || item.rank !== null || item.ratings !== null || item.evidenceIds.length) invalid();
      return { candidateId: candidate.id, status: 'unevaluated' as const, score: null, rank: null, ratings: null, reason: item.reason, evidenceIds: [] };
    }
    const ratings = object(item.ratings);
    exactKeys(ratings, ['purpose', 'evidence', 'clarity']);
    if (item.status !== 'evaluated' || !finite(item.score, 0, 100) || !integer(item.rank, 1, coverage.evaluated as number)
      || ranks.has(item.rank as number) || !item.evidenceIds.length
      || !integer(ratings.purpose, 0, 4) || !integer(ratings.evidence, 0, 4) || !integer(ratings.clarity, 0, 4)) invalid();
    const score = Math.round(25 * (.6 * (ratings.purpose as number) + .25 * (ratings.evidence as number) + .15 * (ratings.clarity as number)) * 100) / 100;
    if (Math.abs(item.score - score) > .000001) invalid();
    ranks.add(item.rank as number);
    return { candidateId: candidate.id, status: 'evaluated' as const, score: item.score, rank: item.rank as number,
      ratings: ratings as CandidateAssessment['ratings'], reason: item.reason, evidenceIds: item.evidenceIds as string[] };
  });
  if (assessments.filter(item => item.status === 'evaluated').length > (coverage.evaluated as number)
    || assessments.filter(item => item.status === 'unevaluated').length > (coverage.unevaluated as number)) invalid();
  return { policyVersion: 'purpose-evidence-v1', inputHash: row.inputHash as string, purpose,
    state: row.state as RecommendationEvaluation['state'], coverage: coverage as unknown as RecommendationEvaluation['coverage'], assessments };
}
export function recommendationCandidates(result: RecommendationResult, job: RecommendationJob): Candidate[] {
  return result.candidates.map(candidate => {
    const assessment = result.evaluation?.assessments.find(item => item.candidateId === candidate.id);
    return {
      id: candidate.id, title: candidate.title, summary: candidate.summary,
      reason: candidate.reason, start: candidate.startSeconds, end: candidate.endSeconds, score: assessment?.score ?? null,
      ...(assessment ? { assessment } : {}),
      evidenceIds: candidate.evidence.map(item => item.id), evidence: candidate.evidence, warnings: candidate.warnings,
      evidenceKind: candidate.evidence.some(item => item.kind === 'speech') ? 'speech'
        : candidate.evidence.some(item => item.kind === 'scene' || item.kind === 'track') ? 'scene' : 'sound',
      recommendationRef: { jobId: job.id, resultVersion: result.resultVersion, candidateId: candidate.id, inputHash: result.inputHash,
        sourceUploadId: job.source.uploadId, sourceSha256: result.sourceSha256, ...(job.transcript ? { transcript: job.transcript } : {}) },
    };
  });
}

const prefix = (project: string) => `/api/recommendations/projects/${encodeURIComponent(project)}`;
const path = (project: string, job: string) => `${prefix(project)}/jobs/${encodeURIComponent(job)}`;
const mutation = (body: unknown, signal?: AbortSignal) => ({ method: 'POST', body: JSON.stringify(body), signal });
const matchingJob = (value: unknown, id?: string) => { const job = parseRecommendationJob(object(value).job); if (id && job.id !== id) invalid(); return job; };
export const recommendationsApi = {
  config: async (project: string, signal?: AbortSignal) => {
    const value = object(await request<unknown>(`${prefix(project)}/config`, { signal }));
    if (typeof value.configured !== 'boolean' || value.reason !== null && !text(value.reason, 2000)) invalid();
    if (value.analysisRangeVersion !== undefined && value.analysisRangeVersion !== 0 && value.analysisRangeVersion !== 1) invalid();
    return { configured: value.configured, reason: value.reason as string | null, analysisRangeVersion: value.analysisRangeVersion === 1 ? 1 as const : 0 as const };
  },
  latest: async (project: string, signal?: AbortSignal) => {
    const value = object(await request<unknown>(`${prefix(project)}/jobs/latest`, { signal }));
    const job = value.job === null ? null : parseRecommendationJob(value.job);
    const previousJob = value.previousJob == null ? null : parseRecommendationJob(value.previousJob);
    if (previousJob && (!['completed', 'partial'].includes(previousJob.state) || previousJob.resultVersion < 1 || previousJob.id === job?.id)) invalid();
    if (previousJob && job) requireRecommendationSource(previousJob, job.source);
    return { job, previousJob };
  },
  create: async (project: string, value: RecommendationInput, key: string, signal?: AbortSignal) => {
    const job = matchingJob(await request<unknown>(`${prefix(project)}/jobs`, mutation({ ...value, idempotencyKey: key }, signal), 60000));
    if (recommendationInputIdentity(job.input) !== recommendationInputIdentity(value)) invalid();
    return job;
  },
  status: async (project: string, id: string, signal?: AbortSignal) => matchingJob(await request<unknown>(path(project, id), { signal }), id),
  cancel: async (project: string, id: string, signal?: AbortSignal) => matchingJob(await request<unknown>(`${path(project, id)}/cancel`, mutation({}, signal)), id),
  resume: async (project: string, id: string, signal?: AbortSignal) => matchingJob(await request<unknown>(`${path(project, id)}/resume`, mutation({}, signal), 60000), id),
  result: async (project: string, job: RecommendationJob, signal?: AbortSignal, version = job.resultVersion) => parseRecommendationResult(await request<unknown>(`${path(project, job.id)}/result?version=${version}`, { signal }), job, version),
};

function delay(milliseconds: number, signal: AbortSignal) {
  return new Promise<void>((resolve, reject) => {
    signal.throwIfAborted();
    const stop = () => { clearTimeout(timer); reject(signal.reason); };
    const timer = setTimeout(() => { signal.removeEventListener('abort', stop); resolve(); }, milliseconds);
    signal.addEventListener('abort', stop, { once: true });
  });
}
export async function watchRecommendationJob(project: string, job: RecommendationJob, signal: AbortSignal,
  onJob: (job: RecommendationJob) => void, api: Pick<typeof recommendationsApi, 'status'> = recommendationsApi) {
  while (!signal.aborted) {
    await delay(2000, signal);
    const next = await api.status(project, job.id, signal); signal.throwIfAborted();
    if (next.id !== job.id || job.inputHash && next.inputHash !== job.inputHash || recommendationInputIdentity(next.input) !== recommendationInputIdentity(job.input)) invalid();
    requireRecommendationSource(next, job.source); onJob(next);
    if (!activeRecommendationJob(next)) return;
  }
  signal.throwIfAborted();
}
