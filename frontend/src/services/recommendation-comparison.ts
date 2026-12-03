import { ApiError, request } from './api';
import { parseRecommendationJob } from './recommendations';
import type { RecommendationJob, RecommendationResult } from './recommendations';

export interface ComparisonReference { jobId: string; resultVersion: number }
export interface RecommendationComparison { sourceUploadId: string | null; version: number; groups: ComparisonReference[] }

function invalid(): never { throw new ApiError(502, 'INVALID_COMPARISON_RESPONSE', '저장한 후보 그룹을 확인하지 못했어요. 다시 불러와 주세요.'); }
const object = (value: unknown): Record<string, unknown> => value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : invalid();
const identity = (value: unknown): value is string => typeof value === 'string' && value.length > 0 && value.length <= 200 && !/[\u0000-\u001f\u007f]/u.test(value);

export const comparisonReferenceKey = (value: ComparisonReference) => value.jobId + ':' + value.resultVersion;
export function parseRecommendationComparison(value: unknown): RecommendationComparison {
  const row = object(value);
  if (row.sourceUploadId !== null && !identity(row.sourceUploadId) || !Number.isSafeInteger(row.version) || (row.version as number) < 0
    || !Array.isArray(row.groups) || row.groups.length > 2) invalid();
  const groups = row.groups.map(raw => {
    const group = object(raw);
    if (!identity(group.jobId) || !Number.isSafeInteger(group.resultVersion) || (group.resultVersion as number) < 1 || (group.resultVersion as number) > 10000) invalid();
    return { jobId: group.jobId, resultVersion: group.resultVersion as number };
  });
  if (new Set(groups.map(comparisonReferenceKey)).size !== groups.length || row.sourceUploadId === null && groups.length) invalid();
  return { sourceUploadId: row.sourceUploadId as string | null, version: row.version as number, groups };
}

export function fillComparisonSlot(groups: ComparisonReference[], next: ComparisonReference) {
  return groups.length >= 2 || groups.some(group => group.jobId === next.jobId) ? groups : [...groups, next];
}

export function automaticComparisonGroups(comparison: RecommendationComparison, job: RecommendationJob, result: RecommendationResult) {
  const eligible = job.id === result.jobId && result.resultVersion > 0 && result.resultVersion === job.resultVersion
    && (job.state === 'completed' || job.state === 'partial' && result.candidates.length > 0);
  return eligible ? fillComparisonSlot(comparison.groups, { jobId: job.id, resultVersion: result.resultVersion }) : comparison.groups;
}

const prefix = (project: string) => '/api/recommendations/projects/' + encodeURIComponent(project);
export const recommendationComparisonApi = {
  history: async (project: string, signal?: AbortSignal) => {
    const row = object(await request<unknown>(prefix(project) + '/jobs/history', { signal }));
    if (!Array.isArray(row.jobs) || row.jobs.length > 100) invalid();
    const jobs = row.jobs.map(parseRecommendationJob);
    if (jobs.some(job => job.resultVersion < 1) || new Set(jobs.map(job => job.id)).size !== jobs.length) invalid();
    return jobs;
  },
  get: async (project: string, signal?: AbortSignal) => parseRecommendationComparison(await request<unknown>(prefix(project) + '/comparison', { signal })),
  save: async (project: string, value: RecommendationComparison, signal?: AbortSignal) => parseRecommendationComparison(
    await request<unknown>(prefix(project) + '/comparison', { method: 'PUT', body: JSON.stringify(value), signal })),
};
