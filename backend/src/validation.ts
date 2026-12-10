import { autoCropEdit } from './media-render-contract.js';
import { HttpError } from './security.js';
import { validateSceneSelection } from './scene-selection.js';

const MAX_SOURCE_URL_LENGTH = 4096;
const MAX_VIDEO_SECONDS = 10 * 3600;
const MAX_PASSWORD_LENGTH = 128;

export function object(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new HttpError(400, 'INVALID_INPUT', '입력 형식을 확인해 주세요.');
  return value as Record<string, unknown>;
}
export function text(value: unknown, max: number, label: string, min = 1) {
  if (typeof value !== 'string' || value.trim().length < min || value.length > max || /[\u0000-\u0008\u000b\u000c\u000e-\u001f]/u.test(value)) throw new HttpError(400, 'INVALID_INPUT', `${label}을 확인해 주세요.`);
  return value.trim();
}
export function email(value: unknown) {
  const result = text(value, 254, '이메일').toLowerCase();
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(result)) throw new HttpError(400, 'INVALID_INPUT', '이메일 형식을 확인해 주세요.');
  return result;
}
export function signupUsername(value: unknown) {
  if (typeof value !== 'string' || value.length < 3 || value.length > 10 || /[^a-zA-Z0-9]/.test(value)) {
    throw new HttpError(400, 'INVALID_USERNAME', '아이디는 영문·숫자만 3~10자로 입력해 주세요.');
  }
  return value.toLowerCase();
}
export function signupPassword(value: unknown) {
  if (typeof value !== 'string' || value.length < 7 || value.length > 15 || /[^a-zA-Z0-9]/.test(value)) {
    throw new HttpError(400, 'INVALID_PASSWORD', '비밀번호는 영문·숫자만 7~15자로 입력해 주세요.');
  }
  return value;
}
export function loginUsername(value: unknown) {
  const normalized = typeof value === 'string' ? value.trim() : '';
  if (!/^[a-zA-Z0-9][a-zA-Z0-9_]{2,23}$/.test(normalized)) {
    throw new HttpError(400, 'INVALID_USERNAME', '아이디는 영문·숫자로 시작하는 3~24자의 영문·숫자·밑줄로 입력해 주세요.');
  }
  return normalized.toLowerCase();
}
export function loginPassword(value: unknown) {
  if (typeof value !== 'string' || value.length < 1 || value.length > MAX_PASSWORD_LENGTH) {
    throw new HttpError(400, 'INVALID_INPUT', '비밀번호를 확인해 주세요.');
  }
  return value;
}
function number(value: unknown, max: number) { return typeof value === 'number' && Number.isFinite(value) && value >= 0 && value <= max; }
function choice(value: unknown, options: string[]) { return typeof value === 'string' && options.includes(value); }
export function project(value: unknown, existingSource?: Record<string, unknown>) {
  const doc = object(value);
  if (typeof doc.id !== 'string' || !/^[\w-]{1,100}$/.test(doc.id)) throw new HttpError(400, 'INVALID_PROJECT', '프로젝트 ID를 확인해 주세요.');
  text(doc.title, 200, '프로젝트 제목'); text(doc.sourceName, doc.source === 'url' ? MAX_SOURCE_URL_LENGTH : 500, '원본 이름');
  // Preserve already-saved legacy originals without allowing a new over-limit
  // registration or replacing their source under the same project identifier.
  const sourceFields = ['source', 'sourceName', 'duration', 'fileSize', 'sourceUrl', 'sportsSampleId'];
  const legacySource = existingSource && typeof existingSource.duration === 'number' && existingSource.duration > MAX_VIDEO_SECONDS
    && existingSource.duration <= 7 * 86400 && sourceFields.every(key => doc[key] === existingSource[key]);
  const maximumSeconds = legacySource ? 7 * 86400 : MAX_VIDEO_SECONDS;
  if (!choice(doc.status, ['ready', 'processing', 'completed', 'cancelled', 'failed']) || !choice(doc.genre, ['lecture', 'speech', 'podcast', 'general']) || !choice(doc.source, ['sample', 'file', 'url']) || !number(doc.duration, maximumSeconds) || !number(doc.progress, 100) || typeof doc.favorite !== 'boolean') throw new HttpError(400, 'INVALID_PROJECT', '프로젝트 형식을 확인해 주세요.');
  for (const date of [doc.createdAt, doc.updatedAt]) if (typeof date !== 'string' || date.length > 35 || !Number.isFinite(Date.parse(date))) throw new HttpError(400, 'INVALID_PROJECT', '프로젝트 날짜를 확인해 주세요.');
  if (doc.sourceUrl !== undefined) {
    let address: URL;
    try { address = new URL(text(doc.sourceUrl, MAX_SOURCE_URL_LENGTH, '원본 URL')); } catch { throw new HttpError(400, 'INVALID_PROJECT', '원본 URL을 확인해 주세요.'); }
    if (!['https:', 'http:'].includes(address.protocol) || address.username || address.password) throw new HttpError(400, 'INVALID_PROJECT', '원본 URL을 확인해 주세요.');
  }
  function edit(value: unknown) {
    const item = object(value);
    autoCropEdit(item.autoCrop);
    // Draft edits can temporarily fall outside the source range while the editor inputs change.
    for (const time of [item.start, item.end]) {
      if (typeof time !== 'number' || !Number.isFinite(time) || Math.abs(time) > maximumSeconds) throw new HttpError(400, 'INVALID_PROJECT', '편집 구간을 확인해 주세요.');
    }
    text(item.subtitle, 10000, '자막', 0);
    if (item.subtitleWordHighlight !== undefined && typeof item.subtitleWordHighlight !== 'boolean') throw new HttpError(400, 'INVALID_PROJECT', '어절 강조 설정을 확인해 주세요.');
  }
  if (doc.edit) edit(doc.edit);
  if (doc.clips !== undefined) {
    if (!Array.isArray(doc.clips) || doc.clips.length > 200) throw new HttpError(400, 'INVALID_PROJECT', '클립 개수를 확인해 주세요.');
    for (const clip of doc.clips) {
      const item = object(clip); text(item.id, 100, '클립 ID'); text(item.title, 200, '클립 제목'); edit(item.edit);
      if (item.recommendationRef !== undefined || item.recommendationCandidate !== undefined) recommendationClip(item);
    }
  }
  if (doc.sceneSelection !== undefined) validateSceneSelection(doc.sceneSelection, doc);
  // Owner, role and archive state are server columns, never client-writable properties.
  const allowed = ['id', 'title', 'genre', 'status', 'duration', 'createdAt', 'updatedAt', 'favorite', 'source', 'sourceName', 'sportsSampleId', 'sourceUrl', 'fileSize', 'startedAt', 'progress', 'edit', 'schemaVersion', 'legacyGenre', 'contentProfile', 'clips', 'activeClipId', 'dismissedCandidateIds', 'sceneSelection'];
  return Object.fromEntries(allowed.filter(key => doc[key] !== undefined).map(key => [key, doc[key]]));
}

