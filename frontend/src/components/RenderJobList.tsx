import { useEffect, useRef, useState } from 'react';
import './render-job-list.css';
import { activeRenderJob, renderJobMessage, renderJobsApi, type RenderJob } from '../services/media-render';

const POLL_MS = 3000;

/**
 * 서버에서 진행 중인 MP4 출력 작업. 창을 닫거나 다른 화면으로 옮겨도 출력은 계속되므로
 * 여기서 진행 상황을 보고 취소할 수 있다. 끝난 출력은 출력 기록(render-results)에 남는다.
 */
export function RenderJobList({ projectId, enabled, onSettled, empty }: {
  projectId: string; enabled: boolean;
  /** 진행 중이던 작업이 끝났을 때(출력 기록을 다시 불러오도록). */
  onSettled?: () => void;
  /** 진행 중인 작업이 없을 때 보여줄 내용. 없으면 아무것도 그리지 않는다. */
  empty?: React.ReactNode;
}) {
  const [jobs, setJobs] = useState<RenderJob[]>([]);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState<string | null>(null);
  const settled = useRef(onSettled); settled.current = onSettled;
  const known = useRef(new Set<string>());
  const [tick, setTick] = useState(0);

  useEffect(() => {
    if (!enabled) { setJobs([]); return; }
    const abort = new AbortController();
    let timer: ReturnType<typeof setTimeout> | undefined;
    const load = () => {
      void renderJobsApi.list(projectId, abort.signal).then(value => {
        if (abort.signal.aborted) return;
        const active = value.jobs.filter(activeRenderJob);
        // 이전에 진행 중이던 작업이 끝났으면 출력 기록을 새로 고친다.
        if ([...known.current].some(id => !active.some(job => job.id === id))) settled.current?.();
        known.current = new Set(active.map(job => job.id));
        setJobs(active); setError('');
        if (active.length) timer = setTimeout(load, POLL_MS);
      }).catch(reason => {
        if (abort.signal.aborted) return;
        // 이 기능이 없는 출력 환경(로컬 출력)에서는 목록 자체를 숨긴다.
        if (reason?.status === 404) { setJobs([]); return; }
        setError(reason instanceof Error ? reason.message : '진행 중인 출력을 확인하지 못했어요.');
        timer = setTimeout(load, POLL_MS * 2);
      });
    };
    load();
    return () => { abort.abort(); if (timer) clearTimeout(timer); };
  }, [projectId, enabled, tick]);

  const cancel = async (job: RenderJob) => {
    setBusy(job.id);
    try { await renderJobsApi.cancel(projectId, job.id); setTick(value => value + 1); }
    catch (reason) { setError(reason instanceof Error ? reason.message : '출력을 취소하지 못했어요.'); }
    finally { setBusy(null); }
  };

  if (!enabled) return null;
  if (!jobs.length && !error) return <>{empty ?? null}</>;
  return <div className="render-job-list">
    {jobs.map(job => <div className="history-row render-job-row" key={job.id}>
      <span>
        <b>{job.displayName}</b> · {renderJobMessage(job)}
        {job.warning && <small className="v3-tool-footnote"> ({job.warning.message})</small>}
      </span>
      {job.state === 'running' && job.stage === 'encoding'
        ? <progress aria-label={job.displayName + ' 출력 진행'} value={job.progress} max={1} />
        : <progress aria-label={job.displayName + ' 출력 진행'} />}
      <button type="button" className="text-link" disabled={busy === job.id} onClick={() => void cancel(job)}
        title={busy === job.id ? '취소 요청을 보내는 중이에요.' : undefined}>{busy === job.id ? '취소 중…' : '출력 취소'}</button>
    </div>)}
    {error && <p className="field-error" role="alert">{error}</p>}
  </div>;
}
