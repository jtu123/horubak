import { useEffect, useRef, useState } from 'react';
import type { Clip, Project } from '../types';
import type { FullSource } from '../full-tracking-model';
import { informationMatches, parseInformationAnalysis } from '../information-layout';
import type { InformationAnalysis } from '../information-layout';
import { request } from './api';

const path = (projectId: string) => `/api/information/projects/${encodeURIComponent(projectId)}`;
export const informationApi = {
  latest: async (projectId: string, clipId: string, signal?: AbortSignal) => {
    const value = await request<{ analysis: unknown }>(path(projectId) + '?clipId=' + encodeURIComponent(clipId), { signal });
    return value.analysis === null ? null : parseInformationAnalysis(value.analysis);
  },
  cancel: (projectId: string, clipId: string) => request(path(projectId) + '/cancel', { method: 'POST', body: JSON.stringify({ clipId }) }),
  analyze: async (projectId: string, clipId: string, signal?: AbortSignal) => {
    const value = await request<{ analysis: unknown }>(path(projectId) + '/analyze', { method: 'POST', body: JSON.stringify({ clipId }), signal }, 150000);
    return parseInformationAnalysis(value.analysis);
  },
};
export function useInformationAnalysis(project: Project | undefined, clip: Clip | undefined, source: FullSource | null,
  enabled: boolean, ownerId?: string) {
  const key = JSON.stringify([ownerId, project?.id, project?.sourceName, project?.fileSize, project?.duration, clip?.id, clip?.edit.start, clip?.edit.end, source?.uploadId, source?.generation]);
  const current = useRef(key); current.current = key;
  const action = useRef<AbortController | null>(null);
  const [record, setRecord] = useState<{ key: string; analysis: InformationAnalysis | null; error: string } | null>(null);
  const [pending, setPending] = useState<{ key: string; analyzing: boolean } | null>(null);
  const [reload, setReload] = useState(0);
  useEffect(() => {
    action.current?.abort(); const abort = new AbortController(); action.current = abort;
    if (!enabled || !project || !clip || project.source !== 'file') return () => abort.abort();
    setPending({ key, analyzing: false });
    void informationApi.latest(project.id, clip.id, abort.signal).then(analysis => {
      if (!abort.signal.aborted && current.current === key) setRecord({ key, analysis, error: '' });
    }).catch(error => {
      if (!abort.signal.aborted && current.current === key) setRecord({ key, analysis: null, error: error instanceof Error ? error.message : '자료 분석을 확인하지 못했어요.' });
    }).finally(() => { if (!abort.signal.aborted && current.current === key) setPending(null); });
    return () => abort.abort();
  }, [key, enabled, project?.id, clip?.id, reload]);
  const analyze = async () => {
    if (!enabled || !project || !clip || pending?.key === key) return;
    action.current?.abort(); const abort = new AbortController(); action.current = abort;
    setPending({ key, analyzing: true });
    try {
      const analysis = await informationApi.analyze(project.id, clip.id, abort.signal);
      if (!abort.signal.aborted && current.current === key) setRecord({ key, analysis, error: '' });
    } catch (error) {
      if (!abort.signal.aborted && current.current === key) setRecord({ key, analysis: null, error: error instanceof Error ? error.message : '자료를 분석하지 못했어요.' });
    } finally { if (!abort.signal.aborted && current.current === key) setPending(null); }
  };
  const cancel = async () => {
    if (!project || !clip || pending?.key !== key || !pending.analyzing) return;
    try { await informationApi.cancel(project.id, clip.id); }
    catch (error) { if (current.current === key) setRecord({ key, analysis: null, error: error instanceof Error ? error.message : '분석 중단을 요청하지 못했어요.' }); }
  };
  const analysis = record?.key === key && informationMatches(record.analysis, source, clip?.edit ?? { start: 0, end: 0 }) ? record.analysis : null;
  return { analysis, loading: pending?.key === key, analyzing: pending?.key === key && pending.analyzing,
    error: record?.key === key ? record.error : '', analyze, cancel, reload: () => { action.current?.abort(); setRecord(null); setPending(null); setReload(value => value + 1); } };
}
