import { createHash } from 'node:crypto';
import { resolveInformation } from './information.js';
import { ownedProject, revision, type ProjectSource } from './analysis.js';
import type { Database } from './database-contract.js';
import { sameSource, sourceResult } from './full-tracking-contract.js';
import { transcriptionJob, type FullTranscriptionJob } from './full-transcription-contract.js';
import { record, renderEdit } from './media-render-contract.js';
import { validateRecommendationClips } from './recommendations.js';
import { validateSceneSelection } from './scene-selection.js';
import { HttpError } from './security.js';

export const renderChanged = () => new HttpError(409, 'RENDER_INPUT_CHANGED', '저장된 작업 또는 원본·전사가 변경됐어요. 다시 불러온 뒤 출력해 주세요.');
const invalid = () => new HttpError(422, 'MEDIA_RENDER_INVALID', '출력할 장면과 저장된 자막 설정을 확인해 주세요.');
export function semanticHash(value: unknown): string {
  const canonical = (item: unknown): unknown => Array.isArray(item) ? item.map(canonical)
    : item && typeof item === 'object' ? Object.fromEntries(Object.entries(item).sort(([a], [b]) => a.localeCompare(b)).map(([key, v]) => [key, canonical(v)])) : item;
  return createHash('sha256').update(JSON.stringify(canonical(value))).digest('hex');
}
export type RenderMode = 'base' | 'styled' | 'assembly';
type SavedClip = { id: string; edit: unknown; recommendationRef?: unknown; recommendationCandidate?: unknown };

