import { ApiError, MP4_RENDER_ENABLED, request, requestBlob } from './api';
import { buildSrt, validClipSpan } from '../lib';
import type { AspectRatio, Clip, EditState, WorkspaceRenderSnapshot } from '../types';
import type { FullSource } from '../full-tracking-model';
import { sceneSelectionIssue } from '../scene-selection';
import { getProjectClips } from '../workspace-model';
import { autoCropEditIssue } from '../auto-crop';

export interface MediaConfig {
  protocol: 'mp4-v1'; enabled: boolean; mode: 'cloud' | 'local'; maxClipSeconds: 60;
  maxOutputBytes: 134217728; processingTimeoutSeconds: 120; totalTimeoutSeconds: 180; layouts: Array<'full' | 'speaker'>;
  wordHighlightVersion?: 1;
  autoCropVersion?: 1;
  informationLayoutVersion?: 1;
  manualCropVersion?: 1;
  assembly?: { version: 1; maxClips: 20; maxSeconds: 1200; maxOutputBytes: 134217728; maxTemporaryBytes: 268435456;
    processingTimeoutSeconds: 900; totalTimeoutSeconds: 960 };
}
export type TranscriptExpectation = { jobId: string; sourceSha256: string } | null;
export interface StyledRenderExpectation { workspaceVersion: number; transcript: TranscriptExpectation; cropPlanFingerprint?: string }
const captionStyleRender = (edit: EditState) => edit.subtitleVisible && (edit.subtitleWordHighlight === true || edit.subtitleHighlightKeywords.length > 0);
export const informationLayout = (edit: EditState) => edit.layout === 'material' || edit.layout === 'split';
export const styledRender = (edit: EditState) => !!edit.autoCrop || informationLayout(edit) || captionStyleRender(edit);
export const supportsAutoCrop = (config: MediaConfig | null) => !!config?.enabled && config.mode === 'cloud' && config.autoCropVersion === 1;
export const supportsInformationLayout = (config: MediaConfig | null) => !!config?.enabled && config.mode === 'cloud' && config.informationLayoutVersion === 1;
export const supportsManualCrop = (config: MediaConfig | null) => !!config?.enabled && config.mode === 'cloud' && config.manualCropVersion === 1;
export const supportsWordHighlight = (config: MediaConfig | null) => !!config?.enabled && config.mode === 'cloud' && config.wordHighlightVersion === 1;
const invalid = () => new ApiError(503, 'MP4_RENDER_NOT_CONNECTED', '출력 서버 연결을 확인하지 못했어요. 자막과 편집 정보는 내려받을 수 있어요.');
export function parseMediaConfig(value: unknown): MediaConfig {
  const v = value as Partial<MediaConfig> | null;
  if (!v || v.protocol !== 'mp4-v1' || typeof v.enabled !== 'boolean' || !['cloud', 'local'].includes(v.mode ?? '')
    || v.maxClipSeconds !== 60 || v.maxOutputBytes !== 134217728 || v.processingTimeoutSeconds !== 120 || v.totalTimeoutSeconds !== 180
    || !Array.isArray(v.layouts) || v.layouts.length !== 2 || !v.layouts.includes('full') || !v.layouts.includes('speaker')) throw invalid();
  if (v.informationLayoutVersion !== undefined && v.informationLayoutVersion !== 1) throw invalid();
  if (v.wordHighlightVersion !== undefined && v.wordHighlightVersion !== 1) throw invalid();
  if (v.autoCropVersion !== undefined && v.autoCropVersion !== 1) throw invalid();
  if (v.manualCropVersion !== undefined && v.manualCropVersion !== 1) throw invalid();
  if (v.assembly !== undefined) {
    const a = v.assembly;
    if (!a || a.version !== 1 || a.maxClips !== 20 || a.maxSeconds !== 1200 || a.maxOutputBytes !== 134217728
      || a.maxTemporaryBytes !== 268435456 || a.processingTimeoutSeconds !== 900 || a.totalTimeoutSeconds !== 960) throw invalid();
  }
  return v as MediaConfig;
}
export async function mediaConfig(signal?: AbortSignal) {
  if (!MP4_RENDER_ENABLED) throw invalid();
  return parseMediaConfig(await request<unknown>('/api/media/config', { signal }));
}
export function renderEditIssue(edit: EditState, config?: MediaConfig | null): string | null {
  if (edit.start < 0 || !validClipSpan(edit.start, edit.end)) return 'MP4 출력은 30~60초 클립을 지원해요.';
  if (informationLayout(edit)) {
    if (!supportsInformationLayout(config ?? null)) return '자료 배치를 지원하는 출력 서버 연결이 필요해요.';
    if (edit.aspectRatio !== '9:16' || !edit.informationAnalysisId) return '현재 클립의 자료 분석을 적용하고 9:16 비율을 선택해 주세요.';
    if (edit.subtitleVisible && edit.subtitlePosition !== 'bottom') return '자료 보존 화면의 자막은 아래쪽 영역에 배치해 주세요.';
  }
  if (edit.autoCrop) {
    const autoIssue = autoCropEditIssue(edit); if (autoIssue) return autoIssue;
    if (!supportsAutoCrop(config ?? null)) return '이 출력 서버는 자동 구도를 지원하지 않아요.';
  }
  if (!edit.autoCrop && (edit.cropX !== 50 || edit.cropY !== 50 || edit.scale !== 1)) {
    if (informationLayout(edit)) return '자료·분할 화면은 위치·확대를 가운데·1배로 둔 뒤 출력해 주세요.';
    if (config?.mode !== 'local' && !supportsManualCrop(config ?? null)) return '이 출력 서버는 위치·확대 조정을 지원하지 않아요. 가운데·1배로 바꾸거나 출력 서버를 업데이트해 주세요.';
  }
  if (captionStyleRender(edit) && !supportsWordHighlight(config ?? null)) return '이 출력 서버는 자막 강조를 지원하지 않아요. 강조 설정을 꺼 주세요.';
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
export function renderPayload(mode: MediaConfig['mode'], clip: Clip, source: { uploadId: string; generation: string } | null, subtitleSrt: string, expectation?: StyledRenderExpectation) {
  const edit = clip.edit;
  if (mode === 'cloud') {
    if (!source) throw new ApiError(409, 'SOURCE_NOT_FOUND', '서버에 보관된 원본을 먼저 확인해 주세요.');
    if (styledRender(edit) && (!expectation || !Number.isSafeInteger(expectation.workspaceVersion) || expectation.workspaceVersion < 0 || expectation.transcript === undefined)) {
      throw new ApiError(409, 'WORKSPACE_NOT_SAVED', '편집 내용을 서버에 저장한 뒤 출력해 주세요.');
    }
    if (edit.autoCrop && !/^[a-f0-9]{64}$/.test(expectation?.cropPlanFingerprint ?? '')) throw new ApiError(409, 'CROP_PLAN_REQUIRED', '미리보기의 자동 구도를 확인한 뒤 출력해 주세요.');
    return { clipId: clip.id, sourceUploadId: source.uploadId, sourceGeneration: source.generation, edit: { ...edit },
      ...(edit.subtitleVisible ? { subtitleSrt } : {}), ...(styledRender(edit) ? { workspaceVersion: expectation!.workspaceVersion, transcript: expectation!.transcript } : {}),
      ...(edit.autoCrop ? { cropPlanFingerprint: expectation!.cropPlanFingerprint } : {}) };
  }
  return { startSeconds: edit.start, endSeconds: edit.end, aspectRatio: edit.aspectRatio, subtitleSrt: edit.subtitleVisible ? subtitleSrt : '', subtitleVisible: edit.subtitleVisible,
    subtitleSize: edit.subtitleSize, subtitleColor: edit.subtitleColor, subtitlePosition: edit.subtitlePosition, subtitleBold: edit.subtitleBold,
    subtitleHighlightColor: edit.subtitleHighlightColor, subtitleHighlightKeywords: edit.subtitleHighlightKeywords,
    cropX: edit.cropX, cropY: edit.cropY, scale: edit.scale, layout: edit.layout,
    ...(expectation ? { clipId: clip.id, workspaceVersion: expectation.workspaceVersion } : {}) };
}
export async function renderVideo(projectId: string, config: MediaConfig, clip: Clip, source: { uploadId: string; generation: string } | null, subtitleSrt: string, signal: AbortSignal, expectation?: StyledRenderExpectation) {
  if (!MP4_RENDER_ENABLED || !config.enabled) throw invalid();
  const issue = renderEditIssue(clip.edit, config); if (issue) throw new ApiError(400, 'UNSUPPORTED_RENDER_EDIT', issue);
  if (clip.edit.subtitleVisible && clip.edit.subtitleWordHighlight === true && !expectation?.transcript) throw new ApiError(422, 'TRANSCRIPT_REQUIRED', '말하는 어절 강조는 완료된 서버 전사가 필요해요.');
  return requestBlob(`/api/projects/${encodeURIComponent(projectId)}/render`, { method: 'POST', body: JSON.stringify(renderPayload(config.mode, clip, source, subtitleSrt, expectation)), signal }, config.totalTimeoutSeconds * 1000,
    { maxBytes: config.maxOutputBytes, protocol: config.mode === 'cloud' ? config.protocol : undefined });
}

export function assemblyPayload(snapshot: WorkspaceRenderSnapshot, source: FullSource, aspectRatio: AspectRatio, transcript: TranscriptExpectation) {
  const issue = sceneSelectionIssue(snapshot.project, source);
  if (issue) throw new ApiError(409, 'INVALID_SCENE_SELECTION', issue);
  const selection = snapshot.project.sceneSelection!;
  return { workspaceVersion: snapshot.version, sourceUploadId: selection.source.uploadId, sourceGeneration: selection.source.generation,
    clipIds: [...selection.clipIds], aspectRatio, transcript };
}
export async function renderAssembly(config: MediaConfig, snapshot: WorkspaceRenderSnapshot, source: FullSource, aspectRatio: AspectRatio,
  transcript: TranscriptExpectation, signal: AbortSignal) {
  if (!MP4_RENDER_ENABLED || !config.enabled || config.mode !== 'cloud' || !config.assembly) throw invalid();
  const payload = assemblyPayload(snapshot, source, aspectRatio, transcript);
  const clips = getProjectClips(snapshot.project).filter(clip => payload.clipIds.includes(clip.id));
  for (const clip of clips) {
    if (clip.edit.autoCrop) throw new ApiError(422, 'UNSUPPORTED_RENDER_EDIT', '자동 구도 클립은 단일 MP4로 출력해 주세요. 합본에서는 자동 구도를 지원하지 않아요.');
    const issue = renderEditIssue(clip.edit, config); if (issue) throw new ApiError(400, 'UNSUPPORTED_RENDER_EDIT', issue);
  }
  if (clips.some(clip => clip.edit.subtitleVisible && clip.edit.subtitleWordHighlight === true) && !transcript) {
    throw new ApiError(422, 'TRANSCRIPT_REQUIRED', '말하는 어절 강조는 완료된 서버 전사가 필요해요.');
  }
  return requestBlob(`/api/projects/${encodeURIComponent(snapshot.project.id)}/render-assembly`,
    { method: 'POST', body: JSON.stringify(payload), signal }, config.assembly.totalTimeoutSeconds * 1000,
    { maxBytes: config.assembly.maxOutputBytes, protocol: config.protocol });
}
