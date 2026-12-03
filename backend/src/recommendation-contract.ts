import { HttpError } from './security.js';
import { MAX_SOURCE_SECONDS, sameSource, sourceResult } from './full-tracking-contract.js';
import type { FullSource } from './full-tracking-contract.js';

export interface RecommendationInput { purpose: string; focus?: string; signals: ('speech' | 'visual' | 'music' | 'screen')[]; targetCount: number; analysisRange?: { startSeconds: number; endSeconds: number } }
export interface AnalysisReference { jobId: string; sourceSha256: string }
export interface Evidence { id: string; kind: 'speech' | 'scene' | 'sound' | 'track'; start: number; end: number; description: string }
export interface RecommendedCandidate { id: string; startSeconds: number; endSeconds: number; title: string; summary: string; reason: string; evidence: Evidence[]; warnings: string[] }
export interface RecommendationJob {
  id: string; source: FullSource; input: RecommendationInput; inputHash: string | null;
  transcript: AnalysisReference | null; tracking: AnalysisReference | null;
  state: 'queued' | 'running' | 'cancelling' | 'cancelled' | 'interrupted' | 'failed' | 'completed' | 'partial' | 'paused';
  phase: 'queued' | 'evidence' | 'generating' | 'completed'; duration: number; processedSeconds: number;
  chunkSeconds: number; completedChunks: number; totalChunks: number; sourceSha256: string | null;
  candidateCount: number; resultVersion: number; scanRanges: Range[]; analyzedRanges: Range[]; failedRanges: (Range & { code: string })[];
  usage: { calls: number; inputTokens: number; outputTokens: number; reservedUsd: number }; resumeAllowed: boolean;
  error: { code: string; message: string } | null; createdAt: string; updatedAt: string;
}
export interface CandidateAssessment {
  candidateId: string; status: 'evaluated' | 'unevaluated'; score: number | null; rank: number | null;
  ratings: { purpose: number; evidence: number; clarity: number } | null; reason: string; evidenceIds: string[];
}
export interface RecommendationEvaluation {
  policyVersion: 'purpose-evidence-v1'; inputHash: string; purpose: string; state: 'completed' | 'partial' | 'unevaluated';
  coverage: { total: number; evaluated: number; unevaluated: number; duplicates: number; targetLimited: number;
    pairsConsidered: number; pairsEvaluated: number; truncatedPairs: boolean };
  assessments: CandidateAssessment[];
}
export interface RecommendationResult {
  jobId: string; inputHash: string; sourceSha256: string; resultVersion: number;
  candidates: RecommendedCandidate[]; emptyReason: string | null; schemaVersion?: 2; evaluation?: RecommendationEvaluation;
}
interface Range { start: number; end: number }
function invalid(): never { throw new HttpError(502, 'RECOMMENDATION_RESPONSE_INVALID', '추천 결과의 원본·구간·근거를 확인하지 못했습니다.'); }
const object = (v: unknown): Record<string, unknown> => v && typeof v === 'object' && !Array.isArray(v) ? v as Record<string, unknown> : invalid();
const string = (v: unknown, max: number): string => typeof v === 'string' && v.length <= max && !!v.trim() && !/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/u.test(v) ? v : invalid();
const number = (v: unknown, min: number, max: number): number => typeof v === 'number' && Number.isFinite(v) && v >= min && v <= max ? v : invalid();
const integer = (v: unknown, max: number, min = 0): number => Number.isSafeInteger(number(v, min, max)) ? v as number : invalid();
const sha = (v: unknown): string => typeof v === 'string' && /^[a-f0-9]{64}$/.test(v) ? v : invalid();
const uuid = (v: unknown): string => typeof v === 'string' && /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(v) ? v : invalid();
const code = (v: unknown): string => typeof v === 'string' && /^[A-Z0-9_]{1,80}$/.test(v) ? v : invalid();
const date = (v: unknown): string => Number.isFinite(Date.parse(string(v, 35))) ? v as string : invalid();
export const activeRecommendation = (j: Pick<RecommendationJob, 'state'>) => ['queued', 'running', 'cancelling'].includes(j.state);

