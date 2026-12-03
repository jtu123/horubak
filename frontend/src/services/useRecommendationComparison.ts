import { useEffect, useRef, useState } from 'react';
import type { FullSource } from '../full-tracking-model';
import type { Candidate, Project } from '../types';
import { ApiError } from './api';
import { recommendationCandidates, recommendationsApi, requireRecommendationSource } from './recommendations';
import type { RecommendationJob, RecommendationResult } from './recommendations';
import { automaticComparisonGroups, comparisonReferenceKey, recommendationComparisonApi } from './recommendation-comparison';
import type { ComparisonReference, RecommendationComparison } from './recommendation-comparison';

export interface CandidateGroup {
  reference: ComparisonReference;
  job: RecommendationJob | null;
  result: RecommendationResult | null;
  candidates: Candidate[];
  error: string;
}
const message = (reason: unknown) => reason instanceof Error ? reason.message : '후보 그룹을 불러오지 못했어요.';
const sameGroups = (left: ComparisonReference[], right: ComparisonReference[]) => JSON.stringify(left) === JSON.stringify(right);

export async function loadCandidateGroup(projectId: string, reference: ComparisonReference, source: FullSource, signal: AbortSignal): Promise<CandidateGroup> {
  const job = await recommendationsApi.status(projectId, reference.jobId, signal);
  requireRecommendationSource(job, source);
  const result = await recommendationsApi.result(projectId, job, signal, reference.resultVersion);
  return { reference, job, result, candidates: recommendationCandidates(result, job), error: '' };
}

