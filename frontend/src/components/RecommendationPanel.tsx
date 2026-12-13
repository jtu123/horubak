import { recommendationEmptyMessage } from '../recommendation-empty-state';
import { DisabledReason } from './DisabledReason';
import { useEffect, useRef, useState } from 'react';
import type { ContentSignal, Project } from '../types';
import { activeRecommendationJob } from '../services/recommendations';
import type { RecommendationInput } from '../services/recommendations';
import type { useRecommendations } from '../services/useRecommendations';
import { formatSize, formatTime } from '../lib';
import { analysisBounds, formatAnalysisTimecode, readAnalysisRange } from '../recommendation-range';
import type { AnalysisRangeDraft } from '../recommendation-range';
import { RecommendationRange } from './RecommendationRange';
import { contentTypeLabel, purposeExamples, purposeSentence, purposeTooShort, replaceablePurpose } from '../content-presets';
import type { PurposeExample } from '../content-presets';
import './recommendation-panel.css';
import { usePurposeSuggestions } from '../services/usePurposeSuggestions';
import type { PurposeTranscript } from '../services/usePurposeSuggestions';

const stateLabels = { queued: '추천 대기', running: '추천 분석 중', cancelling: '중단 요청 중', cancelled: '추천 중단됨', interrupted: '실행 중단됨',
  failed: '추천 실패', completed: '추천 완료', partial: '일부 구간 분석됨', paused: '추천 일시중지' };