export function recommendationInput(value: unknown, duration = MAX_SOURCE_SECONDS): RecommendationInput {
  const row = object(value);
  const signals = row.signals ?? ['visual', 'speech'];
  if (!Array.isArray(signals) || !signals.length || signals.length > 4 || new Set(signals).size !== signals.length
    || signals.some(s => !['speech', 'visual', 'music', 'screen'].includes(String(s))) || !signals.some(s => s === 'visual' || s === 'screen')) invalid();
  const purpose = string(row.purpose, 1000).trim();
  const focus = row.focus === undefined || row.focus === '' ? undefined : string(row.focus, 200).trim();
  let analysisRange: RecommendationInput['analysisRange'];
  if (row.analysisRange !== undefined) {
    const range = object(row.analysisRange);
    if (Object.keys(range).some(key => !['startSeconds', 'endSeconds'].includes(key))) invalid();
    const startSeconds = number(range.startSeconds, 0, duration), endSeconds = number(range.endSeconds, startSeconds, duration);
    // An exact millisecond span can subtract to 29.999999999999996.
    if (endSeconds - startSeconds < 30 - 1e-9) invalid();
    analysisRange = { startSeconds, endSeconds };
  }
  return { purpose, ...(focus ? { focus } : {}), signals: [...signals].sort() as RecommendationInput['signals'], targetCount: integer(row.targetCount ?? 5, 10, 1), ...(analysisRange ? { analysisRange } : {}) };
}
export const recommendationRange = (input: RecommendationInput, duration: number): Range => ({ start: input.analysisRange?.startSeconds ?? 0, end: input.analysisRange?.endSeconds ?? duration });
const reference = (v: unknown): AnalysisReference | null => { if (v === null) return null; const row = object(v); return { jobId: uuid(row.jobId), sourceSha256: sha(row.sourceSha256) }; };
const ranges = (value: unknown, bounds: Range) => {
  if (!Array.isArray(value) || value.length > 120) invalid();
  let end = bounds.start;
  return value.map(v => { const row = object(v); const start = number(row.start, end, bounds.end); end = number(row.end, start, bounds.end); if (start === end) invalid(); return { start, end }; });
};
const covers = (ranges: Range[], bounds: Range) => {
  let cursor = bounds.start;
  for (const range of ranges) { if (Math.abs(range.start - cursor) > .001) return false; cursor = range.end; }
  return Math.abs(cursor - bounds.end) <= .001;
};

export function recommendationJob(value: unknown, id: string, source: FullSource): RecommendationJob {
  const row = object(value), input = recommendationInput(row.input, source.duration), bounds = recommendationRange(input, source.duration);
  const duration = bounds.end - bounds.start, count = Math.ceil(bounds.end / 300) - Math.floor(bounds.start / 300);
  if (row.id !== id || !sameSource(sourceResult(row.source), source)
    || !['queued', 'running', 'cancelling', 'cancelled', 'interrupted', 'failed', 'completed', 'partial', 'paused'].includes(String(row.state))
    || !['queued', 'evidence', 'generating', 'completed'].includes(String(row.phase)) || typeof row.resumeAllowed !== 'boolean') invalid();
  const usage = object(row.usage);
  const failedRanges = ranges(row.failedRanges, bounds).map((range, i) => ({ ...range, code: code(object((row.failedRanges as unknown[])[i]).code) }));
  const result: RecommendationJob = {
    id, source, input, inputHash: row.inputHash === null ? null : sha(row.inputHash),
    transcript: reference(row.transcript), tracking: reference(row.tracking), state: row.state as RecommendationJob['state'], phase: row.phase as RecommendationJob['phase'],
    duration: number(row.duration, source.duration, source.duration), processedSeconds: number(row.processedSeconds, 0, duration),
    chunkSeconds: number(row.chunkSeconds, 300, 300), totalChunks: integer(row.totalChunks, count, count), completedChunks: integer(row.completedChunks, count),
    sourceSha256: row.sourceSha256 === null ? null : sha(row.sourceSha256), candidateCount: integer(row.candidateCount, 10), resultVersion: integer(row.resultVersion, 10000),
    scanRanges: ranges(row.scanRanges, bounds), analyzedRanges: ranges(row.analyzedRanges, bounds), failedRanges,
    usage: { calls: integer(usage.calls, 100000), inputTokens: integer(usage.inputTokens, 1e10), outputTokens: integer(usage.outputTokens, 1e9), reservedUsd: number(usage.reservedUsd, 0, 1e6) },
    resumeAllowed: row.resumeAllowed, error: row.error === null ? null : { code: code(object(row.error).code), message: string(object(row.error).message, 1000) },
    createdAt: date(row.createdAt), updatedAt: date(row.updatedAt),
  };
  if (result.candidateCount > result.input.targetCount || result.resultVersion > 0 && (!result.inputHash || !result.sourceSha256)
    || result.state === 'completed' && (result.completedChunks !== count || Math.abs(result.processedSeconds - duration) > .001 || result.error || !result.sourceSha256 || !result.inputHash
      || result.resultVersion < 1 || result.failedRanges.length || !covers(result.scanRanges, bounds) || !covers(result.analyzedRanges, bounds))) invalid();
  for (const dependency of [result.transcript, result.tracking]) if (dependency && result.sourceSha256 && dependency.sourceSha256 !== result.sourceSha256) invalid();
  return result;
}

