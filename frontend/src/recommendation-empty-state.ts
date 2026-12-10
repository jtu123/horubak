import type { RecommendationJob, RecommendationResult } from './services/recommendations';
import { analysisBounds } from './recommendation-range';

// Provider reasons remain in the saved result; they do not establish event absence.
export function recommendationEmptyMessage(result: RecommendationResult | null | undefined, job?: RecommendationJob | null): string | null {
  if (!result || result.candidates?.length !== 0) return null;
  if (!job || job.id !== result.jobId || job.resultVersion !== result.resultVersion
    || job.inputHash !== result.inputHash || job.sourceSha256 !== result.sourceSha256)
    return '저장된 결과에서 후보를 찾지 못했습니다. 분석 범위와 오류 여부를 다시 확인해 주세요.';

  const unconfirmed = '분석이 완료되지 않았거나 일부 구간을 확인하지 못해 장면 유무를 판단할 수 없습니다.';
  if (job.state !== 'completed' || job.error || job.failedRanges.length) return unconfirmed;
  const bounds = analysisBounds(job.input.analysisRange, job.duration);
  let coveredUntil = bounds.start;
  for (const range of job.analyzedRanges) {
    if (!Number.isFinite(range.start) || !Number.isFinite(range.end) || range.start < bounds.start
      || range.end > bounds.end || range.end <= range.start || range.start > coveredUntil) return unconfirmed;
    coveredUntil = Math.max(coveredUntil, range.end);
  }
  if (coveredUntil < bounds.end) return unconfirmed;
  return '조건에 맞는 장면을 찾지 못했습니다. 원본에 해당 장면이 없다는 뜻은 아닙니다.';
}