const signalLabels: Array<{ value: ContentSignal; label: string }> = [{ value: 'visual', label: '화면' }, { value: 'speech', label: '말소리' }, { value: 'music', label: '효과음·음악' }, { value: 'screen', label: '슬라이드·화면 글자' }];
export function RecommendationPanel({ project, enabled, state, transcript, onSourceReady, onInput }: {
  project: Project; enabled: boolean; state: ReturnType<typeof useRecommendations>; onSourceReady?: (id: string) => void; onInput?: (input: RecommendationInput) => void;
  /** 이 영상의 전체 전사 작업. 완료되면 영상 맞춤 목적 제안을 받는다. */
  transcript?: PurposeTranscript | null;
}) {
  const tailored = usePurposeSuggestions(project.id, transcript, enabled);
  // 저장된 목적이 없거나 "하이라이트" 같은 제작 방식 단어뿐이면, 영상 종류에 맞는 문장으로 보여 준다.
  const [purpose, setPurpose] = useState(() => purposeSentence(project.genre, project.contentProfile?.purpose));
  /** 직접 쓴 목적을 예시로 바꾸기 전에 확인받는 중인 예시 */
  const [pendingExample, setPendingExample] = useState<PurposeExample | null>(null);
  const [focus, setFocus] = useState(project.contentProfile?.focus ?? '');
  const [signals, setSignals] = useState<ContentSignal[]>(project.contentProfile?.signals?.length ? project.contentProfile.signals : ['visual', 'speech']);
  const [count, setCount] = useState(5); const file = useRef<HTMLInputElement>(null);
  const [rangeDraft, setRangeDraft] = useState<AnalysisRangeDraft>({ mode: 'all', start: '00:00', end: formatAnalysisTimecode(project.duration) });
  const callback = useRef(onSourceReady); callback.current = onSourceReady;
  useEffect(() => { if (state.source) callback.current?.(state.source.uploadId); }, [project.id, state.source?.uploadId]);
  useEffect(() => { setPurpose(purposeSentence(project.genre, project.contentProfile?.purpose)); setPendingExample(null); setFocus(project.contentProfile?.focus ?? '');
    setSignals(project.contentProfile?.signals?.length ? project.contentProfile.signals : ['visual', 'speech']); setCount(5);
    setRangeDraft({ mode: 'all', start: '00:00', end: formatAnalysisTimecode(project.duration) }); }, [project.id]);
  if (project.source === 'sample') return null;
  const emptyMessage = recommendationEmptyMessage(state.result, state.job);
  const active = activeRecommendationJob(state.job); const busy = state.loading || state.operation !== null;
  const sourceDuration = state.source?.duration ?? project.duration;
  const jobRange = state.job ? analysisBounds(state.job.input.analysisRange, state.job.duration) : null;
  const draft = active && state.job ? { mode: state.job.input.analysisRange ? 'custom' as const : 'all' as const,
    start: formatAnalysisTimecode(jobRange!.start), end: formatAnalysisTimecode(jobRange!.end) } : rangeDraft;
  const selected = readAnalysisRange(draft, sourceDuration);
  const rangeSupported = state.analysisRangeVersion === 1;
  const rangeValid = !selected.error && (draft.mode === 'all' || rangeSupported);
  const valid = purpose.trim().length > 0 && signals.some(signal => signal === 'visual' || signal === 'screen');
  const disabled = !enabled || !state.supported || state.configured !== true || busy || active;
  const generate = (chosen?: File) => {
    if (disabled || !valid || !rangeValid) return;
    const value: RecommendationInput = { purpose: purpose.trim(), ...(focus.trim() ? { focus: focus.trim() } : {}), signals, targetCount: count,
      ...(selected.range ? { analysisRange: selected.range } : {}) };
    onInput?.(value); void state.generate(value, chosen);
  };
  const submit = () => { if (disabled || !valid || !rangeValid) return; if (!state.source && !state.selectedFile) file.current?.click(); else generate(); };
  const examples = purposeExamples(project.genre);
  const typeLabel = contentTypeLabel(project.genre);
  const tailoredValue = tailored.state.status === 'ready' ? tailored.state.value
    : tailored.state.status === 'loading' || tailored.state.status === 'error' ? tailored.state.previous : null;
  const tailoredExamples: PurposeExample[] = (tailoredValue?.suggestions ?? []).map(item => ({ genre: project.genre ?? 'general', label: item.label, text: item.purpose }));
  const chooseExample = (example: PurposeExample) => {
    if (replaceablePurpose(purpose) || tailoredExamples.some(item => item.text === purpose.trim())) { setPurpose(example.text); setPendingExample(null); }
    else setPendingExample(example);
  };
  const rangeSeconds = (values: Array<{ start: number; end: number }>) => values.reduce((sum, range) => sum + range.end - range.start, 0);
  return <section className="recommendation-panel" aria-label="목적 기반 추천" aria-busy={busy}>
    <div className="recommendation-fields">
      <label>어떤 장면을 찾을까요?<textarea maxLength={1000} rows={2} value={purpose} disabled={busy || active} onChange={event => setPurpose(event.target.value)} placeholder="예: 핵심 개념을 설명하는 장면" /></label>
    </div>
    {tailored.state.status !== 'hidden' && <div className="purpose-examples purpose-tailored" role="group" aria-label="이 영상 맞춤 목적 제안" aria-busy={tailored.state.status === 'loading'}>
      <span className="purpose-examples-title">이 영상 맞춤</span>
      {tailored.state.status === 'waiting' && <span className="purpose-note">자막이 만들어지면 이 영상에 맞는 장면을 제안해 드려요.</span>}
      {tailored.state.status === 'loading' && !tailoredExamples.length && <span className="purpose-note" role="status">영상 내용을 살펴보는 중…</span>}
      {tailoredValue?.reason === 'LOW_SPEECH' && <span className="purpose-note">영상 속 말이 적어 맞춤 제안을 만들지 못했어요. 아래 일반 예시를 써 주세요.</span>}
      {tailoredExamples.map(example => <button key={example.text} type="button" className="purpose-chip" title={example.text}
        aria-pressed={purpose.trim() === example.text} disabled={busy || active} onClick={() => chooseExample(example)}>{example.label}</button>)}
      {tailored.state.status === 'error' && <span className="purpose-note" role="alert">{tailored.state.message}
        {' '}<button type="button" className="purpose-link" onClick={tailored.retry}>다시 시도</button></span>}
      {tailoredValue && !tailoredValue.reason && <button type="button" className="purpose-link" onClick={tailored.refresh}
        disabled={busy || active || tailored.state.status === 'loading' || tailoredValue.refreshesLeft <= 0}
        title={tailoredValue.refreshesLeft <= 0 ? '오늘은 이 영상의 제안을 더 받을 수 없어요. 내일 다시 시도해 주세요.' : undefined}>
        {tailored.state.status === 'loading' ? '새 제안 받는 중…' : `다른 제안 받기 (오늘 ${tailoredValue.refreshesLeft}번 남음)`}</button>}
    </div>}
    <div className="purpose-examples" role="group" aria-label="제작 목적 예시">
      <span className="purpose-examples-title">{typeLabel} 예시</span>
      {examples.slice(0, 3).map(example => <button key={example.text} type="button" className="purpose-chip" title={example.text}
        aria-pressed={purpose.trim() === example.text} disabled={busy || active} onClick={() => chooseExample(example)}>{example.label}</button>)}
      <details className="purpose-examples-more">
        <summary>다른 종류 예시 보기</summary>
        <div>{examples.slice(3).map(example => <button key={example.text} type="button" className="purpose-chip" title={example.text}
          aria-pressed={purpose.trim() === example.text} disabled={busy || active} onClick={() => chooseExample(example)}>
          {contentTypeLabel(example.genre)} · {example.label}</button>)}</div>
      </details>
    </div>
    {pendingExample && <div className="purpose-replace" role="alert">
      <span>직접 쓴 문장을 “{pendingExample.label}” 예시로 바꿀까요?</span>
      <button type="button" className="btn secondary" onClick={() => { setPurpose(pendingExample.text); setPendingExample(null); }}>바꾸기</button>
      <button type="button" className="text-link" onClick={() => setPendingExample(null)}>그대로 두기</button>
    </div>}
    {purposeTooShort(purpose) && <p className="purpose-hint" role="status">무엇을, 어디까지 담을지 적으면 추천이 정확해져요. 예: “{examples[0].text}”</p>}
    <details className="recommendation-advanced">
      <summary>고급 설정 (선택)</summary>
      <div className="recommendation-fields">
      <label>특히 보고 싶은 사람·물건 <span className="muted">선택</span><input maxLength={200} value={focus} disabled={busy || active} onChange={event => setFocus(event.target.value)} placeholder="인물, 동작, 주제" /></label>
      <label>찾을 장면 수<select value={count} disabled={busy || active} onChange={event => setCount(Number(event.target.value))}>{Array.from({ length: 10 }, (_, index) => <option key={index + 1} value={index + 1}>{index + 1}개</option>)}</select></label>
      </div>
      <RecommendationRange value={draft} duration={sourceDuration} supported={rangeSupported} disabled={busy || active} onChange={setRangeDraft} />
      <fieldset className="recommendation-signals" disabled={busy || active}><legend>AI가 참고할 것</legend>{signalLabels.map(signal => <label key={signal.value}><input type="checkbox" checked={signals.includes(signal.value)} onChange={event => setSignals(current => event.target.checked ? [...current, signal.value] : current.filter(value => value !== signal.value))} />{signal.label}</label>)}</fieldset>
    </details>
    {!valid && <p className="field-error">찾을 장면을 적고, 고급 설정의 “AI가 참고할 것”에서 화면 또는 슬라이드를 하나 이상 골라 주세요.</p>}
    <input ref={file} className="sr-only" type="file" accept="video/mp4,video/quicktime,.mp4,.mov" aria-label="추천할 원본 파일" disabled={disabled || !valid || !rangeValid}
      onChange={event => { const chosen = event.currentTarget.files?.[0]; event.currentTarget.value = ''; if (chosen) generate(chosen); }} />
    <div className="recommendation-actions"><button type="button" className="btn primary" disabled={disabled || !valid || !rangeValid} onClick={submit}>{state.operation === 'upload' ? '원본 업로드 중…' : state.operation === 'preparing' ? '원본 확인 중…' : state.operation === 'start' ? '추천 시작 중…' : 'AI 추천 받기'}</button>
      <span className="muted">후보 30~{selected.range ? Math.min(60, Number((selected.range.endSeconds - selected.range.startSeconds).toFixed(3))) : 60}초</span><button type="button" className="text-link" disabled={!enabled || busy} onClick={state.reload}>다시 불러오기</button></div>
    {enabled && active && <DisabledReason>추천이 진행 중입니다. 끝나거나 중단한 뒤 다시 시작할 수 있습니다.</DisabledReason>}
    {enabled && !active && !rangeValid && <DisabledReason>{selected.error || '이 추천 서버는 분석 범위 지정을 지원하지 않습니다. 전체 원본으로 선택해 주세요.'}</DisabledReason>}
    {!enabled ? <p className="muted">로그인 후 추천을 사용할 수 있어요.</p> : state.configured === false ? <p className="muted">{state.reason ?? '추천 분석 서버의 연결을 준비하고 있어요.'}</p> : null}
    {!state.supported && <p className="field-error">30초~10시간, 최대 4GiB의 MP4·MOV 원본을 지원합니다.</p>}
    {state.source && <p className="muted">{state.source.filename} · 서버 원본 사용</p>}
    {state.operation === 'upload' && state.selectedFile && <div className="recommendation-progress"><span>{formatSize(state.uploadedBytes)} / {formatSize(state.selectedFile.size)}</span><progress aria-label="추천 원본 업로드 진행" value={state.uploadedBytes} max={state.selectedFile.size} /><button type="button" className="text-link" onClick={state.stopUpload}>원본 전송 중단</button></div>}
    {state.job && jobRange && <div className="recommendation-progress" data-recommendation-job-id={state.job.id} data-result-version={state.job.resultVersion}
      data-analysis-start={jobRange.start} data-analysis-end={jobRange.end} data-analysis-duration={jobRange.end - jobRange.start}><strong role="status">{stateLabels[state.job.state]}</strong>
      <span className="recommendation-job-range">분석 범위 {state.job.input.analysisRange ? `${formatAnalysisTimecode(jobRange.start)}–${formatAnalysisTimecode(jobRange.end)}` : '전체 원본'}</span>
      <span>근거 조사 {formatTime(rangeSeconds(state.job.scanRanges))} · 분석 성공 {formatTime(rangeSeconds(state.job.analyzedRanges))} / {formatTime(jobRange.end - jobRange.start)}</span>
      <progress aria-label="추천 분석 완료 범위" value={rangeSeconds(state.job.analyzedRanges)} max={jobRange.end - jobRange.start} />
      {state.job.failedRanges.length > 0 && <p className="muted">분석하지 못한 구간 {state.job.failedRanges.length}개</p>}
      {active && <button type="button" className="text-link" disabled={busy || state.job.state === 'cancelling'} onClick={() => void state.cancel()}>추천 중단</button>}
      {state.job.resumeAllowed && <button type="button" className="btn secondary" disabled={busy || state.configured !== true || !!state.job.input.analysisRange && !rangeSupported} onClick={() => void state.resume()}>저장된 지점부터 재개</button>}
      {state.job.error && <p className="field-error">{state.job.error.message}</p>}</div>}
    {state.showingPrevious && <p className="muted">{active ? '새 추천을 분석하는 동안 이전 후보를 표시합니다.' : '저장된 이전 추천 결과를 표시합니다.'}</p>}
    {state.result?.evaluation && <div className="recommendation-evaluation" aria-label="표시한 후보 평가" role="status"
      data-evaluation-job-id={state.result.jobId} data-evaluation-result-version={state.result.resultVersion}>
      {state.showingPrevious && <p className="muted">이전 추천 결과 · 버전 v{state.result.resultVersion}</p>}
      <p><strong>{state.showingPrevious && '이전 추천 · '}{state.result.evaluation.state === 'completed' ? '목적 평가 완료' : state.result.evaluation.state === 'partial' ? '일부 후보 평가됨' : '목적 적합도 미평가'}</strong> · {state.result.evaluation.purpose}</p>
      <p className="muted">평가 {state.result.evaluation.coverage.evaluated} / 전체 {state.result.evaluation.coverage.total}개
        {' · '}미평가 {state.result.evaluation.coverage.unevaluated}개
        {' · '}중복 정리 {state.result.evaluation.coverage.duplicates}개
        {' · '}목표 개수 제한 {state.result.evaluation.coverage.targetLimited}개</p>
      {state.result.evaluation.coverage.truncatedPairs && <p className="muted">비교 한도에 도달해 일부 후보 쌍은 중복 여부를 확인하지 못했어요.</p>}
    </div>}
    {state.resultLoading && <p role="status" className="muted">추천 장면 불러오는 중…</p>}
    {emptyMessage && <p className="muted" role="status">{emptyMessage}</p>}
    {state.notice && <p className="muted" role="status">{state.notice}</p>}{state.error && <p className="field-error" role="alert">{state.error}</p>}
  </section>;
}