export function useRecommendationComparison(project: Project | undefined, enabled: boolean, ownerId: string | undefined,
  source: FullSource | null, latestJob: RecommendationJob | null, latestResult: RecommendationResult | null) {
  const key = project && source ? JSON.stringify([ownerId, project.id, source.uploadId, source.generation]) : '';
  const active = useRef(key); active.current = key;
  const [saved, setSaved] = useState<RecommendationComparison | null>(null);
  const [loadedKey, setLoadedKey] = useState('');
  const [draft, setDraft] = useState<ComparisonReference[]>([]);
  const [history, setHistory] = useState<RecommendationJob[]>([]);
  const [groups, setGroups] = useState<CandidateGroup[]>([]);
  const [loading, setLoading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [groupsLoading, setGroupsLoading] = useState(false);
  const [error, setError] = useState('');
  const [sourceChanged, setSourceChanged] = useState(false);
  const [notice, setNotice] = useState('');
  const [reload, setReload] = useState(0);
  const operation = useRef<AbortController | null>(null);
  const autoHandled = useRef('');
  const dirty = !!saved && !sameGroups(saved.groups, draft);

  useEffect(() => {
    const abort = new AbortController(), expected = key;
    operation.current?.abort();
    autoHandled.current = '';
    setLoadedKey(''); setSaved(null); setDraft([]); setHistory([]); setGroups([]); setError(''); setSourceChanged(false); setNotice(''); setSaving(false);
    setLoading(!!key && enabled);
    if (key && enabled && project && source) void Promise.all([
      recommendationComparisonApi.get(project.id, abort.signal), recommendationComparisonApi.history(project.id, abort.signal),
    ]).then(([comparison, jobs]) => {
      if (abort.signal.aborted || active.current !== expected) return;
      if (comparison.sourceUploadId !== source.uploadId) throw new Error('저장한 비교 조합의 원본이 달라요. 현재 원본을 다시 확인해 주세요.');
      jobs.forEach(job => requireRecommendationSource(job, source));
      setLoadedKey(expected); setSaved(comparison); setDraft(comparison.groups); setHistory(jobs);
    }).catch(reason => { if (!abort.signal.aborted && active.current === expected) {
      setError(message(reason)); setSourceChanged(reason instanceof ApiError && reason.code === 'SOURCE_CHANGED');
    } })
      .finally(() => { if (!abort.signal.aborted && active.current === expected) setLoading(false); });
    return () => { abort.abort(); operation.current?.abort(); };
  }, [key, enabled, reload]);

  const signature = draft.map(comparisonReferenceKey).join(',');
  useEffect(() => {
    const abort = new AbortController(), expected = key;
    if (!enabled || !project || !source || !key) return;
    setGroupsLoading(draft.length > 0);
    setGroups(current => current.filter(group => draft.some(ref => comparisonReferenceKey(ref) === comparisonReferenceKey(group.reference))));
    void Promise.all(draft.map(async reference => {
      try {
        return await loadCandidateGroup(project.id, reference, source, abort.signal);
      } catch (reason) {
        return { reference, job: null, result: null, candidates: [], error: message(reason) };
      }
    })).then(next => {
      if (!abort.signal.aborted && active.current === expected) setGroups(next);
    }).finally(() => { if (!abort.signal.aborted && active.current === expected) setGroupsLoading(false); });
    return () => abort.abort();
  }, [key, enabled, signature]);

  const save = async (next = draft, automatic = false) => {
    if (!project || !source || !saved || loadedKey !== key || saved.sourceUploadId !== source.uploadId || saving || operation.current) return;
    const abort = new AbortController(), expected = key;
    operation.current = abort; setSaving(true); setError(''); setNotice('');
    try {
      const comparison = await recommendationComparisonApi.save(project.id, { sourceUploadId: source.uploadId, version: saved.version, groups: next }, abort.signal);
      if (abort.signal.aborted || active.current !== expected) return;
      if (comparison.sourceUploadId !== source.uploadId || !sameGroups(comparison.groups, next)) throw new Error('저장한 후보 그룹이 요청과 달라요. 다시 불러와 주세요.');
      setSaved(comparison); setDraft(comparison.groups);
      setNotice(automatic ? '새 결과를 비교 그룹에 저장했어요.' : '비교 조합을 저장했어요.');
    } catch (reason) {
      if (!abort.signal.aborted && active.current === expected) setError(message(reason));
    } finally {
      if (operation.current === abort) operation.current = null;
      if (active.current === expected) setSaving(false);
    }
  };

  useEffect(() => {
    if (!latestJob || !latestResult || latestJob.id !== latestResult.jobId || !source || !saved || loading || saving || dirty || error) return;
    const nextRef = { jobId: latestJob.id, resultVersion: latestResult.resultVersion };
    const token = key + comparisonReferenceKey(nextRef) + ':' + latestJob.state;
    if (autoHandled.current === token) return;
    try { requireRecommendationSource(latestJob, source); }
    catch (reason) { setError(message(reason)); return; }
    autoHandled.current = token;
    setHistory(current => [latestJob, ...current.filter(job => job.id !== latestJob.id)].slice(0, 100));
    const next = automaticComparisonGroups(saved, latestJob, latestResult);
    if (next !== saved.groups) void save(next, true);
  }, [key, latestJob?.id, latestJob?.state, latestResult?.jobId, latestResult?.resultVersion, saved, loading, saving, dirty, error]);

  const select = (slot: number, value: string) => {
    if (saving) return;
    const [jobId, rawVersion] = value.split(':');
    const job = history.find(item => item.id === jobId) ?? groups.find(group => group.job?.id === jobId)?.job;
    const version = Number(rawVersion);
    const next = [...draft];
    if (job && Number.isSafeInteger(version) && version >= 1 && version <= job.resultVersion) next[slot] = { jobId: job.id, resultVersion: version };
    else next.splice(slot, 1);
    if (next.length > 2 || new Set(next.map(comparisonReferenceKey)).size !== next.length) {
      setError('서로 다른 결과 두 개를 선택해 주세요.'); return;
    }
    setError(''); setNotice(''); setDraft(next.filter(Boolean));
  };
  const resetSource = async () => {
    if (!project || !source || !sourceChanged || operation.current) return;
    const abort = new AbortController(), expected = key;
    operation.current = abort; setSaving(true);
    try {
      await recommendationComparisonApi.save(project.id, { sourceUploadId: source.uploadId, version: 0, groups: [] }, abort.signal);
      if (!abort.signal.aborted && active.current === expected) setReload(value => value + 1);
    } catch (reason) { if (!abort.signal.aborted && active.current === expected) setError(message(reason)); }
    finally {
      if (operation.current === abort) operation.current = null;
      if (active.current === expected) setSaving(false);
    }
  };
  const current = !!key && loadedKey === key;
  return { history: current ? history : [], groups: current ? groups : [], draft: current ? draft : [], dirty, loading, saving, groupsLoading, error, sourceChanged, notice, saved,
    select, save: () => save(), resetSource, reload: () => setReload(value => value + 1) };
}
