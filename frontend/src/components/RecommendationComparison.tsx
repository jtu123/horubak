import { recommendationEmptyMessage } from '../recommendation-empty-state';
import type { Candidate } from '../types';
import { formatTime } from '../lib';
import { analysisBounds, formatAnalysisTimecode } from '../recommendation-range';
import { comparisonReferenceKey } from '../services/recommendation-comparison';
import type { useRecommendationComparison } from '../services/useRecommendationComparison';
import type { RecommendationJob } from '../services/recommendations';
import './recommendation-comparison.css';

const stateLabels = { queued: '추천 대기', running: '분석 중', cancelling: '중단 요청 중', cancelled: '중단됨', interrupted: '실행 중단',
  failed: '실패', completed: '완료', partial: '일부 분석', paused: '일시중지' };

function rangeLabel(job: RecommendationJob) {
  const bounds = analysisBounds(job.input.analysisRange, job.duration);
  return `${job.input.analysisRange ? '구간 지정' : '전체 원본'} · ${formatAnalysisTimecode(bounds.start)}–${formatAnalysisTimecode(bounds.end)}`;
}

export function RecommendationComparison({ state, currentJob, disabled, onPreview, onAdopt }: {
  state: ReturnType<typeof useRecommendationComparison>; currentJob: RecommendationJob | null; disabled: boolean;
  onPreview: (candidate: Candidate) => void; onAdopt: (candidate: Candidate) => void;
}) {
  const options = new Map(state.history.map(job => [comparisonReferenceKey({ jobId: job.id, resultVersion: job.resultVersion }),
    { job, resultVersion: job.resultVersion }]));
  for (const group of state.groups) if (group.job) options.set(comparisonReferenceKey(group.reference), { job: group.job, resultVersion: group.reference.resultVersion });
  const hasContent = state.history.length > 0 || state.draft.length > 0 || state.error || state.loading;
  if (!hasContent) return null;
  const pending = currentJob && !state.draft.some(ref => ref.jobId === currentJob.id) ? currentJob : null;
  return <section className="recommendation-comparison" aria-label="목적별 후보 그룹 비교" aria-busy={state.loading || state.groupsLoading}>
    <div className="v3-section-heading"><div><h2>목적별 후보 비교</h2><p>같은 원본의 두 결과를 저장해 비교하세요.</p></div>
      <div className="recommendation-comparison-actions">
        <button type="button" className="text-link" disabled={state.loading || state.saving} onClick={state.reload}>비교 다시 불러오기</button>
        <button type="button" className="btn secondary" disabled={!state.dirty || state.saving || state.loading} onClick={() => void state.save()}>{state.saving ? '비교 저장 중…' : '비교 조합 저장'}</button>
      </div>
    </div>
    {state.error && <p role="alert" className="field-error">{state.error}</p>}
    {state.sourceChanged && <button type="button" className="btn secondary" disabled={state.saving} onClick={() => void state.resetSource()}>현재 원본으로 새 비교 시작</button>}
    {state.notice && <p role="status" className="muted">{state.notice}</p>}
    {pending && state.draft.length >= 2 && <p className="muted" role="status">새 목적 “{pending.input.purpose}” · {stateLabels[pending.state]}{pending.error ? ' · ' + pending.error.message : ''}</p>}
    <div className="recommendation-comparison-grid">
      {[0, 1].map(index => {
        const reference = state.draft[index];
        const key = reference ? comparisonReferenceKey(reference) : '';
        const group = state.groups.find(value => comparisonReferenceKey(value.reference) === key);
        const emptyMessage = recommendationEmptyMessage(group?.result, group?.job);
        return <article key={index} className="recommendation-comparison-group" aria-label={'후보 그룹 ' + (index === 0 ? 'A' : 'B')}>
          <label>그룹 {index === 0 ? 'A' : 'B'}<select aria-label={'그룹 ' + (index === 0 ? 'A' : 'B') + ' 결과'} value={key}
            disabled={state.loading || state.saving || index === 1 && !state.draft[0]} onChange={event => state.select(index, event.target.value)}>
            <option value="" disabled={!!reference}>결과 선택</option>
            {[...options].map(([optionKey, option]) => <option key={optionKey} value={optionKey}>{option.job.input.purpose} · 결과 v{option.resultVersion} · {rangeLabel(option.job)}</option>)}
          </select></label>
          {group?.job && <><h3>{group.job.input.purpose}</h3><p className="muted">결과 v{group.reference.resultVersion} · {stateLabels[group.job.state]}</p>
            <p className="muted">분석 범위 {rangeLabel(group.job)}</p>
            <details><summary>작업 정보</summary><p className="muted">{group.reference.jobId}</p></details></>}
          {group?.error && <p className="field-error" role="alert">{group.error}</p>}
          {reference && !group && <p className="muted" role="status">저장된 결과를 불러오는 중…</p>}
          {group?.result?.evaluation && <p className="muted">평가 {group.result.evaluation.coverage.evaluated}/{group.result.evaluation.coverage.total}개 · 중복 정리 {group.result.evaluation.coverage.duplicates}개</p>}
          {emptyMessage && <p className="muted" role="status">{emptyMessage}</p>}
          {!reference && pending && index === state.draft.length && <><h3>{pending.input.purpose}</h3>
            <p className="muted" role="status">{stateLabels[pending.state]}</p><p className="muted">분석 범위 {rangeLabel(pending)}</p>{pending.error && <p className="field-error">{pending.error.message}</p>}</>}
          {group?.candidates.map(candidate => <div className="recommendation-comparison-candidate" key={candidate.id}>
            <p className="muted">{candidate.assessment?.rank ? '추천 ' + candidate.assessment.rank + '위' : '미평가'}{candidate.score !== null && candidate.score !== undefined ? ' · ' + candidate.score + '점' : ''}</p>
            <h4>{candidate.title}</h4><p>{candidate.summary}</p>
            <p className="muted">{formatTime(candidate.start)} — {formatTime(candidate.end)}</p>
            <div className="recommendation-comparison-actions"><button type="button" className="btn secondary" onClick={() => onPreview(candidate)}>근거 살펴보기</button>
              <button type="button" className="btn primary" disabled={disabled} onClick={() => onAdopt(candidate)}>클립 만들기</button></div>
          </div>)}
          {!reference && <p className="muted">게시된 결과를 선택하거나 다른 목적으로 추천을 생성하세요.</p>}
        </article>;
      })}
    </div>
  </section>;
}