/** The client only supplies expectations; executable edits and source paths come from storage. */
export function renderSnapshot(db: Database, ownerId: string, projectId: string, input: Record<string, unknown>, mode: RenderMode) {
  const project = ownedProject(db, ownerId, projectId) as ProjectSource & { clips?: SavedClip[]; sceneSelection?: unknown };
  const sourceRevision = revision(project);
  const workspaceVersion = db.prepare('SELECT workspace_version FROM users WHERE id=?').get(ownerId)?.workspace_version;
  if (mode !== 'base' && (!Number.isSafeInteger(input.workspaceVersion) || input.workspaceVersion !== workspaceVersion)) throw renderChanged();
  const row = db.prepare('SELECT source_json FROM tracking_source_uploads WHERE owner_id=? AND project_id=? AND source_revision=? AND source_json IS NOT NULL ORDER BY created_at DESC,rowid DESC LIMIT 1')
    .get(ownerId, projectId, sourceRevision);
  if (!row) throw new HttpError(409, 'SOURCE_UPLOAD_REQUIRED', '원본 보관이 완료된 뒤 출력해 주세요.');
  const source = sourceResult(JSON.parse(String(row.source_json)));
  if (source.objectKey !== `originals/${ownerId}/${projectId}/${source.uploadId}` || source.uploadId !== input.sourceUploadId || source.generation !== input.sourceGeneration) throw renderChanged();
  let ids: string[];
  let aspectRatio: string | undefined;
  if (mode === 'assembly') {
    const selection = validateSceneSelection(project.sceneSelection, project as unknown as Record<string, unknown>);
    const { uploadId, generation, checksum, size, duration } = source;
    if (semanticHash(selection.source) !== semanticHash({ uploadId, generation, checksum, size, duration })
      || semanticHash(selection.clipIds) !== semanticHash(input.clipIds)) throw renderChanged();
    ids = selection.clipIds;
    if (typeof input.aspectRatio !== 'string' || !['9:16', '16:9', '1:1', '4:5'].includes(input.aspectRatio)) throw invalid();
    aspectRatio = input.aspectRatio;
  } else {
    if (typeof input.clipId !== 'string') throw invalid();
    ids = [input.clipId];
  }
  const clips = ids.map(id => {
    const matches = project.clips?.filter(clip => clip.id === id) ?? [];
    if (matches.length !== 1) throw new HttpError(404, 'NOT_FOUND', '프로젝트 또는 클립을 찾을 수 없습니다.');
    const clip = matches[0]!;
    const edit = renderEdit(clip.edit, project.duration, mode !== 'base');
    if (mode === 'assembly' && edit.autoCrop) throw new HttpError(422,'UNSUPPORTED_RENDER_EDIT','자동 구도 클립은 개별 MP4로 출력해 주세요.');
    if (edit.endSeconds > source.duration) throw invalid();
    if (mode !== 'assembly' && semanticHash(edit) !== semanticHash(renderEdit(input.edit, project.duration, mode !== 'base'))) throw renderChanged();
    if (clip.recommendationRef !== undefined && record(clip.recommendationRef).sourceUploadId !== source.uploadId) throw renderChanged();
    const informationAnalysis = ['material','split'].includes(edit.layout) ? resolveInformation(db, ownerId, projectId, id, source, edit.startSeconds, edit.endSeconds, edit.informationAnalysisId) : undefined;
    if (mode === 'assembly' && informationAnalysis) throw new HttpError(422, 'UNSUPPORTED_RENDER_CAPABILITY', '자료·분할 화면은 단일 클립 출력으로 이용해 주세요.');
    return { clipId: id, edit, ...(informationAnalysis ? { informationAnalysis } : {}), ...(clip.recommendationRef !== undefined ? { recommendationRef: clip.recommendationRef, recommendationCandidate: clip.recommendationCandidate } : {}) };
  });
  if (mode !== 'base') validateRecommendationClips(db, ownerId, projectId, { clips: clips.map(clip => ({ ...clip, id: clip.clipId })) });
  // Each validated clip is at most 60 seconds, so 20 clips also bounds the
  // exact total at 1200 seconds without binary floating-point summation.
  if (mode === 'assembly' && (!clips.length || clips.length > 20)) throw invalid();
  let transcript: FullTranscriptionJob | null = null;
  if (mode !== 'base') {
    if (input.transcript !== null && (input.transcript === undefined || typeof input.transcript !== 'object' || Array.isArray(input.transcript))) throw invalid();
    if (clips.some(clip => clip.edit.subtitleVisible)) {
      const latest = db.prepare('SELECT * FROM transcript_full_jobs WHERE owner_id=? AND project_id=? ORDER BY created_at DESC,rowid DESC LIMIT 1').get(ownerId, projectId);
      if (input.transcript === null) {
        if (latest) throw renderChanged();
        if (clips.some(clip => clip.recommendationRef !== undefined && record(clip.recommendationRef).transcript !== undefined)) throw renderChanged();
        if (clips.some(clip => clip.edit.subtitleVisible && clip.edit.subtitleWordHighlight)) throw new HttpError(409, 'TRANSCRIPT_REQUIRED', '완료된 원본 전사를 불러온 뒤 어절 강조를 출력해 주세요.');
      } else {
        const expected = record(input.transcript);
        if (Object.keys(expected).length !== 2 || typeof expected.jobId !== 'string' || typeof expected.sourceSha256 !== 'string' || !/^[a-f0-9]{64}$/.test(expected.sourceSha256)) throw invalid();
        if (!latest || latest.id !== expected.jobId || latest.source_revision !== sourceRevision || latest.upload_id !== source.uploadId
          || !sameSource(sourceResult(JSON.parse(String(latest.source_json))), source)) throw renderChanged();
        transcript = transcriptionJob(JSON.parse(String(latest.job_json)), String(latest.id), source);
        if (transcript.state !== 'completed' || transcript.sourceSha256 !== expected.sourceSha256) throw renderChanged();
        for (const clip of clips) if (clip.recommendationRef !== undefined) {
          const ref = record(clip.recommendationRef);
          if (ref.sourceSha256 !== transcript.sourceSha256 || ref.transcript !== undefined && semanticHash(ref.transcript) !== semanticHash(expected)) throw renderChanged();
        }
      }
    }
  }
  const identity = { ownerId, projectId, sourceRevision, source, clips, aspectRatio, savedEdits: ids.map(id => project.clips!.find(clip => clip.id === id)!.edit),
    ...(mode !== 'base' ? { workspaceVersion, transcript: transcript && { id: transcript.id, state: transcript.state, source: transcript.source,
      sourceSha256: transcript.sourceSha256, segmentCount: transcript.segmentCount, processedSeconds: transcript.processedSeconds } } : {}) };
  return { ownerId, projectId, sourceRevision, source, clips, aspectRatio, transcript, fingerprint: semanticHash(identity) };
}
export type RenderSnapshot = ReturnType<typeof renderSnapshot>;
