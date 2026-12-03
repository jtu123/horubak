import { useEffect, useMemo, useRef, useState } from 'react';
import type { Project } from '../types';
import type { FullSource, UploadSession } from '../full-tracking-model';
import { MAX_FULL_SOURCE_BYTES, MAX_FULL_SOURCE_SECONDS, sameStoredSource } from '../full-tracking-model';
import { fullTrackingApi, uploadResumable } from './full-tracking';
import { sourceUploadKey, withSourceUpload } from './source-upload';
import { validateVideo } from '../lib';
import { readVideoDuration } from '../video-metadata';
import { analysisRangeError } from '../recommendation-range';
import { activeRecommendationJob, recommendationCandidates, recommendationInputIdentity, recommendationsApi, requireRecommendationSource, watchRecommendationJob } from './recommendations';
import type { RecommendationInput, RecommendationJob, RecommendationResult } from './recommendations';

type Operation = 'preparing' | 'upload' | 'start' | 'cancel' | 'resume' | null;
interface Remote { key: string; source: FullSource | null; upload: UploadSession | null; job: RecommendationJob | null; configured: boolean | null; reason: string | null; analysisRangeVersion: 0 | 1 }
const initial = (key: string): Remote => ({ key, source: null, upload: null, job: null, configured: null, reason: null, analysisRangeVersion: 0 });
const message = (value: unknown) => value instanceof Error ? value.message : '추천 작업을 확인하지 못했어요.';
function matchesProject(source: FullSource, project: Project) {
  if (source.filename.normalize('NFC') !== project.sourceName.normalize('NFC') || Math.abs(source.duration - project.duration) > .5
    || project.fileSize !== undefined && source.size !== project.fileSize) throw new Error('등록한 영상과 서버 원본이 달라요. 현재 원본을 다시 확인해 주세요.');
}

