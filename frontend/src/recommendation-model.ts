import type { Candidate, Clip, RecommendationRef } from './types';

const sha = (value: unknown) => typeof value === 'string' && /^[a-f0-9]{64}$/i.test(value);
export function validRecommendationRef(value: unknown): value is RecommendationRef {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const row = value as RecommendationRef;
  return ['jobId', 'candidateId', 'sourceUploadId'].every(key => typeof row[key as keyof RecommendationRef] === 'string'
    && (row[key as keyof RecommendationRef] as string).length > 0 && (row[key as keyof RecommendationRef] as string).length <= 128)
    && Number.isSafeInteger(row.resultVersion) && row.resultVersion > 0 && sha(row.inputHash) && sha(row.sourceSha256)
    && (row.transcript == null || typeof row.transcript === 'object' && typeof row.transcript.jobId === 'string'
      && row.transcript.jobId.length > 0 && row.transcript.jobId.length <= 128 && sha(row.transcript.sourceSha256));
}

/** A saved candidate must never replay a replacement original silently. */
export function recommendationSourceIssue(clip: Pick<Clip, 'recommendationRef'>, source: { uploadId: string } | null) {
  if (clip.recommendationRef === undefined) return null;
  if (!validRecommendationRef(clip.recommendationRef)) return '추천 근거 정보를 확인하지 못했어요. 프로젝트에서 다시 추천해 주세요.';
  if (!source) return '이 클립의 원본을 확인하고 있어요. 원본을 확인한 뒤 재생할 수 있습니다.';
  return source.uploadId === clip.recommendationRef.sourceUploadId ? null : '추천 당시의 원본과 현재 원본이 달라요. 현재 영상으로 대체 재생하지 않습니다.';
}

export function recommendationContextIssue(clip: Clip, transcript: { id: string; sourceSha256: string | null } | null) {
  const ref = clip.recommendationRef;
  if (ref === undefined) return null;
  if (!validRecommendationRef(ref) || !ref.transcript) return '이 추천에는 전사 근거가 없어요. 전사를 생성한 뒤 다시 추천하면 맥락을 검토할 수 있습니다.';
  return transcript?.id === ref.transcript.jobId && transcript.sourceSha256 === ref.transcript.sourceSha256
    ? null : '추천 당시의 전사와 현재 전사가 달라요. 다시 추천한 후보에서 맥락을 검토해 주세요.';
}

export function savedClipCandidate(clip: Clip, candidates: Candidate[]) {
  const snapshot = clip.recommendationCandidate;
  if (clip.recommendationRef === undefined) return candidates.find(item => item.id === clip.edit.candidateId);
  if (!validRecommendationRef(clip.recommendationRef) || !snapshot || snapshot.id !== clip.edit.candidateId
    || !['title', 'summary', 'reason'].every(key => typeof snapshot[key as keyof typeof snapshot] === 'string')
    || !Number.isFinite(snapshot.start) || !Number.isFinite(snapshot.end) || snapshot.end <= snapshot.start
    || !Array.isArray(snapshot.evidenceIds) || snapshot.evidenceIds.some(id => typeof id !== 'string')
    || snapshot.warnings && (!Array.isArray(snapshot.warnings) || snapshot.warnings.some(warning => typeof warning !== 'string'))
    || snapshot.evidence && (!Array.isArray(snapshot.evidence) || snapshot.evidence.some(item => !item || typeof item.id !== 'string' || typeof item.description !== 'string'))) return undefined;
  return snapshot;
}
