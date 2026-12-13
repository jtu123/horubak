import type { Dispatch, RefObject, SetStateAction } from 'react';
import { ArrowRight, Grid2X2, Layers3, List, ListFilter, RotateCcw, ScanLine, Search, X } from 'lucide-react';
import { DEFAULT_CANDIDATE_FILTERS, planCandidateAdoption } from '../../candidate-explorer';
import type { CandidateFilters, CandidateKind, CandidateLength, CandidateSort } from '../../candidate-explorer';
import { recommendationSourceIssue } from '../../recommendation-model';
import type { RecommendationInput } from '../../services/recommendations';
import type { useRecommendationComparison } from '../../services/useRecommendationComparison';
import type { useRecommendations } from '../../services/useRecommendations';
import type { Candidate, Clip, Project } from '../../types';
import { DisabledReason } from '../DisabledReason';
import { RecommendationComparison } from '../RecommendationComparison';
import { RecommendationPanel } from '../RecommendationPanel';
import { CandidateCard } from './CandidateCard';
import { matchesCandidate } from './hub-model';
import type { PurposeTranscript } from '../../services/usePurposeSuggestions';

type Recommendations = ReturnType<typeof useRecommendations>;
type SourceRef = Recommendations['source'];

/** 프로젝트 머리글에 놓이는 후보 검색창. 검색어는 ProjectHub가 가진 필터 상태에 들어간다. */
export function CandidateSearch({ query, onChange }: { query: string; onChange: (patch: Partial<CandidateFilters>) => void }) {
  return <label className="candidate-explorer-search">
    <Search size={15} /><span className="sr-only">후보 검색</span>
    <input aria-label="후보 검색" placeholder="후보 검색" value={query} onChange={event => onChange({ query: event.target.value })} />
    {query && <button className="icon-button" aria-label="후보 검색 지우기" onClick={() => onChange({ query: '' })}><X size={13} /></button>}
  </label>;
}

export interface CandidatesTabProps {
  project: Project;
  /** 영상 맞춤 목적 제안에 쓰는 전체 전사 작업 */
  transcriptJob?: PurposeTranscript | null;
  sample: boolean;
  editable: boolean;
  canAnalyze: boolean;
  clips: Clip[];
  candidates: Candidate[];
  /** 숨기지 않은 후보 */
  available: Candidate[];
  /** 검색·필터·정렬을 적용한 뒤 화면에 보이는 후보 */
  visible: Candidate[];
  hiddenCount: number;
  filters: CandidateFilters;
  filtered: boolean;
  changeFilters: (patch: Partial<CandidateFilters>) => void;
  selectedIds: string[];
  setSelectedIds: Dispatch<SetStateAction<string[]>>;
  selectionNotice: string;
  setSelectionNotice: (value: string) => void;
  selectedCandidates: Candidate[];
  selectionSourceIssue: string | null | undefined;
  batch: ReturnType<typeof planCandidateAdoption>;
  layout: 'grid' | 'list';
  setLayout: (value: 'grid' | 'list') => void;
  displayedRequest?: string;
  recommendations: Recommendations;
  recommendationStatus: string | null;
  comparison: ReturnType<typeof useRecommendationComparison>;
  comparisonIssue: string;
  settingsExpanded: boolean;
  setSettingsExpanded: Dispatch<SetStateAction<boolean>>;
  comparisonExpanded: boolean;
  setComparisonExpanded: Dispatch<SetStateAction<boolean>>;
  panels: {
    settingsPanel: RefObject<HTMLDivElement | null>;
    comparisonPanel: RefObject<HTMLDivElement | null>;
    settingsTrigger: RefObject<HTMLButtonElement | null>;
    comparisonTrigger: RefObject<HTMLButtonElement | null>;
  };
  /** 패널이 열린 뒤 그 패널로 키보드 초점을 옮기도록 ProjectHub에 알린다. */
  focusPanel: (panel: 'settings' | 'comparison') => void;
  sceneSource: SourceRef;
  sceneReason: (count: number) => string;
  posterSourceVersion?: string;
  onPreview: (candidate: Candidate) => void;
  onEvidence: (candidate: Candidate, start: number) => void;
  onAdopt: (candidate?: Candidate) => void;
  onAdoptSelected: () => void;
  onPrepareScenes: () => void;
  onToggle: (candidateId: string) => void;
  onHide: (candidateId: string) => void;
  onRestoreHidden: () => void;
  onSourceReady: (uploadId: string) => void;
  onInput: (input: RecommendationInput) => void;
  onOpenSource: () => void;
}