export function useRecommendations(project: Project | undefined, enabled: boolean, ownerId?: string) {
  const key = project ? sourceUploadKey(ownerId, project) : '';
  const active = useRef(key); active.current = key;
  const action = useRef<AbortController | null>(null); const actionVersion = useRef(0); const operationRef = useRef<Operation>(null);
  const [remote, setRemote] = useState<Remote>(() => initial(key));
  const [record, setRecord] = useState<{ key: string; job: RecommendationJob; result: RecommendationResult } | null>(null);
  const [operation, setOperationState] = useState<Operation>(null);
  const [loading, setLoading] = useState(false); const [resultLoading, setResultLoading] = useState(false);
  const [error, setError] = useState(''); const [notice, setNotice] = useState(''); const [reload, setReload] = useState(0);
  const [uploadedBytes, setUploadedBytes] = useState(0); const [selected, setSelected] = useState<{ key: string; file: File } | null>(null);
  const retryKey = useRef<{ input: string; id: string } | null>(null);
  const source = remote.key === key ? remote.source : null;
  const job = remote.key === key ? remote.job : null;
  const selectedFile = selected?.key === key ? selected.file : undefined;
  const supported = !!project && project.source === 'file' && project.duration >= 30 && project.duration <= MAX_FULL_SOURCE_SECONDS
    && (project.fileSize === undefined || project.fileSize <= MAX_FULL_SOURCE_BYTES);
  const setOperation = (value: Operation) => { operationRef.current = value; setOperationState(value); };

  useEffect(() => {
    const abort = new AbortController(); const expected = key;
    action.current?.abort(); actionVersion.current += 1;
    setRemote(initial(key)); setRecord(null); setSelected(null); setError(''); setNotice(''); setOperation(null); setUploadedBytes(0);
    setLoading(enabled && project?.source === 'file'); setResultLoading(false);
    if (enabled && project?.source === 'file') void (async () => {
      const config = await recommendationsApi.config(project.id, abort.signal);
      if (abort.signal.aborted || active.current !== expected) return;
      setRemote(current => current.key === expected ? { ...current, ...config } : current);
      // Disabling new generation does not hide previously published results.
      const [original, latest] = await Promise.all([fullTrackingApi.source(project.id, abort.signal), recommendationsApi.latest(project.id, abort.signal)]);
      if (original.source) {
        matchesProject(original.source, project);
        if (latest.job) requireRecommendationSource(latest.job, original.source);
        if (latest.previousJob) requireRecommendationSource(latest.previousJob, original.source);
      } else if (latest.job || latest.previousJob) throw new Error('추천 당시의 원본을 확인하지 못했어요. 다시 불러와 주세요.');
      if (!abort.signal.aborted && active.current === expected) setRemote({ key: expected, ...original, job: latest.job, ...config });
      if (latest.previousJob && !latest.job?.resultVersion) {
        const previous = latest.previousJob;
        const result = await recommendationsApi.result(project.id, previous, abort.signal);
        if (!abort.signal.aborted && active.current === expected) setRecord(current =>
          current?.key === expected && current.job.id === latest.job?.id && current.result.resultVersion > 0
            ? current : { key: expected, job: previous, result });
      }
    })().catch(reason => { if (!abort.signal.aborted && active.current === expected) setError(message(reason)); })
      .finally(() => { if (!abort.signal.aborted && active.current === expected) setLoading(false); });
    return () => { abort.abort(); action.current?.abort(); actionVersion.current += 1; };
  }, [key, enabled, reload]);

  useEffect(() => {
    if (!enabled || !project || !job || !source || !activeRecommendationJob(job) || operation !== null) return;
    const abort = new AbortController(); const expected = key; const version = actionVersion.current;
    void watchRecommendationJob(project.id, job, abort.signal, next => {
      if (!abort.signal.aborted && active.current === expected && actionVersion.current === version)
        setRemote(current => current.key === expected && current.job?.id === next.id ? { ...current, job: next } : current);
    }).catch(reason => { if (!abort.signal.aborted && active.current === expected && actionVersion.current === version) setError(message(reason)); });
    return () => abort.abort();
  }, [key, enabled, project?.id, job?.id, job?.state, source?.generation, operation]);

  useEffect(() => {
    if (!enabled || !project || !job || !source || job.resultVersion < 1 || !job.inputHash || !job.sourceSha256) return;
    const abort = new AbortController(); const expected = key;
    setResultLoading(true);
    void recommendationsApi.result(project.id, job, abort.signal).then(result => {
      if (!abort.signal.aborted && active.current === expected)
        setRecord({ key: expected, job, result });
    }).catch(reason => { if (!abort.signal.aborted && active.current === expected) setError(message(reason)); })
      .finally(() => { if (!abort.signal.aborted && active.current === expected) setResultLoading(false); });
    return () => abort.abort();
  }, [key, enabled, project?.id, job?.id, job?.resultVersion, job?.inputHash, job?.sourceSha256, source?.generation]);

  const begin = (next: Operation) => {
    action.current?.abort(); const abort = new AbortController(); action.current = abort;
    const version = ++actionVersion.current; const expected = key;
    setOperation(next); setError(''); setNotice('');
    return { abort, current: () => !abort.signal.aborted && active.current === expected && actionVersion.current === version };
  };
  const generate = async (input: RecommendationInput, chosen?: File) => {
    if (!project || !enabled || !supported || remote.key !== key || remote.configured !== true || operationRef.current || loading || activeRecommendationJob(job)) return;
    if (input.analysisRange) {
      const invalid = analysisRangeError(input.analysisRange, source?.duration ?? project.duration);
      if (invalid) { setError(invalid); return; }
      if (remote.analysisRangeVersion !== 1) { setError('분석 서버가 구간 지정을 지원하지 않아요. 다시 불러온 뒤 확인해 주세요.'); return; }
    }
    const request = begin(source ? 'start' : 'preparing');
    try {
      let original = source;
      if (!original) {
        const file = chosen ?? selectedFile;
        if (!file) throw new Error('등록한 원본 파일을 선택해 주세요.');
        const invalid = validateVideo(file); if (invalid) throw new Error(invalid);
        if (file.name.normalize('NFC') !== project.sourceName.normalize('NFC') || project.fileSize !== undefined && file.size !== project.fileSize) throw new Error('프로젝트에 등록한 원본과 이름·크기가 같은 파일을 선택해 주세요.');
        const duration = await readVideoDuration(file, request.abort.signal);
        if (Math.abs(duration - project.duration) > .5) throw new Error('등록한 영상과 길이가 달라요. 같은 원본을 선택해 주세요.');
        if (!request.current()) return;
        setSelected({ key, file }); setOperation('upload');
        original = await withSourceUpload(key, request.abort.signal, async () => {
          const existing = await fullTrackingApi.source(project.id, request.abort.signal);
          if (existing.source) { matchesProject(existing.source, project); return existing.source; }
          let upload = existing.upload ?? remote.upload;
          if (!upload || Date.parse(upload.expiresAt) <= Date.now()) upload = await fullTrackingApi.init(project.id, file, request.abort.signal);
          if (!request.current()) throw request.abort.signal.reason;
          setRemote(current => current.key === key ? { ...current, upload } : current);
          await uploadResumable(file, upload, request.abort.signal, bytes => { if (request.current()) setUploadedBytes(bytes); });
          return fullTrackingApi.complete(project.id, upload.uploadId, request.abort.signal);
        });
        if (!request.current()) return;
        setOperation('start');
      }
      const current = await fullTrackingApi.source(project.id, request.abort.signal);
      if (!current.source || !sameStoredSource(current.source, original)) throw new Error('원본이 변경됐어요. 현재 원본을 다시 불러와 주세요.');
      matchesProject(original, project);
      if (input.analysisRange) {
        const invalid = analysisRangeError(input.analysisRange, original.duration);
        if (invalid) throw new Error(invalid);
      }
      if (request.current()) setRemote(current => current.key === key ? { ...current, source: original, upload: null } : current);
      const identity = JSON.stringify([key, original.uploadId, recommendationInputIdentity(input)]);
      if (retryKey.current?.input !== identity) retryKey.current = { input: identity, id: crypto.randomUUID() };
      const next = await recommendationsApi.create(project.id, input, retryKey.current.id, request.abort.signal);
      requireRecommendationSource(next, original);
      if (request.current()) {
        retryKey.current = null;
        setRemote(current => current.key === key ? { ...current, source: original, upload: null, job: next } : current);
        setNotice('추천 분석을 시작했어요. 창을 닫아도 서버 작업은 계속됩니다.');
      }
    } catch (reason) { if (request.current()) setError(message(reason)); }
    finally { if (request.current()) setOperation(null); }
  };
  const changeJob = async (kind: 'cancel' | 'resume') => {
    if (!project || !enabled || !job || !source || operationRef.current) return;
    if (kind === 'resume' && job.input.analysisRange && remote.analysisRangeVersion !== 1) {
      setError('분석 서버가 구간 지정을 지원하지 않아 이 작업을 재개할 수 없어요.'); return;
    }
    const request = begin(kind);
    try {
      const next = await recommendationsApi[kind](project.id, job.id, request.abort.signal); requireRecommendationSource(next, source);
      if (request.current()) {
        setRemote(current => current.key === key && current.job?.id === next.id ? { ...current, job: next } : current);
        setNotice(kind === 'cancel' ? '서버에 중단을 요청했어요.' : '저장된 지점부터 추천을 이어갑니다.');
      }
    } catch (reason) { if (request.current()) setError(message(reason)); }
    finally { if (request.current()) setOperation(null); }
  };
  const stopUpload = () => { action.current?.abort(); actionVersion.current += 1; setOperation(null); setNotice('원본 전송을 중단했어요. 같은 파일로 이어 올릴 수 있습니다.'); };
  const usable = record?.key === key && source && sameStoredSource(record.job.source, source) ? record : null;
  const candidates = useMemo(() => usable ? recommendationCandidates(usable.result, usable.job) : [], [usable]);
  return { source, job, candidates, result: usable?.result ?? null, showingPrevious: !!usable && usable.job.id !== job?.id,
    configured: remote.key === key ? remote.configured : null, reason: remote.key === key ? remote.reason : null,
    analysisRangeVersion: remote.key === key ? remote.analysisRangeVersion : 0,
    loading, resultLoading, operation, error, notice, uploadedBytes, selectedFile, supported,
    generate, cancel: () => changeJob('cancel'), resume: () => changeJob('resume'), stopUpload, reload: () => setReload(value => value + 1) };
}
