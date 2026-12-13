import { recommendationEmptyMessage } from '../recommendation-empty-state';
import { useEffect, useId, useRef, useState } from 'react';
import { Search } from 'lucide-react';
import type { ContentSignal, Project } from '../types';
import { activeRecommendationJob } from '../services/recommendations';
import type { RecommendationInput } from '../services/recommendations';
import type { useRecommendations } from '../services/useRecommendations';
import { analysisBounds, formatAnalysisTimecode, readAnalysisRange } from '../recommendation-range';
import type { AnalysisRangeDraft } from '../recommendation-range';
import { formatSize, formatTime } from '../lib';
import { RecommendationRange } from './RecommendationRange';
import './recommendation-panel.css';
import './scene-workflow.css';

interface SearchDraft {
  query: string; focus: string; signals: ContentSignal[]; targetCount: number; range: AnalysisRangeDraft;
}
const signalLabels: Array<{ value: ContentSignal; label: string }> = [
  { value: 'visual', label: '화면' }, { value: 'speech', label: '말소리' }, { value: 'music', label: '효과음·음악' }, { value: 'screen', label: '슬라이드·화면 글자' },
];
const jobLabels = { queued: '분석 대기', running: '분석 중', cancelling: '중단 요청 중', cancelled: '분석 중단됨',
  interrupted: '실행 중단됨', failed: '분석 실패', completed: '분석 완료', partial: '일부 구간 분석됨', paused: '분석 일시중지' };

export function buildEventSearchInput(draft: SearchDraft, duration: number, rangeSupported: boolean):
  { input: RecommendationInput; error: null } | { input: null; error: string } {
  const fail = (error: string) => ({ input: null, error });
  const controls = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/u;
  if (!draft.query.trim() || draft.query.length > 1000 || controls.test(draft.query)) return fail('찾을 장면을 1~1,000자로 입력해 주세요.');
  if (draft.focus.length > 200 || controls.test(draft.focus)) return fail('관심 대상을 200자 이내로 입력해 주세요.');
  if (!Number.isSafeInteger(draft.targetCount) || draft.targetCount < 1 || draft.targetCount > 10) return fail('후보 수는 1~10개를 선택해 주세요.');
  if (draft.signals.length > 4 || new Set(draft.signals).size !== draft.signals.length
    || draft.signals.some(signal => !signalLabels.some(item => item.value === signal))
    || !draft.signals.some(signal => signal === 'visual' || signal === 'screen')) return fail('장면 또는 화면 근거를 포함해 주세요.');
  const selected = readAnalysisRange(draft.range, duration);
  if (selected.error) return fail(selected.error);
  if (draft.range.mode === 'custom' && !rangeSupported) return fail('분석 서버가 구간 지정을 지원하지 않아요. 전체 원본을 선택해 주세요.');
  return { input: { purpose: draft.query.trim(), ...(draft.focus.trim() ? { focus: draft.focus.trim() } : {}),
    signals: [...draft.signals], targetCount: draft.targetCount, ...(selected.range ? { analysisRange: selected.range } : {}) }, error: null };
}