/** "추천 후보" 탭: 추천 설정·비교 패널, 후보 찾기, 선택 막대, 후보 카드 목록. */
export function CandidatesTab(props: CandidatesTabProps) {
  const { project, sample, editable, canAnalyze, clips, candidates, available, visible, filters, filtered, changeFilters,
    selectedIds, setSelectedIds, selectionNotice, setSelectionNotice, selectedCandidates, selectionSourceIssue, batch,
    layout, setLayout, recommendations, comparison, comparisonIssue, settingsExpanded, setSettingsExpanded,
    comparisonExpanded, setComparisonExpanded, panels, focusPanel, sceneSource, sceneReason } = props;
  const hasCandidates = candidates.length > 0;
  const allVisibleSelected = visible.length > 0 && visible.every(candidate => selectedIds.includes(candidate.id));
  const sceneIssue = sceneReason(selectedCandidates.length);
  const job = recommendations.job;

  return <>
    <div className="hub-result-toolbar">
      <div className="priority-candidate-toolbar">
        <h2>AI 추천 장면 <span>{visible.length}개</span></h2>
        <div className="priority-candidate-tools">
          {!sample && <>
            {hasCandidates && <button ref={panels.settingsTrigger} type="button" className="btn secondary" aria-expanded={settingsExpanded}
              aria-controls="recommendation-settings-panel" onClick={() => {
                setSettingsExpanded(value => !value); if (!settingsExpanded) focusPanel('settings');
              }}>추천 설정</button>}
            <details className="advanced-actions" open={comparisonExpanded || undefined}><summary>고급</summary>
            <button ref={panels.comparisonTrigger} type="button" className="btn secondary" aria-expanded={comparisonExpanded}
              aria-controls="recommendation-comparison-panel" title="두 가지 목적으로 추천을 각각 받아 결과를 비교해요." onClick={() => {
                setComparisonExpanded(value => !value); if (!comparisonExpanded) focusPanel('comparison');
              }}>목적별 비교</button></details>
          </>}
          {hasCandidates && <div className="view-toggle" role="group" aria-label="후보 보기 방식">
            <button type="button" aria-label="후보 카드 보기" aria-pressed={layout === 'grid'} onClick={() => setLayout('grid')}><Grid2X2 size={16} /></button>
            <button type="button" aria-label="후보 상세 목록 보기" aria-pressed={layout === 'list'} onClick={() => setLayout('list')}><List size={17} /></button>
          </div>}
        </div>
      </div>
      {hasCandidates && <section className="candidate-explorer" aria-label="후보 찾기">
        <div className="candidate-explorer-fields">
          <details className="hub-filter-menu">
            <summary><ListFilter size={15} />필터</summary>
            <div>
              <select aria-label="후보 근거 유형" value={filters.kind} onChange={event => changeFilters({ kind: event.target.value as CandidateKind })}>
                <option value="all">모든 근거</option><option value="speech">발화</option><option value="scene">장면</option><option value="sound">소리</option>
              </select>
              <select aria-label="후보 길이" value={filters.length} onChange={event => changeFilters({ length: event.target.value as CandidateLength })}>
                <option value="all">모든 길이</option><option value="short">45초 이하</option><option value="long">45초 초과</option>
              </select>
            </div>
          </details>
          <select aria-label="후보 정렬" value={filters.sort} onChange={event => changeFilters({ sort: event.target.value as CandidateSort })}>
            <option value="original">기본 순서</option><option value="start">원본 시간순</option><option value="duration">길이 짧은순</option>
          </select>
        </div>
        <div className="candidate-explorer-summary">
          <button className="text-link" disabled={!visible.length} onClick={() => {
            setSelectionNotice(''); setSelectedIds(allVisibleSelected ? [] : visible.map(candidate => candidate.id));
          }}>{allVisibleSelected ? '선택 해제' : '보이는 후보 모두 선택'}</button>
          {filtered && <button className="text-link" onClick={() => changeFilters(DEFAULT_CANDIDATE_FILTERS)}>검색·필터 초기화</button>}
        </div>
        {selectionNotice && <p className="candidate-selection-notice" role="status">{selectionNotice}</p>}
      </section>}
    </div>

    {hasCandidates && props.displayedRequest && <p className="hub-result-request">{props.displayedRequest}<span>({available.length})</span></p>}

    {!sample && hasCandidates && !settingsExpanded && <div className="priority-recommendation-status" aria-label="추천 진행과 표시 결과">
      {props.recommendationStatus && (recommendations.operation || recommendations.loading || recommendations.resultLoading || job?.state !== 'completed')
        && <span role="status">{props.recommendationStatus}</span>}
      {recommendations.showingPrevious && <span>이전 결과 v{recommendations.result?.resultVersion} 표시</span>}
      {job?.error && <p className="field-error" role="alert">{job.error.message}</p>}
      {recommendations.error && <p className="field-error" role="alert">{recommendations.error}</p>}
      {recommendations.notice && <p role="status">{recommendations.notice}</p>}
      {recommendations.configured === false && <p>{recommendations.reason ?? '추천 분석 서버의 연결을 준비하고 있어요.'}</p>}
      {recommendations.operation === 'upload' && <button type="button" className="text-link" onClick={recommendations.stopUpload}>원본 전송 중단</button>}
      {job && ['queued', 'running', 'cancelling'].includes(job.state) && <button type="button" className="text-link"
        disabled={recommendations.operation !== null || job.state === 'cancelling'} onClick={() => void recommendations.cancel()}>추천 중단</button>}
    </div>}

    {!sample && !comparisonExpanded && comparisonIssue && <p className="priority-comparison-alert field-error" role="alert">
      {comparisonIssue}
      <button type="button" className="text-link" onClick={() => { setComparisonExpanded(true); focusPanel('comparison'); }}>비교 확인</button>
    </p>}

    {!sample && <>
      <div ref={panels.settingsPanel} id="recommendation-settings-panel" className="priority-disclosure-panel" tabIndex={-1} hidden={hasCandidates && !settingsExpanded}>
        {hasCandidates && <div className="priority-disclosure-heading">
          <h2>추천 설정</h2>
          <button type="button" className="text-link" onClick={() => { setSettingsExpanded(false); panels.settingsTrigger.current?.focus(); }}>설정 닫기<X size={14} /></button>
        </div>}
        <RecommendationPanel project={project} enabled={canAnalyze} state={recommendations} transcript={props.transcriptJob} onSourceReady={props.onSourceReady} onInput={props.onInput} />
      </div>
      <div ref={panels.comparisonPanel} id="recommendation-comparison-panel" className="priority-disclosure-panel" tabIndex={-1} hidden={!comparisonExpanded}>
        <div className="priority-disclosure-heading">
          <h2>목적별 비교</h2>
          <button type="button" className="text-link" onClick={() => { setComparisonExpanded(false); panels.comparisonTrigger.current?.focus(); }}>비교 닫기<X size={14} /></button>
        </div>
        <RecommendationComparison state={comparison} currentJob={job} disabled={!editable} onPreview={props.onPreview} onAdopt={props.onAdopt} />
        {!comparison.history.length && !comparison.draft.length && !comparison.error && !comparison.loading
          && <p className="muted">목적별로 추천받은 결과를 저장해 비교할 수 있어요.</p>}
      </div>
    </>}

    {batch.selected > 0 && <div className="candidate-selection-bar" aria-label="선택한 후보 작업">
      <span><b>{batch.selected}개 선택</b><small>새 클립 {batch.newCandidates.length}개 · 이미 보관 {batch.existing}개</small></span>
      <button className="text-link" onClick={() => { setSelectedIds([]); setSelectionNotice('선택을 해제했어요.'); }}>선택 해제</button>
      <button className="btn primary" disabled={!editable || !!selectionSourceIssue} onClick={props.onAdoptSelected}>선택한 후보 보관<ArrowRight size={14} /></button>
      <button type="button" className="btn secondary"
        disabled={!editable || !canAnalyze || !sceneSource || !!selectionSourceIssue || selectedCandidates.length > 20}
        title={sceneIssue || undefined} onClick={props.onPrepareScenes}>선택 장면으로 설정<Layers3 size={14} /></button>
      {sceneIssue && <DisabledReason>{sceneIssue}</DisabledReason>}
    </div>}
    {batch.selected > 0 && selectionSourceIssue && <p className="field-error" role="alert">{selectionSourceIssue}</p>}

    {hasCandidates && (visible.length
      ? <div className={'v3-candidate-grid hub-candidate-collection' + (layout === 'list' ? ' is-list' : '')}>
        {visible.map(candidate => <CandidateCard key={candidate.id} project={project} candidate={candidate} layout={layout}
          saved={clips.some(clip => matchesCandidate(clip, candidate))} selected={selectedIds.includes(candidate.id)}
          sourceIssue={recommendationSourceIssue(candidate, sceneSource)} editable={editable} posterSourceVersion={props.posterSourceVersion}
          onToggle={() => props.onToggle(candidate.id)} onPreview={() => props.onPreview(candidate)}
          onEvidence={start => props.onEvidence(candidate, start)} onAdopt={() => props.onAdopt(candidate)} onHide={() => props.onHide(candidate.id)} />)}
      </div>
      : filtered && available.length > 0
        ? <div className="v3-hub-empty">
          <Search size={32} /><h3>조건에 맞는 후보가 없어요</h3><p>검색어나 근거 유형·길이를 바꿔보세요.</p>
          <button className="btn secondary" onClick={() => changeFilters(DEFAULT_CANDIDATE_FILTERS)}>검색·필터 초기화<RotateCcw size={14} /></button>
        </div>
        : <div className="v3-hub-empty">
          <ScanLine size={32} /><h3>모든 후보를 숨겼어요</h3>
          <p>{sample ? '숨긴 후보를 복구하거나 직접 클립을 만들 수 있어요.' : '숨긴 후보를 복구하거나 원본에서 직접 구간을 선택하세요.'}</p>
          <button className="btn secondary" onClick={props.onOpenSource}>전체 영상 보기<ArrowRight size={14} /></button>
        </div>)}

    {props.hiddenCount > 0 && <button className="v3-restore-link" onClick={props.onRestoreHidden}><RotateCcw size={14} />숨긴 후보 {props.hiddenCount}개 복구</button>}

    {!hasCandidates && <div className="priority-candidate-empty">
      <p>{recommendations.result?.emptyReason || '목적을 입력해 추천을 시작하거나 원본에서 직접 구간을 선택하세요.'}</p>
      <button type="button" className="text-link" onClick={props.onOpenSource}>전체 영상 보기<ArrowRight size={14} /></button>
    </div>}
  </>;
}
