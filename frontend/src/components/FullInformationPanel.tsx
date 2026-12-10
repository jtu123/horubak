import { useState } from 'react';
import type { Project } from '../types';
import type { FullSource } from '../full-tracking-model';
import type { InformationAnalysis } from '../information-layout';
import { formatTime } from '../lib';
import { manualEdit } from '../workspace-model';
import { activeInformationJob, resumableInformationJob } from '../services/information-jobs';
import { useInformationJobs } from '../services/useInformationJobs';
import { Modal } from './Modal';
import { VideoPreview } from './VideoPreview';
import '../styles/information.css';

const labels = { queued: '분석 대기', running: '전체 자료 분석 중', cancelling: '중단 요청 처리 중', cancelled: '전체 자료 분석 중단됨',
  interrupted: '실행이 중단됐어요', failed: '전체 자료 분석 실패', completed: '원본 전체 분석 완료' };

export function InformationWindowPreview({ project, source, result, initialTime, onClose }: {
  project: Project; source: FullSource; result: InformationAnalysis; initialTime: number; onClose: () => void;
}) {
  const [time, setTime] = useState(initialTime >= result.startSeconds && initialTime < result.endSeconds ? initialTime : result.startSeconds);
  const [playing, setPlaying] = useState(false);
  const close = () => { setPlaying(false); onClose(); };
  const edit = { ...manualEdit(source.duration), start: result.startSeconds, end: result.endSeconds, subtitleVisible: false,
    layout: 'full' as const, aspectRatio: source.width < source.height ? '9:16' as const : '16:9' as const };
  return <Modal title="자료 분석 구간 원본" onClose={close}>
    <p className="muted">원본 {formatTime(result.startSeconds)}–{formatTime(result.endSeconds)} · 편집 내용은 바뀌지 않습니다.</p>
    <VideoPreview project={{ ...project, duration: source.duration }} edit={edit} time={time} playing={playing}
      onTime={setTime} onPlaying={setPlaying} sourceVersion={source.uploadId} />
    <div className="modal-actions"><button type="button" className="btn secondary" onClick={close}>닫기</button></div>
  </Modal>;
}

