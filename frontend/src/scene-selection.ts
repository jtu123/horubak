import { MAX_FULL_SOURCE_BYTES, MAX_FULL_SOURCE_SECONDS } from './full-tracking-model';
import type { FullSource } from './full-tracking-model';
import { validClipSpan } from './lib';
import { addProjectClip, getProjectClips } from './workspace-model';
import type { Candidate, Clip, EditState, Project, RecommendationEvidence, RecommendationRef, SceneSelection, SceneSelectionSource } from './types';

export interface SceneAssemblyPlan {
  schemaVersion: 1; kind: 'scene-assembly-plan'; rendered: false; timeBase: 'source_seconds';
  projectId: string; projectUpdatedAt: string; source: SceneSelectionSource; totalSeconds: number;
  segments: Array<{ clipId: string; title: string; edit: EditState; startSeconds: number; endSeconds: number;
    outputStartSeconds: number; outputEndSeconds: number; recommendationRef?: RecommendationRef; evidence?: RecommendationEvidence[] }>;
}

const SOURCE_KEYS = ['uploadId', 'generation', 'checksum', 'size', 'duration'] as const;
const text = (value: unknown, max: number): value is string => typeof value === 'string' && value.trim().length > 0
  && value.length <= max && !/[\u0000-\u001f\u007f]/u.test(value);
const object = (value: unknown): value is Record<string, unknown> => !!value && typeof value === 'object' && !Array.isArray(value);
function fail(message: string): never { throw new Error(message); }

function validSource(value: unknown): value is SceneSelectionSource {
  if (!object(value) || Object.keys(value).length !== SOURCE_KEYS.length || Object.keys(value).some(key => !SOURCE_KEYS.includes(key as typeof SOURCE_KEYS[number]))) return false;
  return text(value.uploadId, 128) && text(value.generation, 128) && text(value.checksum, 200)
    && Number.isSafeInteger(value.size) && Number(value.size) > 0 && Number(value.size) <= MAX_FULL_SOURCE_BYTES
    && typeof value.duration === 'number' && Number.isFinite(value.duration) && value.duration > 0 && value.duration <= MAX_FULL_SOURCE_SECONDS;
}

export function sceneSelectionSource(source: FullSource): SceneSelectionSource {
  const selected = { uploadId: source.uploadId, generation: source.generation, checksum: source.checksum, size: source.size, duration: source.duration };
  if (!validSource(selected)) fail('서버 원본 정보를 다시 확인해 주세요.');
  return selected;
}

function checkedSource(project: Project, source: FullSource | null): SceneSelectionSource {
  if (!source) fail('서버에 보관된 원본을 먼저 확인해 주세요.');
  const selected = sceneSelectionSource(source);
  if (project.source === 'sample' || typeof source.filename !== 'string' || source.filename.normalize('NFC') !== project.sourceName.normalize('NFC')
    || !Number.isFinite(project.duration) || Math.abs(project.duration - source.duration) > .5
    || project.fileSize !== undefined && project.fileSize !== source.size) fail('프로젝트와 서버 원본이 달라요. 원본을 다시 확인해 주세요.');
  return selected;
}

function sameSource(left: SceneSelectionSource, right: SceneSelectionSource) {
  return SOURCE_KEYS.every(key => left[key] === right[key]);
}

function checkedSelection(project: Project, source: SceneSelectionSource): SceneSelection {
  const selection: unknown = project.sceneSelection;
  if (!object(selection) || Object.keys(selection).length !== 3 || selection.schemaVersion !== 1 || !validSource(selection.source)
    || !Array.isArray(selection.clipIds) || !selection.clipIds.length || selection.clipIds.length > 20
    || selection.clipIds.some(id => !text(id, 100)) || new Set(selection.clipIds).size !== selection.clipIds.length) {
    fail('합본 준비 목록을 확인해 주세요. 장면은 1~20개를 선택할 수 있어요.');
  }
  if (!sameSource(selection.source, source)) fail('선택한 장면의 원본 버전이 바뀌었어요. 목록을 비우고 다시 선택해 주세요.');
  return selection as unknown as SceneSelection;
}

function checkedClips(project: Project, ids: string[], source: SceneSelectionSource): Clip[] {
  const clips = getProjectClips(project);
  if (clips.length > 200) fail('프로젝트에는 최대 200개 클립을 보관할 수 있어요.');
  const hashes = new Set<string>();
  const selected = ids.map(id => {
    const found = clips.filter(clip => clip.id === id);
    if (found.length !== 1) fail('선택한 클립이 없거나 ID가 중복돼 있어요. 목록을 다시 확인해 주세요.');
    const clip = found[0], edit = clip.edit;
    if (!edit || !Number.isFinite(edit.start) || !Number.isFinite(edit.end) || edit.start < 0
      || edit.end > source.duration || edit.end > project.duration || !validClipSpan(edit.start, edit.end)) {
      fail('선택한 클립은 원본 안의 30~60초 구간이어야 해요. 편집 구간을 확인해 주세요.');
    }
    if (clip.recommendationRef && (clip.recommendationRef.sourceUploadId !== source.uploadId
      || clip.recommendationRef.candidateId !== clip.recommendationCandidate?.id || clip.recommendationRef.candidateId !== edit.candidateId)) {
      fail('선택한 클립의 추천 근거와 원본이 달라요.');
    }
    if (clip.recommendationRef) {
      candidateIdentity({ id: edit.candidateId, recommendationRef: clip.recommendationRef });
      hashes.add(clip.recommendationRef.sourceSha256);
    }
    return clip;
  });
  if (hashes.size > 1) fail('서로 다른 원본의 추천 근거가 포함돼 있어요.');
  return selected;
}