function recommendationClip(clip: Record<string, unknown>) {
  const ref = object(clip.recommendationRef), candidate = object(clip.recommendationCandidate);
  const invalid = () => { throw new HttpError(400, 'INVALID_RECOMMENDATION_REFERENCE', '추천 후보의 원본·구간·근거를 확인해 주세요.'); };
  const hash = (value: unknown) => { if (typeof value !== 'string' || !/^[a-f0-9]{64}$/.test(value)) invalid(); };
  const identity = (value: unknown) => { if (typeof value !== 'string' || !/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(value)) invalid(); };
  identity(ref.jobId); identity(ref.sourceUploadId); hash(ref.inputHash); hash(ref.sourceSha256);
  if (!Number.isSafeInteger(ref.resultVersion) || Number(ref.resultVersion) < 1 || Number(ref.resultVersion) > 10000) invalid();
  text(ref.candidateId, 200, '후보 ID');
  if (ref.transcript !== undefined) { const transcript = object(ref.transcript); identity(transcript.jobId); hash(transcript.sourceSha256); }
  if (Object.keys(ref).some(key => !['jobId', 'resultVersion', 'candidateId', 'inputHash', 'sourceUploadId', 'sourceSha256', 'transcript'].includes(key))) invalid();
  const allowed = ['id', 'title', 'summary', 'start', 'end', 'reason', 'evidenceIds', 'evidenceKind', 'score', 'evidence', 'warnings'];
  if (Object.keys(candidate).some(key => !allowed.includes(key)) || candidate.score !== null || !choice(candidate.evidenceKind, ['speech', 'scene', 'sound'])
    || !number(candidate.start, MAX_VIDEO_SECONDS) || !number(candidate.end, MAX_VIDEO_SECONDS) || Number(candidate.end) - Number(candidate.start) < 30 - .001 || Number(candidate.end) - Number(candidate.start) > 60 + .001) invalid();
  for (const [key, max] of [['id', 200], ['title', 150], ['summary', 2000], ['reason', 2000]] as const) text(candidate[key], max, '후보 정보');
  for (const key of ['evidenceIds', 'evidence', 'warnings']) if (!Array.isArray(candidate[key]) || (candidate[key] as unknown[]).length > (key === 'warnings' ? 10 : 20)) invalid();
  for (const id of candidate.evidenceIds as unknown[]) text(id, 200, '근거 ID');
  for (const warning of candidate.warnings as unknown[]) text(warning, 1000, '근거 안내');
  for (const value of candidate.evidence as unknown[]) {
    const evidence = object(value); text(evidence.id, 200, '근거 ID'); text(evidence.description, 1000, '근거 설명');
    if (!choice(evidence.kind, ['speech', 'scene', 'sound', 'track']) || !number(evidence.start, MAX_VIDEO_SECONDS) || !number(evidence.end, MAX_VIDEO_SECONDS)
      || Number(evidence.end) < Number(evidence.start) || Object.keys(evidence).some(key => !['id', 'kind', 'start', 'end', 'description'].includes(key))) invalid();
  }
}
export function pagination(query: Record<string, unknown>) {
  const page = Number(query.page ?? 1); const size = Number(query.size ?? 20);
  if (!Number.isSafeInteger(page) || page < 1 || !Number.isSafeInteger(size) || size < 1 || size > 100) throw new HttpError(400, 'INVALID_INPUT', '페이지 범위를 확인해 주세요.');
  return { page, size, offset: (page - 1) * size };
}
