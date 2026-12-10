import { HttpError } from './security.js';

interface StoredSceneSelection {
  schemaVersion: 1;
  source: { uploadId: string; generation: string; checksum: string; size: number; duration: number };
  clipIds: string[];
}

function invalid(): never { throw new HttpError(400, 'INVALID_SCENE_SELECTION', '선택한 장면과 원본 정보를 확인해 주세요.'); }
function record(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) invalid();
  return value as Record<string, unknown>;
}
const text = (value: unknown, max: number): value is string => typeof value === 'string' && value.trim().length > 0
  && value.length <= max && !/[\u0000-\u001f\u007f]/u.test(value);

/** Validates declarative metadata, never media permissions or render readiness. */
export function validateSceneSelection(value: unknown, project: Record<string, unknown>): StoredSceneSelection {
  const selection = record(value), source = record(selection.source);
  if (Object.keys(selection).length !== 3 || selection.schemaVersion !== 1
    || Object.keys(source).length !== 5 || Object.keys(source).some(key => !['uploadId', 'generation', 'checksum', 'size', 'duration'].includes(key))
    || !text(source.uploadId, 128) || !text(source.generation, 128) || !text(source.checksum, 200)
    || !Number.isSafeInteger(source.size) || Number(source.size) <= 0 || Number(source.size) > 4 * 1024 ** 3
    || typeof source.duration !== 'number' || !Number.isFinite(source.duration) || source.duration <= 0 || source.duration > 10 * 3600
    || typeof project.duration !== 'number' || !Number.isFinite(project.duration) || Math.abs(source.duration - project.duration) > .5
    || project.fileSize !== undefined && project.fileSize !== source.size || project.source === 'sample'
    || !Array.isArray(selection.clipIds) || !selection.clipIds.length || selection.clipIds.length > 20
    || selection.clipIds.some(id => !text(id, 100)) || new Set(selection.clipIds).size !== selection.clipIds.length
    || !Array.isArray(project.clips)) invalid();

  const hashes = new Set<string>();
  for (const id of selection.clipIds) {
    const matches = project.clips.filter(raw => record(raw).id === id);
    if (matches.length !== 1) invalid();
    const clip = record(matches[0]);
    if (clip.recommendationRef !== undefined) {
      const ref = record(clip.recommendationRef), candidate = record(clip.recommendationCandidate), edit = record(clip.edit);
      if (ref.sourceUploadId !== source.uploadId || ref.candidateId !== candidate.id || ref.candidateId !== edit.candidateId
        || typeof ref.sourceSha256 !== 'string' || !/^[a-f0-9]{64}$/i.test(ref.sourceSha256)) invalid();
      hashes.add(ref.sourceSha256);
    }
  }
  if (hashes.size > 1) invalid();
  // A selected clip can still contain a temporary editor draft. Export validates
  // 30–60 second spans and exact source bounds against the current source again.
  return { schemaVersion: 1, source: { uploadId: source.uploadId, generation: source.generation, checksum: source.checksum,
    size: source.size as number, duration: source.duration }, clipIds: [...selection.clipIds] as string[] };
}