/** Checks current data for export; a stored selection does not grant media access. */
export function sceneSelectionIssue(project: Project, source: FullSource | null): string | null {
  try {
    const current = checkedSource(project, source);
    checkedClips(project, checkedSelection(project, current).clipIds, current);
    return null;
  } catch (error) { return error instanceof Error ? error.message : '선택 목록을 다시 확인해 주세요.'; }
}

export function selectSceneClips(project: Project, clipIds: string[], source: FullSource): Project {
  if (!Array.isArray(clipIds) || clipIds.length > 20 || clipIds.some(id => !text(id, 100)) || new Set(clipIds).size !== clipIds.length) {
    fail('서로 다른 장면을 최대 20개 선택해 주세요.');
  }
  const next = { ...project, updatedAt: new Date().toISOString() };
  if (!clipIds.length) { delete next.sceneSelection; return next; }
  const current = checkedSource(project, source);
  if (project.sceneSelection) checkedSelection(project, current);
  checkedClips(project, clipIds, current);
  return { ...next, sceneSelection: { schemaVersion: 1, source: current, clipIds: [...clipIds] } };
}

function candidateIdentity(candidate: Pick<Candidate, 'id' | 'recommendationRef'>): string {
  const ref = candidate.recommendationRef;
  if (!ref || !text(candidate.id, 200) || ref.candidateId !== candidate.id || !text(ref.jobId, 128)
    || !text(ref.sourceUploadId, 128) || !Number.isSafeInteger(ref.resultVersion) || ref.resultVersion < 1 || ref.resultVersion > 10000
    || !/^[a-f0-9]{64}$/i.test(ref.inputHash) || !/^[a-f0-9]{64}$/i.test(ref.sourceSha256)) fail('원본 근거가 있는 추천 후보를 선택해 주세요.');
  return JSON.stringify([ref.jobId, ref.resultVersion, ref.candidateId, ref.inputHash, ref.sourceUploadId, ref.sourceSha256,
    ref.transcript?.jobId ?? null, ref.transcript?.sourceSha256 ?? null]);
}

export function prepareSceneCandidates(project: Project, candidates: Candidate[], source: FullSource, createId: () => string = () => crypto.randomUUID()): Project {
  const current = checkedSource(project, source);
  if (!Array.isArray(candidates) || !candidates.length || candidates.length > 20) fail('추천 후보를 1~20개 선택해 주세요.');
  if (project.sceneSelection) checkedSelection(project, current);
  const clips = getProjectClips(project), seen = new Set<string>(), selected: string[] = [];
  const preferred = project.sceneSelection?.clipIds ?? [];
  let next = project;
  for (const candidate of candidates) {
    const identity = candidateIdentity(candidate);
    if (seen.has(identity) || candidate.recommendationRef!.sourceUploadId !== current.uploadId) fail('중복 후보 또는 다른 원본의 후보는 선택할 수 없어요.');
    if (!Number.isFinite(candidate.start) || !Number.isFinite(candidate.end) || candidate.start < 0
      || candidate.end > current.duration || candidate.end > project.duration || !validClipSpan(candidate.start, candidate.end)) {
      fail('추천 후보의 원본 구간을 확인해 주세요.');
    }
    seen.add(identity);
    const matches = (clip: Clip) => !!clip.recommendationRef && candidateIdentity({ id: clip.edit.candidateId, recommendationRef: clip.recommendationRef }) === identity;
    const existing = preferred.map(id => clips.find(clip => clip.id === id)).find((clip): clip is Clip => !!clip && matches(clip)) ?? clips.find(matches);
    if (existing) selected.push(existing.id);
    else {
      if (getProjectClips(next).length >= 200) fail('프로젝트에는 최대 200개 클립을 보관할 수 있어요.');
      const id = createId();
      if (!text(id, 100) || getProjectClips(next).some(clip => clip.id === id)) fail('새 클립 ID를 만들지 못했어요. 다시 시도해 주세요.');
      next = addProjectClip(next, id, candidate);
      selected.push(id);
    }
  }
  return selectSceneClips(next, selected, source);
}

// Add serialized decimal seconds rather than accumulating binary subtraction noise.
function addDuration(total: number, start: number, end: number): number {
  const values = [total, end, -start].map(value => {
    const [coefficient, exponent = '0'] = String(value).split(/e/i);
    const [whole, fraction = ''] = coefficient.split('.');
    return { integer: BigInt(whole + fraction), exponent: Number(exponent) - fraction.length };
  });
  const exponent = Math.min(...values.map(value => value.exponent));
  const sum = values.reduce((result, value) => result + value.integer * 10n ** BigInt(value.exponent - exponent), 0n);
  return Number(`${sum}e${exponent}`);
}

export function buildSceneAssemblyPlan(project: Project, source: FullSource): SceneAssemblyPlan {
  const current = checkedSource(project, source);
  const selection = checkedSelection(project, current);
  const clips = checkedClips(project, selection.clipIds, current);
  let totalSeconds = 0;
  const segments = clips.map(clip => {
    const outputStartSeconds = totalSeconds;
    totalSeconds = addDuration(totalSeconds, clip.edit.start, clip.edit.end);
    return { clipId: clip.id, title: clip.title, edit: structuredClone(clip.edit), startSeconds: clip.edit.start, endSeconds: clip.edit.end,
      outputStartSeconds, outputEndSeconds: totalSeconds,
      ...(clip.recommendationRef ? { recommendationRef: structuredClone(clip.recommendationRef), evidence: structuredClone(clip.recommendationCandidate?.evidence ?? []) } : {}) };
  });
  return { schemaVersion: 1, kind: 'scene-assembly-plan', rendered: false, timeBase: 'source_seconds', projectId: project.id,
    projectUpdatedAt: project.updatedAt, source: { ...current }, segments, totalSeconds };
}