export function recommendationResult(value: unknown, job: RecommendationJob, version: number): RecommendationResult {
  const row = object(value);
  if (row.jobId !== job.id || row.inputHash !== job.inputHash || row.sourceSha256 !== job.sourceSha256 || row.resultVersion !== version
    || !Array.isArray(row.candidates) || row.candidates.length > job.input.targetCount || version < 1 || version > job.resultVersion) invalid();
  const ids = new Set<string>(), bounds = recommendationRange(job.input, job.duration);
  const candidates = row.candidates.map(value => {
    const candidate = object(value), id = string(candidate.id, 200), startSeconds = number(candidate.startSeconds, bounds.start, bounds.end), endSeconds = number(candidate.endSeconds, startSeconds, bounds.end);
    if (ids.has(id) || endSeconds - startSeconds < 30 - .001 || endSeconds - startSeconds > 60 + .001
      || !Array.isArray(candidate.evidence) || !candidate.evidence.length || candidate.evidence.length > 20 || !Array.isArray(candidate.warnings) || candidate.warnings.length > 10) invalid();
    ids.add(id);
    const evidenceIds = new Set<string>();
    const evidence = candidate.evidence.map(value => {
      const item = object(value), evidenceId = string(item.id, 200), start = number(item.start, bounds.start, bounds.end), end = number(item.end, start, bounds.end);
      if (evidenceIds.has(evidenceId) || end <= start || start >= endSeconds || end <= startSeconds || !['speech', 'scene', 'sound', 'track'].includes(String(item.kind))) invalid();
      evidenceIds.add(evidenceId);
      return { id: evidenceId, kind: item.kind as Evidence['kind'], start, end, description: string(item.description, 1000) };
    });
    return { id, startSeconds, endSeconds, title: string(candidate.title, 150), summary: string(candidate.summary, 2000), reason: string(candidate.reason, 2000), evidence,
      warnings: candidate.warnings.map(v => string(v, 1000)) };
  });
  const emptyReason = row.emptyReason === null ? null : string(row.emptyReason, 2000);
  if (!candidates.length && !emptyReason) invalid();
  const result: RecommendationResult = { jobId: job.id, inputHash: sha(job.inputHash), sourceSha256: sha(job.sourceSha256), resultVersion: version, candidates, emptyReason };
  if (row.schemaVersion === undefined) {
    if (row.evaluation !== undefined) invalid();
    return result;
  }
  if (row.schemaVersion !== 2) invalid();
  return { ...result, schemaVersion: 2, evaluation: recommendationEvaluation(row.evaluation, candidates, job.input.purpose) };
}

function exactKeys(row: Record<string, unknown>, keys: string[]) {
  if (Object.keys(row).length !== keys.length || Object.keys(row).some(key => !keys.includes(key))) invalid();
}