export function FullInformationControls({ project, source, enabled, state, onPause }: {
  project: Project; source: FullSource | null; enabled: boolean; state: ReturnType<typeof useInformationJobs>; onPause: () => void;
}) {
  const job = state.job, result = state.window?.result;
  const identity = JSON.stringify([project.id, source?.uploadId, source?.generation, job?.id, state.windowStart, state.window?.digest]);
  const [draft, setDraft] = useState<{ key: string; value: string; error?: string } | null>(null);
  const [preview, setPreview] = useState<{ key: string; time: number } | null>(null);
  const busy = state.loading || state.operation !== null;
  const available = enabled && !!source, canGenerate = available && state.config?.enabled;
  const readyResult = result && source && job && result.sourceUploadId === source.uploadId && result.sourceGeneration === source.generation ? result : null;
  const open = (time: number) => { if (readyResult) { onPause(); setPreview({ key: identity, time }); } };
  return <section className="information-full-panel" aria-label="원본 전체 자료 분석" aria-busy={busy}>
    <h4>원본 전체</h4><p className="muted">완료한 구간을 보관하며 원본 전체를 순서대로 분석합니다.</p>
    {!job && <button type="button" className="btn secondary full" disabled={!canGenerate || busy} onClick={() => void state.start()}>
      {state.operation === 'start' ? '전체 분석 시작 중…' : '전체 원본 분석 시작'}</button>}
    {!available && <p className="muted">로그인과 서버에 보관된 원본이 필요합니다.</p>}
    {available && state.loading && <p className="muted" role="status">저장된 전체 분석을 확인하고 있어요.</p>}
    {available && state.config && !state.config.enabled && <p className="muted">전체 자료 분석의 새 작업이 꺼져 있어요. 저장된 구간은 확인할 수 있습니다.</p>}
    {state.error && <p className="field-error" role="alert">{state.error}</p>}
    <button type="button" className="text-link" disabled={!available || busy} onClick={state.reload}>전체 분석 다시 확인</button>
    {job && <>
      <p className="information-job-status" role="status">{labels[job.state]}</p>
      <progress aria-label="전체 자료 분석 진행률" value={job.processedSeconds} max={job.duration}/>
      <p className="muted">{formatTime(job.processedSeconds)} / {formatTime(job.duration)} · {job.completedChunks} / {job.totalChunks} 구간</p>
      {job.error && <p className="field-error" role="alert">{job.error.message}</p>}
      {activeInformationJob(job) && job.state !== 'cancelling' && <button type="button" className="btn secondary full" disabled={!available || busy} onClick={() => void state.cancel()}>
        {state.operation === 'cancel' ? '중단 요청 중…' : '전체 분석 중단'}</button>}
      {job.state === 'cancelling' && <p className="muted">처리 중인 창을 종료하고 있습니다. 완료한 구간은 유지됩니다.</p>}
      {resumableInformationJob(job) && <button type="button" className="btn secondary full" disabled={!canGenerate || busy} onClick={() => void state.resume()}>
        {state.operation === 'resume' ? '재개 요청 중…' : '전체 분석 재개'}</button>}
      {job.state === 'completed' && <p className="muted">클립의 자료 영역 분석에서 배치 결과를 확인할 수 있어요.</p>}
      <div className="information-window-navigation">
        <button type="button" className="text-link" disabled={state.windowStart <= 0} onClick={() => state.selectWindow(Math.max(0, state.windowStart - 60))}>이전 자료 구간</button>
        <button type="button" className="text-link" disabled={state.windowStart + 60 >= job.duration} onClick={() => state.selectWindow(state.windowStart + 60)}>다음 자료 구간</button>
      </div>
      <p className="muted">원본 {formatTime(state.windowStart)}–{formatTime(Math.min(state.windowStart + 60, job.duration))}</p>
      <form className="information-window-seek" onSubmit={event => { event.preventDefault(); const value = draft?.key === identity ? draft.value : String(state.windowStart); if (!value.trim() || !state.selectWindow(Number(value))) setDraft({ key: identity, value, error: '원본 길이보다 작은 시각을 입력해 주세요.' }); }}>
        <label>원본 확인 위치(초)<input type="number" className="text-input" required min={0} max={job.duration} step="any"
          value={draft?.key === identity ? draft.value : String(state.windowStart)} onChange={event => setDraft({ key: identity, value: event.target.value })}/></label>
        <button type="submit" className="btn secondary">구간 이동</button>
      </form>
      {draft?.key === identity && draft.error && <p className="field-error" role="alert">{draft.error}</p>}
      {state.windowLoading && <p className="muted" role="status">구간 자료 불러오는 중…</p>}
      {state.windowError && <p className="field-error" role="alert">{state.windowError}</p>}
      {!state.windowLoading && !state.windowError && state.window?.result === null && <p className="muted" role="status">아직 처리되지 않은 구간입니다.</p>}
      {readyResult && <>
        <button type="button" className="btn secondary full" onClick={() => open(readyResult.startSeconds)}>이 구간 원본 보기</button>
        {!readyResult.regions.length && <p className="muted">이 구간에서는 자료 영역을 찾지 못했습니다.</p>}
        <ul className="information-regions">{readyResult.regions.map(region => <li key={region.id}><button type="button" className="text-link" onClick={() => open(region.start)}>
          {formatTime(region.start)}–{formatTime(region.end)} · {region.kind === 'slide' ? '슬라이드' : region.kind === 'board' ? '칠판' : '화면 정보'}
        </button></li>)}</ul>
      </>}
    </>}
    {preview?.key === identity && readyResult && source && <InformationWindowPreview key={identity} project={project} source={source} result={readyResult}
      initialTime={preview.time} onClose={() => setPreview(null)}/>}
  </section>;
}

export function FullInformationPanel({ project, source, enabled, ownerId, initialTime, onPause }: {
  project: Project; source: FullSource | null; enabled: boolean; ownerId?: string; initialTime: number; onPause: () => void;
}) {
  const state = useInformationJobs(project, source, enabled, ownerId, initialTime);
  return <FullInformationControls key={JSON.stringify([ownerId, project.id, source?.uploadId, source?.generation])}
    project={project} source={source} enabled={enabled} state={state} onPause={onPause}/>;
}
