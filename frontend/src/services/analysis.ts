import { ApiError, request } from './api';
import type { EditState, TranscriptWord } from '../types';

export interface SavedTranscriptSegment {
  id: string | number;
  segmentIndex: number;
  startSeconds: number;
  endSeconds: number;
  text: string;
  words?: TranscriptWord[];
}
export interface ContextResult {
  status: 'keep' | 'expand' | 'review';
  reason: string;
  originalStartSeconds: number;
  originalEndSeconds: number;
  suggestion: { startSeconds: number; endSeconds: number; durationSeconds: number } | null;
}
export interface ContextTranscriptIdentity { expectedJobId: string; expectedSourceSha256: string }
export interface NaturalEditCommand { target: 'subtitle' | 'video' | 'canvas' | 'clip'; property: 'position' | 'size' | 'aspectRatio' | 'range'; value: string; summary: string; needsConfirmation: boolean; clarification?: string | null; startSeconds?: number | null; endSeconds?: number | null }
export interface NaturalEditCurrent extends Pick<EditState, 'subtitlePosition' | 'subtitleSize' | 'aspectRatio' | 'start' | 'end'> { sourceDuration?: number }
const invalid = () => new ApiError(502, 'INVALID_ANALYSIS_RESPONSE', '분석 결과의 형식을 확인하지 못했어요. 다시 요청해 주세요.');
const finite = (value: unknown): value is number => typeof value === 'number' && Number.isFinite(value);

function contextResult(value: unknown, start: number, end: number, duration: number): ContextResult {
  if (!value || typeof value !== 'object') throw invalid();
  const result = value as ContextResult;
  if (!['keep', 'expand', 'review'].includes(result.status) || typeof result.reason !== 'string' || !result.reason.trim() || result.reason.length > 10000
    || result.originalStartSeconds !== start || result.originalEndSeconds !== end) throw invalid();
  if (result.suggestion !== null) {
    const suggestion = result.suggestion;
    if (!suggestion || !finite(suggestion.startSeconds) || !finite(suggestion.endSeconds) || !finite(suggestion.durationSeconds)
      || suggestion.startSeconds < 0 || suggestion.endSeconds > duration || suggestion.startSeconds > start || suggestion.endSeconds < end
      || suggestion.endSeconds - suggestion.startSeconds < 30 || suggestion.endSeconds - suggestion.startSeconds > 60
      || Math.abs(suggestion.durationSeconds - (suggestion.endSeconds - suggestion.startSeconds)) > .01 || result.status !== 'expand') throw invalid();
  } else if (result.status === 'expand') throw invalid();
  return result;
}

export const analysisApi = {
  interpretEdit: (instruction: string, current: NaturalEditCurrent, signal?: AbortSignal) => {
    const { subtitlePosition, subtitleSize, aspectRatio, start, end, sourceDuration } = current;
    return request<NaturalEditCommand>('/api/edit/interpret', { method: 'POST', body: JSON.stringify({ instruction,
      current: { subtitlePosition, subtitleSize, aspectRatio, start, end, ...(finite(sourceDuration) && sourceDuration > 0 ? { sourceDuration } : {}) } }), signal }, 120000);
  },
  context: async (projectId: string, start: number, end: number, duration: number, signal?: AbortSignal, expected?: ContextTranscriptIdentity) => {
    const query = new URLSearchParams({ start: String(start), end: String(end) });
    return contextResult(await request<unknown>(`/api/transcripts/projects/${encodeURIComponent(projectId)}/context-check?${query}`, { method: 'POST', body: JSON.stringify(expected ?? {}), signal }, 120000), start, end, duration);
  },
};
