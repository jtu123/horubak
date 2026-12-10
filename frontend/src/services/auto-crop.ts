import { ApiError, request } from './api';
import type { Clip } from '../types';
import { parseCropPlan } from '../auto-crop';
import type { TranscriptExpectation } from './media-render';
export async function fetchCropPlan(projectId: string, clip: Clip, source: { uploadId: string; generation: string }, workspaceVersion: number,
  transcript: TranscriptExpectation, signal: AbortSignal) {
  if (!clip.edit.autoCrop || !Number.isSafeInteger(workspaceVersion) || workspaceVersion < 0) {
    throw new ApiError(409, 'WORKSPACE_NOT_SAVED', '자동 구도 설정을 서버에 저장한 뒤 다시 확인해 주세요.');
  }
  const response = await request<unknown>(`/api/projects/${encodeURIComponent(projectId)}/crop-plan`, { method: 'POST', signal,
    body: JSON.stringify({ workspaceVersion, clipId: clip.id, sourceUploadId: source.uploadId, sourceGeneration: source.generation, edit: clip.edit, transcript }) }, 30000);
  return parseCropPlan(response, clip.edit);
}
