import { validRecommendationRef } from '../../recommendation-model';
import type { Candidate, Clip } from '../../types';

export type HubTab = 'candidates' | 'clips' | 'source' | 'jobs';

export const HUB_TABS: Array<{ value: HubTab; label: string }> = [
  { value: 'clips', label: '내 클립' },
  { value: 'candidates', label: 'AI 추천 장면' },
  { value: 'source', label: '전체 영상' },
  { value: 'jobs', label: '저장한 영상' },
];

export const RECOMMENDATION_STATES = {
  queued: '추천 대기', running: '추천 분석 중', cancelling: '추천 중단 중', cancelled: '추천 중단됨',
  interrupted: '추천 실행 중단', failed: '최근 추천 실패', completed: '추천 완료', partial: '일부 구간 분석됨', paused: '추천 일시중지',
};

export const RECOMMENDATION_OPERATIONS = {
  preparing: '원본 확인 중…', upload: '원본 업로드 중…', start: '추천 시작 중…',
  cancel: '추천 중단 요청 중…', resume: '추천 재개 중…',
};

/** 저장된 클립이 이 후보(같은 추천 결과·같은 원본)에서 만들어졌는지 확인한다. */
export function matchesCandidate(clip: Clip, candidate: Candidate) {
  if (clip.edit.candidateId !== candidate.id) return false;
  const saved = clip.recommendationRef, current = candidate.recommendationRef;
  if (saved === undefined || current === undefined) return saved === current;
  if (!validRecommendationRef(saved) || !validRecommendationRef(current)) return false;
  return saved.jobId === current.jobId && saved.resultVersion === current.resultVersion
    && saved.candidateId === current.candidateId && saved.inputHash === current.inputHash
    && saved.sourceUploadId === current.sourceUploadId && saved.sourceSha256 === current.sourceSha256
    && saved.transcript?.jobId === current.transcript?.jobId && saved.transcript?.sourceSha256 === current.transcript?.sourceSha256;
}

/** 카드에 보일 후보별 근거: 목적 평가 이유가 있으면 그것을, 없으면 추천 요약을 쓴다. */
export const candidateReason = (candidate: Candidate) =>
  (candidate.assessment?.status === 'evaluated' && candidate.assessment.reason.trim()) || candidate.summary;
