import { useEffect, useRef, useState } from 'react';
import type { Project } from '../types';
import type { FullSource } from '../full-tracking-model';
import { activeInformationJob, informationJobsApi, requireInformationJobSource } from './information-jobs';
import type { InformationFullConfig, InformationFullJob, InformationFullWindow } from './information-jobs';

type Operation = 'start' | 'cancel' | 'resume';
interface Remote { key: string; config: InformationFullConfig | null; job: InformationFullJob | null; loading: boolean; error: string }
const unavailable: InformationFullConfig = { enabled: false, protocol: 'information-full-v1', chunkSeconds: 60, sampleFps: 2, maxSourceSeconds: 36000, maxSourceBytes: 4294967296 };
const failure = (error: unknown) => error instanceof Error ? error.message : '전체 자료 분석을 확인하지 못했어요.';
const missingRoute = (error: unknown) => !!error && typeof error === 'object' && 'status' in error && [404, 501].includes(Number(error.status));
function windowStart(time: number, duration: number) {
  if (!Number.isFinite(time) || !Number.isFinite(duration) || duration <= 0) return 0;
  return time >= duration ? Math.max(0, Math.ceil(duration / 60) - 1) * 60 : Math.floor(Math.max(0, time) / 60) * 60;
}

export function useInformationJobs(project: Project | undefined, source: FullSource | null, enabled: boolean, ownerId?: string, initialTime = 0) {
  const ready = enabled && project?.source === 'file' && !!source;
  const key = JSON.stringify([ownerId, project?.id, project?.source, project?.sourceName, project?.fileSize, project?.duration,
    source?.uploadId, source?.generation, source?.duration, source?.size, source?.checksum, ready]);
  const active = useRef(key); active.current = key;
  const version = useRef(0), action = useRef<{ key: string; abort: AbortController } | null>(null);
  const [remote, setRemote] = useState<Remote>({ key: '', config: null, job: null, loading: false, error: '' });
  const [operation, setOperation] = useState<{ key: string; value: Operation } | null>(null);
  const [reload, setReload] = useState(0);
  const [cursor, setCursor] = useState<{ key: string; time: number } | null>(null);
  const [record, setRecord] = useState<{ key: string; data: InformationFullWindow | null; loading: boolean; error: string } | null>(null);
  const current = remote.key === key ? remote : null;
  const job = current?.job ?? null, start = cursor?.key === key ? cursor.time : windowStart(initialTime, source?.duration ?? 0);
  const readKey = JSON.stringify([key, job?.id, start]);
  const activeRead = useRef(readKey); activeRead.current = readKey;

  useEffect(() => {
    const abort = new AbortController(); action.current?.abort.abort(); action.current = null; version.current += 1;
    setOperation(null); setRecord(null); setCursor({ key, time: windowStart(initialTime, source?.duration ?? 0) });
    setRemote({ key, config: null, job: null, loading: ready, error: '' });
    if (ready && project && source) void (async () => {
      let config: InformationFullConfig;
      try { config = await informationJobsApi.config(project.id, abort.signal); }
      catch (error) {
        if (!missingRoute(error)) throw error;
        if (!abort.signal.aborted && active.current === key) setRemote({ key, config: unavailable, job: null, loading: false, error: '' });
        return;
      }
      const next = await informationJobsApi.latest(project.id, abort.signal);
      if (next) requireInformationJobSource(next, source);
      if (!abort.signal.aborted && active.current === key) setRemote({ key, config, job: next, loading: false, error: '' });
    })().catch(error => {
      if (!abort.signal.aborted && active.current === key) setRemote({ key, config: null, job: null, loading: false, error: failure(error) });
    });
    return () => { abort.abort(); action.current?.abort.abort(); version.current += 1; };
  }, [key, ready, reload]);

  useEffect(() => {
    if (!ready || !project || !source || !job || !activeInformationJob(job) || operation?.key === key) return;
    const abort = new AbortController(), serial = version.current, id = job.id;
    let timer: ReturnType<typeof setTimeout>;
    const poll = async () => {
      try {
        const next = await informationJobsApi.status(project.id, id, abort.signal); requireInformationJobSource(next, source);
        if (!abort.signal.aborted && active.current === key && version.current === serial) {
          setRemote(old => old.key === key && old.job?.id === id ? { ...old, job: next, error: '' } : old);
        }
      } catch (error) {
        if (!abort.signal.aborted && active.current === key && version.current === serial) setRemote(old => old.key === key ? { ...old, error: failure(error) } : old);
      }
      if (!abort.signal.aborted && version.current === serial) timer = setTimeout(() => void poll(), 2500);
    };
    timer = setTimeout(() => void poll(), 1500);
    return () => { abort.abort(); clearTimeout(timer); };
  }, [key, ready, job?.id, job?.state, operation]);

  useEffect(() => {
    if (!ready || !project || !source || !job || record?.key === readKey && record.data?.result) return;
    const abort = new AbortController(), expected = readKey;
    setRecord({ key: expected, data: null, loading: true, error: '' });
    void informationJobsApi.window(project.id, job.id, start, abort.signal).then(data => {
      requireInformationJobSource(data.job, source);
      if (!abort.signal.aborted && active.current === key && activeRead.current === expected) setRecord({ key: expected, data, loading: false, error: '' });
    }).catch(error => {
      if (!abort.signal.aborted && active.current === key && activeRead.current === expected) setRecord({ key: expected, data: null, loading: false, error: failure(error) });
    });
    return () => abort.abort();
  }, [key, ready, job?.id, job?.completedChunks, start, reload]);

  const perform = async (value: Operation) => {
    if (!ready || !project || !source || !current?.config || value !== 'cancel' && !current.config.enabled || current.loading || action.current?.key === key) return;
    if (value === 'start' && job || value !== 'start' && !job) return;
    const abort = new AbortController(), serial = ++version.current;
    action.current = { key, abort }; setOperation({ key, value });
    setRemote(old => old.key === key ? { ...old, error: '' } : old);
    const valid = () => !abort.signal.aborted && active.current === key && version.current === serial;
    try {
      const next = value === 'start' ? await informationJobsApi.create(project.id, abort.signal)
        : value === 'cancel' ? await informationJobsApi.cancel(project.id, job!.id, abort.signal) : await informationJobsApi.resume(project.id, job!.id, abort.signal);
      requireInformationJobSource(next, source);
      if (valid()) setRemote(old => old.key === key ? { ...old, job: next } : old);
    } catch (error) {
      if (valid()) {
        setRemote(old => old.key === key ? { ...old, error: failure(error) } : old);
        // A timed-out request may already be queued. Reconcile instead of claiming cancellation.
        try {
          const next = job ? await informationJobsApi.status(project.id, job.id, abort.signal) : await informationJobsApi.latest(project.id, abort.signal);
          if (next) requireInformationJobSource(next, source);
          if (valid()) setRemote(old => old.key === key ? { ...old, job: next } : old);
        } catch { /* Keep the original error and offer an explicit read-only refresh. */ }
      }
    } finally {
      if (valid()) { action.current = null; setOperation(null); }
    }
  };
  return { config: current?.config ?? null, job, loading: current?.loading ?? ready, error: current?.error ?? '',
    operation: operation?.key === key ? operation.value : null,
    windowStart: start, window: record?.key === readKey ? record.data : null, windowLoading: record?.key === readKey && record.loading,
    windowError: record?.key === readKey ? record.error : '',
    selectWindow: (time: number) => {
      if (!source || !Number.isFinite(time) || time < 0 || time >= source.duration) return false;
      setCursor({ key, time: windowStart(time, source.duration) }); return true;
    },
    start: () => perform('start'), cancel: () => perform('cancel'), resume: () => perform('resume'),
    reload: () => { action.current?.abort.abort(); action.current = null; version.current += 1; setOperation(null); setRecord(null); setReload(old => old + 1); },
  };
}