export function SourceEventSearch({ project, enabled, state, onSourceReady, onInput, onResults }: {
  project: Project; enabled: boolean; state: ReturnType<typeof useRecommendations>;
  onSourceReady?: (id: string) => void; onInput?: (input: RecommendationInput) => void; onResults?: () => void;
}) {
  const id = useId();
  const file = useRef<HTMLInputElement>(null);
  const [query, setQuery] = useState(project.contentProfile?.purpose ?? '');
  const [focus, setFocus] = useState(project.contentProfile?.focus ?? '');
  const [signals, setSignals] = useState<ContentSignal[]>(['visual', 'speech']);
  const [targetCount, setTargetCount] = useState(5);
  const [range, setRange] = useState<AnalysisRangeDraft>({ mode: 'all', start: '00:00', end: formatAnalysisTimecode(project.duration) });
  const ready = useRef(onSourceReady); ready.current = onSourceReady;
  useEffect(() => { if (state.source) ready.current?.(state.source.uploadId); }, [project.id, state.source?.uploadId]);
  useEffect(() => {
    setQuery(project.contentProfile?.purpose ?? ''); setFocus(project.contentProfile?.focus ?? '');
    setSignals(['visual', 'speech']); setTargetCount(5);
    setRange({ mode: 'all', start: '00:00', end: formatAnalysisTimecode(project.duration) });
  }, [project.id]);
  if (project.source === 'sample') return null;
  const emptyMessage = recommendationEmptyMessage(state.result, state.job);
  const active = activeRecommendationJob(state.job);
  const busy = state.loading || state.operation !== null;
  const current = active ? state.job : null;
  const bounds = state.job ? analysisBounds(state.job.input.analysisRange, state.job.duration) : null;
  const currentRange: AnalysisRangeDraft = current && bounds ? { mode: current.input.analysisRange ? 'custom' : 'all',
    start: formatAnalysisTimecode(bounds.start), end: formatAnalysisTimecode(bounds.end) } : range;
  const draft = { query: current?.input.purpose ?? query, focus: current?.input.focus ?? (current ? '' : focus),
    signals: current?.input.signals ?? signals, targetCount: current?.input.targetCount ?? targetCount, range: currentRange };
  const prepared = buildEventSearchInput(draft, state.source?.duration ?? project.duration, state.analysisRangeVersion === 1);
  const candidateSeconds = prepared.input?.analysisRange ? Math.min(60, Number((prepared.input.analysisRange.endSeconds - prepared.input.analysisRange.startSeconds).toFixed(3))) : 60;
  const blocked = !enabled || !state.supported || state.configured !== true || busy || active;
  const generate = (chosen?: File) => {
    if (blocked || !prepared.input) return;
    onInput?.(prepared.input);
    void state.generate(prepared.input, chosen);
  };
  const submit = () => {
    if (blocked || !prepared.input) return;
    if (!state.source && !state.selectedFile) file.current?.click();
    else generate();
  };
  return <section className="recommendation-panel source-event-search" aria-label="원본에서 장면 찾기" aria-busy={busy}>
    <div className="scene-workflow-heading"><div><h2><Search size={17} />원본에서 장면 찾기</h2><p className="muted">찾을 장면을 입력하면 원본을 분석합니다.</p></div>
      <button type="button" className="text-link" disabled={!enabled || busy} onClick={state.reload}>다시 불러오기</button></div>
    <form onSubmit={event => { event.preventDefault(); submit(); }}>
      <p id={`${id}-interpretation`} className="muted">요청 원문을 분석에 전달합니다. 조건을 별도로 해석·확정한 결과는 아닙니다.</p>
      <div className="recommendation-fields">
        <label htmlFor={`${id}-query`}>찾을 장면<textarea id={`${id}-query`} maxLength={1000} rows={2} value={draft.query} aria-describedby={`${id}-interpretation`}
          disabled={busy || active} onChange={event => setQuery(event.target.value)} placeholder="예: 공격수가 슈팅하는 장면" /></label>
        <label htmlFor={`${id}-focus`}>관심 대상 <span className="muted">선택</span><input id={`${id}-focus`} maxLength={200} value={draft.focus}
          disabled={busy || active} onChange={event => setFocus(event.target.value)} placeholder="인물, 행동, 주제" /></label>
        <label htmlFor={`${id}-count`}>후보 수<select id={`${id}-count`} value={draft.targetCount} disabled={busy || active}
          onChange={event => setTargetCount(Number(event.target.value))}>{Array.from({ length: 10 }, (_, index) => <option key={index + 1} value={index + 1}>{index + 1}개</option>)}</select></label>
      </div>
      <RecommendationRange value={draft.range} duration={state.source?.duration ?? project.duration} supported={state.analysisRangeVersion === 1}
        disabled={busy || active} onChange={setRange} />
      <fieldset className="recommendation-signals" disabled={busy || active}><legend>활용할 근거</legend>{signalLabels.map(signal => <label key={signal.value}>
        <input type="checkbox" checked={draft.signals.includes(signal.value)} onChange={event => setSignals(value => event.target.checked
          ? [...value, signal.value] : value.filter(item => item !== signal.value))} />{signal.label}</label>)}</fieldset>
      {prepared.error && query.trim() && <p className="field-error">{prepared.error}</p>}
      <input ref={file} type="file" className="sr-only" accept="video/mp4,video/quicktime,.mp4,.mov" aria-label="검색할 원본 파일"
        disabled={blocked || !prepared.input} onChange={event => { const chosen = event.currentTarget.files?.[0]; event.currentTarget.value = ''; if (chosen) generate(chosen); }} />
      <div className="recommendation-actions"><button type="submit" className="btn primary" disabled={blocked || !prepared.input}>원본 분석 시작</button>
        {(state.result || state.candidates.length > 0) && onResults && <button type="button" className="btn secondary" onClick={onResults}>후보 보기</button>}
        <span className="muted">30~{candidateSeconds}초 후보</span></div>
    </form>
    {!enabled ? <p className="muted">로그인 후 원본 분석을 사용할 수 있어요.</p> : state.configured === false ? <p className="muted">{state.reason ?? '분석 서버 연결을 준비하고 있어요.'}</p> : null}
    {!state.supported && <p className="field-error">30초~10시간, 최대 4GiB의 MP4·MOV 원본을 지원합니다.</p>}
    {state.source && <p className="muted">{state.source.filename} · 서버 원본</p>}
    {state.operation === 'upload' && state.selectedFile && <div className="recommendation-progress"><span>{formatSize(state.uploadedBytes)} / {formatSize(state.selectedFile.size)}</span>
      <progress aria-label="검색 원본 업로드 진행" value={state.uploadedBytes} max={state.selectedFile.size} /><button type="button" className="text-link" onClick={state.stopUpload}>원본 전송 중단</button></div>}
    {state.operation === 'preparing' && <p role="status" className="muted">원본 확인 중…</p>}
    {state.operation === 'start' && <p role="status" className="muted">분석 요청 중…</p>}
    {state.job && bounds && <div className="recommendation-progress" data-search-job-id={state.job.id} data-search-job-version={state.job.resultVersion}>
      <strong role="status">{jobLabels[state.job.state]}</strong><span>전달한 요청 원문: {state.job.input.purpose}</span>
      <span>분석 범위 {state.job.input.analysisRange ? `${formatAnalysisTimecode(bounds.start)}–${formatAnalysisTimecode(bounds.end)}` : '전체 원본'}
        {' · '}{formatTime(bounds.end - bounds.start)}</span>
      <progress aria-label="장면 분석 완료 범위" value={state.job.analyzedRanges.reduce((sum, item) => sum + item.end - item.start, 0)} max={bounds.end - bounds.start} />
      {active && <button type="button" className="text-link" disabled={busy || state.job.state === 'cancelling'} onClick={() => void state.cancel()}>분석 중단</button>}
      {state.job.resumeAllowed && <button type="button" className="btn secondary" disabled={busy || state.configured !== true || !!state.job.input.analysisRange && state.analysisRangeVersion !== 1}
        onClick={() => void state.resume()}>저장된 지점부터 재개</button>}
      {state.job.error && <p className="field-error">{state.job.error.message}</p>}
    </div>}
    {state.result && <p className="muted" role="status" data-search-result-job-id={state.result.jobId} data-search-result-version={state.result.resultVersion}>
      {state.showingPrevious ? '이전 결과를 표시합니다' : '표시한 분석 결과'} · 버전 v{state.result.resultVersion} · 후보 {state.result.candidates.length}개
    </p>}
    {state.resultLoading && <p role="status" className="muted">분석 결과 불러오는 중…</p>}
    {emptyMessage && <p role="status" className="muted">{emptyMessage}</p>}
    {state.notice && <p role="status" className="muted">{state.notice}</p>}
    {state.error && <p role="alert" className="field-error">{state.error}</p>}
  </section>;
}
