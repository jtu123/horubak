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
  /** 출력 서버가 백그라운드 출력 작업(진행률·취소·결과 보관)을 지원한다. */
  renderJobVersion?: 1;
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
export const supportsRenderJobs = (config: MediaConfig | null) => !!config?.enabled && config.mode === 'cloud' && config.renderJobVersion === 1;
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
  if (v.renderJobVersion !== undefined && v.renderJobVersion !== 1) throw invalid();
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
export async function renderVideo(projectId: string, config: MediaConfig, clip: Clip, source: { uploadId: string; generation: string } | null, subtitleSrt: string, signal: AbortSignal, expectation?: StyledRenderExpectation,
  onProgress?: (job: RenderJob) => void) {
  if (!MP4_RENDER_ENABLED || !config.enabled) throw invalid();
  const issue = renderEditIssue(clip.edit, config); if (issue) throw new ApiError(400, 'UNSUPPORTED_RENDER_EDIT', issue);
  if (clip.edit.subtitleVisible && clip.edit.subtitleWordHighlight === true && !expectation?.transcript) throw new ApiError(422, 'TRANSCRIPT_REQUIRED', '말하는 어절 강조는 완료된 서버 전사가 필요해요.');
  if (supportsRenderJobs(config)) {
    return (await runRenderJob(projectId, { kind: 'single', ...renderPayload(config.mode, clip, source, subtitleSrt, expectation) }, signal, config.maxOutputBytes, onProgress)).blob;
  }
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
  transcript: TranscriptExpectation, signal: AbortSignal, onProgress?: (job: RenderJob) => void) {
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
  if (supportsRenderJobs(config)) {
    return (await runRenderJob(snapshot.project.id, { kind: 'assembly', ...payload }, signal, config.assembly.maxOutputBytes, onProgress)).blob;
  }
  return requestBlob(`/api/projects/${encodeURIComponent(snapshot.project.id)}/render-assembly`,
    { method: 'POST', body: JSON.stringify(payload), signal }, config.assembly.totalTimeoutSeconds * 1000,
    { maxBytes: config.assembly.maxOutputBytes, protocol: config.protocol });
}

// ---- 백그라운드 출력 작업 -------------------------------------------------------------

export type RenderJobState = 'queued' | 'running' | 'completed' | 'failed' | 'cancelled';
export interface RenderJob {
  id: string; kind: 'single' | 'assembly'; clipId: string | null; displayName: string; state: RenderJobState;
  stage: 'queued' | 'encoding' | 'storing' | 'completed' | 'failed' | 'cancelled'; progress: number;
  error: { code: string; message: string } | null; resultId: string | null; downloadUrl: string | null;
  createdAt: string; updatedAt: string; finishedAt: string | null;
  /** 상태 조회가 잠시 실패했을 때의 이유. 작업은 계속 진행 중일 수 있다. */
  warning?: { code: string; message: string };
}
/** 사용자가 직접 누른 취소. 이 이유로 멈출 때만 서버 작업도 취소한다(창을 닫거나 편집이 바뀌면 작업은 계속된다). */
export const USER_CANCEL = 'render-cancelled-by-user';
const POLL_MS = 1500;
const MAX_WAIT_MS = 30 * 60 * 1000;
export const activeRenderJob = (job: Pick<RenderJob, 'state'>) => job.state === 'queued' || job.state === 'running';

const jobsPath = (projectId: string) => `/api/projects/${encodeURIComponent(projectId)}/render-jobs`;
export const renderJobsApi = {
  create: (projectId: string, body: unknown, signal?: AbortSignal) => request<{ job: RenderJob; reused: boolean }>(jobsPath(projectId), { method: 'POST', body: JSON.stringify(body), signal }, 90_000),
  status: (projectId: string, jobId: string, signal?: AbortSignal) => request<{ job: RenderJob }>(`${jobsPath(projectId)}/${encodeURIComponent(jobId)}`, { signal }, 20_000),
  cancel: (projectId: string, jobId: string) => request<{ job: RenderJob }>(`${jobsPath(projectId)}/${encodeURIComponent(jobId)}/cancel`, { method: 'POST' }, 20_000),
  list: (projectId: string, signal?: AbortSignal) => request<{ jobs: RenderJob[] }>(jobsPath(projectId), { signal }, 20_000),
};

/** 진행 창과 결과 화면에 보여줄 단계 문구. */
export function renderJobMessage(job: Pick<RenderJob, 'state' | 'stage' | 'progress' | 'error'>) {
  if (job.state === 'failed') return job.error?.message || '영상 출력에 실패했어요.';
  if (job.state === 'cancelled') return 'MP4 출력을 취소했어요';
  if (job.state === 'completed') return '출력 완료';
  if (job.stage === 'storing') return '결과 영상 저장 중…';
  if (job.state === 'running') return `영상 인코딩 중… ${Math.round(job.progress * 100)}%`;
  return '출력 대기 중… 앞선 출력이 끝나면 시작해요';
}

function wait(ms: number, signal: AbortSignal) {
  return new Promise<void>((resolve, reject) => {
    signal.throwIfAborted();
    const timer = setTimeout(() => { signal.removeEventListener('abort', stop); resolve(); }, ms);
    const stop = () => { clearTimeout(timer); reject(signal.reason); };
    signal.addEventListener('abort', stop, { once: true });
  });
}

/** 작업을 만들고 끝날 때까지 진행 상태를 알린 뒤 결과 영상을 받는다. */
export async function runRenderJob(projectId: string, body: Record<string, unknown>, signal: AbortSignal, maxBytes: number, onProgress?: (job: RenderJob) => void) {
  let job = (await renderJobsApi.create(projectId, body, signal)).job;
  onProgress?.(job);
  const cancelOnUserRequest = () => { if (signal.reason === USER_CANCEL && activeRenderJob(job)) void renderJobsApi.cancel(projectId, job.id).catch(() => undefined); };
  signal.addEventListener('abort', cancelOnUserRequest, { once: true });
  try {
    const deadline = Date.now() + MAX_WAIT_MS;
    while (activeRenderJob(job)) {
      if (Date.now() > deadline) throw new ApiError(504, 'MEDIA_RENDER_TIMEOUT', '출력이 오래 걸리고 있어요. 결과 화면의 출력 기록에서 나중에 확인해 주세요.');
      await wait(POLL_MS, signal);
      job = (await renderJobsApi.status(projectId, job.id, signal)).job;
      onProgress?.(job);
    }
    if (job.state === 'failed') throw new ApiError(422, job.error?.code ?? 'MEDIA_RENDER_FAILED', job.error?.message || '영상 출력에 실패했어요. 결과 화면의 출력 기록에서 원인을 확인해 주세요.');
    if (job.state === 'cancelled') throw new ApiError(409, 'RENDER_CANCELLED', 'MP4 출력이 취소됐어요.');
    if (!job.downloadUrl) throw new ApiError(410, 'RENDER_OUTPUT_UNAVAILABLE', '결과 파일이 정리되어 받을 수 없어요. 다시 출력해 주세요.');
    const blob = await requestBlob(job.downloadUrl, { signal }, 10 * 60 * 1000, { maxBytes });
    return { blob, job };
  } finally { signal.removeEventListener('abort', cancelOnUserRequest); }
}
