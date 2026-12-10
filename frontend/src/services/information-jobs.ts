import { request } from './api';
import { parseInformationAnalysis } from '../information-layout';
import type { InformationAnalysis } from '../information-layout';
import type { FullSource } from '../full-tracking-model';

export interface InformationFullConfig {
  enabled: boolean; protocol: 'information-full-v1'; chunkSeconds: 60; sampleFps: 2;
  maxSourceSeconds: 36000; maxSourceBytes: 4294967296;
}
export interface InformationFullJob {
  version: 1; id: string; sourceUploadId: string; sourceGeneration: string; policyVersion: string;
  duration: number; chunkSeconds: 60; sampleFps: 2; totalChunks: number; completedChunks: number;
  processedSeconds: number; regionCount: number;
  state: 'queued' | 'running' | 'cancelling' | 'cancelled' | 'interrupted' | 'failed' | 'completed';
  error: { code: string; message: string } | null; createdAt: string; updatedAt: string;
}
export interface InformationFullWindow { job: InformationFullJob; result: InformationAnalysis | null; digest: string | null }
const invalid = () => new Error('전체 자료 분석 응답을 확인하지 못했어요.');
const record = (value: unknown): Record<string, unknown> => {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw invalid();
  return value as Record<string, unknown>;
};
function text(value: unknown, maximum = 128): string {
  if (typeof value !== 'string' || !value || value.length > maximum) throw invalid();
  return value;
}
function number(value: unknown): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) throw invalid();
  return value;
}
const integer = (value: unknown, maximum: number) => {
  const parsed = number(value);
  if (!Number.isSafeInteger(parsed) || parsed < 0 || parsed > maximum) throw invalid();
  return parsed;
};
export function parseInformationFullConfig(value: unknown): InformationFullConfig {
  const row = record(value);
  if (typeof row.enabled !== 'boolean' || row.protocol !== 'information-full-v1' || row.chunkSeconds !== 60 || row.sampleFps !== 2
    || row.maxSourceSeconds !== 36000 || row.maxSourceBytes !== 4294967296) throw invalid();
  return { enabled: row.enabled, protocol: 'information-full-v1', chunkSeconds: 60, sampleFps: 2, maxSourceSeconds: 36000, maxSourceBytes: 4294967296 };
}
export function parseInformationFullJob(value: unknown): InformationFullJob {
  const row = record(value), duration = number(row.duration);
  const totalChunks = integer(row.totalChunks, 600), completedChunks = integer(row.completedChunks, totalChunks);
  const processedSeconds = number(row.processedSeconds), regionCount = integer(row.regionCount, completedChunks * 120);
  if (row.version !== 1 || row.chunkSeconds !== 60 || row.sampleFps !== 2 || duration <= 0 || duration > 36000
    || totalChunks !== Math.ceil(duration / 60) || processedSeconds !== Math.min(duration, completedChunks * 60)
    || !['queued', 'running', 'cancelling', 'cancelled', 'interrupted', 'failed', 'completed'].includes(String(row.state))
    || row.state === 'completed' && completedChunks !== totalChunks) throw invalid();
  const createdAt = text(row.createdAt, 64), updatedAt = text(row.updatedAt, 64);
  if (!Number.isFinite(Date.parse(createdAt)) || !Number.isFinite(Date.parse(updatedAt)) || Date.parse(updatedAt) < Date.parse(createdAt)) throw invalid();
  const error = row.error === null ? null : record(row.error);
  return { version: 1, id: text(row.id), sourceUploadId: text(row.sourceUploadId), sourceGeneration: text(row.sourceGeneration), policyVersion: text(row.policyVersion),
    duration, chunkSeconds: 60, sampleFps: 2, totalChunks, completedChunks, processedSeconds, regionCount,
    state: row.state as InformationFullJob['state'], error: error ? { code: text(error.code), message: text(error.message, 2000) } : null, createdAt, updatedAt };
}
export function parseInformationFullWindow(value: unknown, start: number): InformationFullWindow {
  const row = record(value), job = parseInformationFullJob(row.job);
  if (!Number.isFinite(start) || start < 0 || start >= job.duration) throw invalid();
  const from = Math.floor(start / 60) * 60, end = Math.min(from + 60, job.duration);
  if (row.result === null) {
    if (row.digest !== null || end <= job.processedSeconds) throw invalid();
    return { job, result: null, digest: null };
  }
  const result = parseInformationAnalysis(row.result, 'window'), digest = text(row.digest, 64);
  if (!/^[a-f0-9]{64}$/.test(digest) || result.state !== 'completed' || result.sourceUploadId !== job.sourceUploadId
    || result.sourceGeneration !== job.sourceGeneration || result.startSeconds !== from || result.endSeconds !== end
    || end > job.processedSeconds || result.failedRanges.length || result.coverage.length !== 1
    || result.coverage[0].start !== from || result.coverage[0].end !== end) throw invalid();
  return { job, result, digest };
}
export function requireInformationJobSource(job: InformationFullJob, source: FullSource) {
  if (job.sourceUploadId !== source.uploadId || job.sourceGeneration !== source.generation || job.duration !== source.duration) {
    throw new Error('자료 분석의 원본이 바뀌었어요. 현재 원본을 다시 확인해 주세요.');
  }
}
export const activeInformationJob = (job: InformationFullJob | null) => !!job && ['queued', 'running', 'cancelling'].includes(job.state);
export const resumableInformationJob = (job: InformationFullJob | null) => !!job && ['cancelled', 'interrupted', 'failed'].includes(job.state);
const prefix = (projectId: string) => '/api/information/projects/' + encodeURIComponent(projectId) + '/jobs';
const jobPath = (projectId: string, jobId: string) => prefix(projectId) + '/' + encodeURIComponent(jobId);
const mutation = (signal?: AbortSignal) => ({ method: 'POST', body: '{}', signal });
function matchingJob(value: unknown, id: string) {
  const job = parseInformationFullJob(record(value).job); if (job.id !== id) throw invalid(); return job;
}
export const informationJobsApi = {
  config: async (projectId: string, signal?: AbortSignal) => parseInformationFullConfig(await request<unknown>(prefix(projectId) + '/config', { signal })),
  latest: async (projectId: string, signal?: AbortSignal) => {
    const row = record(await request<unknown>(prefix(projectId) + '/latest', { signal }));
    return row.job === null ? null : parseInformationFullJob(row.job);
  },
  create: async (projectId: string, signal?: AbortSignal) => parseInformationFullJob(record(await request<unknown>(prefix(projectId), mutation(signal), 90000)).job),
  status: async (projectId: string, id: string, signal?: AbortSignal) => matchingJob(await request<unknown>(jobPath(projectId, id), { signal }), id),
  cancel: async (projectId: string, id: string, signal?: AbortSignal) => matchingJob(await request<unknown>(jobPath(projectId, id) + '/cancel', mutation(signal), 90000), id),
  resume: async (projectId: string, id: string, signal?: AbortSignal) => matchingJob(await request<unknown>(jobPath(projectId, id) + '/resume', mutation(signal), 90000), id),
  window: async (projectId: string, id: string, start: number, signal?: AbortSignal) => {
    const value = parseInformationFullWindow(await request<unknown>(jobPath(projectId, id) + '/window?start=' + encodeURIComponent(start), { signal }), start);
    if (value.job.id !== id) throw invalid(); return value;
  },
};
