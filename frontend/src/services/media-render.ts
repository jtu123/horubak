import { ApiError, MP4_RENDER_ENABLED, request, requestBlob } from './api';
import { buildSrt, validClipSpan } from '../lib';
import type { Clip, EditState } from '../types';

export interface MediaConfig {
  protocol: 'mp4-v1'; enabled: boolean; mode: 'cloud' | 'local'; maxClipSeconds: 60;
  maxOutputBytes: 134217728; processingTimeoutSeconds: 120; totalTimeoutSeconds: 180; layouts: Array<'full' | 'speaker'>;
}
const invalid = () => new ApiError(503, 'MP4_RENDER_NOT_CONNECTED', '출력 서버 연결을 확인하지 못했어요. 자막과 편집 정보는 내려받을 수 있어요.');
export function parseMediaConfig(value: unknown): MediaConfig {
  const v = value as Partial<MediaConfig> | null;
  if (!v || v.protocol !== 'mp4-v1' || typeof v.enabled !== 'boolean' || !['cloud', 'local'].includes(v.mode ?? '')
    || v.maxClipSeconds !== 60 || v.maxOutputBytes !== 134217728 || v.processingTimeoutSeconds !== 120 || v.totalTimeoutSeconds !== 180
    || !Array.isArray(v.layouts) || v.layouts.length !== 2 || !v.layouts.includes('full') || !v.layouts.includes('speaker')) throw invalid();
  return v as MediaConfig;
}
export async function mediaConfig(signal?: AbortSignal) {
  if (!MP4_RENDER_ENABLED) throw invalid();
  return parseMediaConfig(await request<unknown>('/api/media/config', { signal }));
}
export function renderEditIssue(edit: EditState): string | null {
  if (edit.start < 0 || !validClipSpan(edit.start, edit.end)) return 'MP4 출력은 30~60초 클립을 지원해요.';
  if (!['full', 'speaker'].includes(edit.layout)) return '자료·분할 화면 출력은 준비 중이에요. 원본 전체 또는 피사체 중심을 선택해 주세요.';
  if (edit.cropX !== 50 || edit.cropY !== 50 || edit.scale !== 1) return 'MP4 출력은 중앙 위치·확대 1배를 지원해요. 편집 화면에서 조정해 주세요.';
  if (edit.subtitleVisible && edit.subtitleHighlightKeywords.length) return '강조 단어를 사용한 MP4 출력은 준비 중이에요. 강조 단어를 지워 주세요.';
  return null;
}
export function renderSubtitle(edit: EditState, transcript: { content: string; available: boolean; loading: boolean; hasTranscript?: boolean; error?: string | null }) {
  if (!edit.subtitleVisible) return { mode: 'off' as const, content: '', issue: null };
  if (transcript.loading) return { mode: 'transcript' as const, content: '', issue: '자막을 확인하는 중이에요.' };
  if (transcript.error) return { mode: 'transcript' as const, content: '', issue: transcript.error };
  if (transcript.hasTranscript) return { mode: 'transcript' as const, content: transcript.content, issue: transcript.available ? null : '선택 구간의 저장 전사 자막을 확인해 주세요.' };
  const content = edit.subtitle.trim() ? buildSrt([{ id: 'manual', start: edit.start, end: edit.end, text: edit.subtitle, speaker: '' }], edit) : '';
  return { mode: 'manual' as const, content, issue: content ? null : '저장한 자막 문구가 없어요. 자막을 입력하거나 자막을 꺼 주세요.' };
}
export function renderPayload(mode: MediaConfig['mode'], clip: Clip, source: { uploadId: string; generation: string } | null, subtitleSrt: string) {
  const edit = clip.edit;
  if (mode === 'cloud') {
    if (!source) throw new ApiError(409, 'SOURCE_NOT_FOUND', '서버에 보관된 원본을 먼저 확인해 주세요.');
    return { clipId: clip.id, sourceUploadId: source.uploadId, sourceGeneration: source.generation, edit: { ...edit }, ...(edit.subtitleVisible ? { subtitleSrt } : {}) };
  }
  return { startSeconds: edit.start, endSeconds: edit.end, aspectRatio: edit.aspectRatio, subtitleSrt: edit.subtitleVisible ? subtitleSrt : '', subtitleVisible: edit.subtitleVisible,
    subtitleSize: edit.subtitleSize, subtitleColor: edit.subtitleColor, subtitlePosition: edit.subtitlePosition, subtitleBold: edit.subtitleBold,
    subtitleHighlightColor: edit.subtitleHighlightColor, subtitleHighlightKeywords: edit.subtitleHighlightKeywords,
    cropX: edit.cropX, cropY: edit.cropY, scale: edit.scale, layout: edit.layout };
}
export async function renderVideo(projectId: string, config: MediaConfig, clip: Clip, source: { uploadId: string; generation: string } | null, subtitleSrt: string, signal: AbortSignal) {
  if (!MP4_RENDER_ENABLED || !config.enabled) throw invalid();
  const issue = renderEditIssue(clip.edit); if (issue) throw new ApiError(400, 'UNSUPPORTED_RENDER_EDIT', issue);
  return requestBlob(`/api/projects/${encodeURIComponent(projectId)}/render`, { method: 'POST', body: JSON.stringify(renderPayload(config.mode, clip, source, subtitleSrt)), signal }, config.totalTimeoutSeconds * 1000,
    { maxBytes: config.maxOutputBytes, protocol: config.mode === 'cloud' ? config.protocol : undefined });
}