function recommendationEvaluation(value: unknown, candidates: RecommendedCandidate[], purpose: string): RecommendationEvaluation {
  const row = object(value);
  exactKeys(row, ['policyVersion', 'inputHash', 'purpose', 'state', 'coverage', 'assessments']);
  if (row.policyVersion !== 'purpose-evidence-v1' || row.purpose !== purpose
    || typeof row.state !== 'string' || !['completed', 'partial', 'unevaluated'].includes(row.state) || !Array.isArray(row.assessments)
    || row.assessments.length !== candidates.length) invalid();
  const raw = object(row.coverage);
  exactKeys(raw, ['total', 'evaluated', 'unevaluated', 'duplicates', 'targetLimited', 'pairsConsidered', 'pairsEvaluated', 'truncatedPairs']);
  const coverage = {
    total: integer(raw.total, 600), evaluated: integer(raw.evaluated, 600), unevaluated: integer(raw.unevaluated, 600),
    duplicates: integer(raw.duplicates, 600), targetLimited: integer(raw.targetLimited, 600),
    pairsConsidered: integer(raw.pairsConsidered, 179700), pairsEvaluated: integer(raw.pairsEvaluated, 179700),
    truncatedPairs: raw.truncatedPairs as boolean,
  };
  if (typeof raw.truncatedPairs !== 'boolean' || coverage.evaluated + coverage.unevaluated !== coverage.total
    || coverage.duplicates + coverage.targetLimited + candidates.length !== coverage.total
    || coverage.pairsEvaluated > coverage.pairsConsidered
    || coverage.pairsConsidered > coverage.total * (coverage.total - 1) / 2
    || row.state === 'completed' && (coverage.evaluated !== coverage.total || coverage.pairsEvaluated !== coverage.pairsConsidered || coverage.truncatedPairs)
    || row.state === 'unevaluated' && coverage.evaluated !== 0
    || row.state === 'partial' && coverage.total === 0) invalid();
  const byId = new Map(candidates.map(candidate => [candidate.id, candidate]));
  const seen = new Set<string>(), ranks = new Set<number>();
  const assessments: CandidateAssessment[] = row.assessments.map(value => {
    const item = object(value);
    exactKeys(item, ['candidateId', 'status', 'score', 'rank', 'ratings', 'reason', 'evidenceIds']);
    const candidateId = string(item.candidateId, 200), candidate = byId.get(candidateId);
    if (!candidate || seen.has(candidateId) || typeof item.status !== 'string' || !['evaluated', 'unevaluated'].includes(item.status)
      || !Array.isArray(item.evidenceIds) || item.evidenceIds.length > 20 || new Set(item.evidenceIds).size !== item.evidenceIds.length
      || item.evidenceIds.some(id => !candidate.evidence.some(evidence => evidence.id === id))) invalid();
    seen.add(candidateId);
    const reason = string(item.reason, 2000);
    if (reason.includes('\u007f')) invalid();
    const base = { candidateId, reason, evidenceIds: item.evidenceIds.map(id => string(id, 200)) };
    if (item.status === 'unevaluated') {
      if (item.score !== null || item.rank !== null || item.ratings !== null || base.evidenceIds.length) invalid();
      return { ...base, status: 'unevaluated', score: null, rank: null, ratings: null };
    }
    const rawRatings = object(item.ratings);
    exactKeys(rawRatings, ['purpose', 'evidence', 'clarity']);
    const ratings = { purpose: integer(rawRatings.purpose, 4), evidence: integer(rawRatings.evidence, 4), clarity: integer(rawRatings.clarity, 4) };
    const score = number(item.score, 0, 100), rank = integer(item.rank, coverage.evaluated, 1);
    const expectedScore = Math.round(25 * (.6 * ratings.purpose + .25 * ratings.evidence + .15 * ratings.clarity) * 100) / 100;
    if (!base.evidenceIds.length || Math.abs(score - expectedScore) > .000001 || ranks.has(rank)) invalid();
    ranks.add(rank);
    return { ...base, status: 'evaluated', score, rank, ratings };
  });
  const publicEvaluated = assessments.filter(item => item.status === 'evaluated').length;
  if (publicEvaluated > coverage.evaluated || assessments.length - publicEvaluated > coverage.unevaluated) invalid();
  return { policyVersion: 'purpose-evidence-v1', inputHash: sha(row.inputHash), purpose: string(row.purpose, 1000),
    state: row.state as RecommendationEvaluation['state'], coverage, assessments };
}

export function adoptionSnapshot(candidate: RecommendedCandidate) {
  return { id: candidate.id, title: candidate.title, summary: candidate.summary, start: candidate.startSeconds, end: candidate.endSeconds, reason: candidate.reason,
    evidenceIds: candidate.evidence.map(e => e.id), evidenceKind: candidate.evidence.some(e => e.kind === 'speech') ? 'speech' : candidate.evidence.some(e => e.kind === 'scene' || e.kind === 'track') ? 'scene' : 'sound',
    score: null, evidence: candidate.evidence, warnings: candidate.warnings };
}
