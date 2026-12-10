import { useEffect, useRef, useState } from 'react';
import type { Clip, Project } from '../types';
import type { CropPlanResult } from '../auto-crop';
import { autoCropEditIssue } from '../auto-crop';
import type { FullJob, FullSource } from '../full-tracking-model';
import { sameStoredSource } from '../full-tracking-model';
import { useWorkspace } from '../store';
import { getProjectClips } from '../workspace-model';
import { fetchCropPlan } from './auto-crop';
import { fullTrackingApi } from './full-tracking';
import { sourceUploadKey } from './source-upload';
import { supportsAutoCrop } from './media-render';
import type { MediaConfig, TranscriptExpectation } from './media-render';

export function useAutoCrop(project: Project | undefined, clip: Clip | undefined, config: MediaConfig | null, transcript: TranscriptExpectation) {
  const { serverAuth, user, syncStatus, hasUnsavedChanges, getRenderSnapshot } = useWorkspace();
  const enabled = serverAuth && !!user && !user.guest && supportsAutoCrop(config);
  const [reload, setReload] = useState(0);
  const remoteKey = JSON.stringify([project ? sourceUploadKey(user?.id, project) : '', enabled, reload]);
  const remoteCurrent = useRef(remoteKey); remoteCurrent.current = remoteKey;
  const [remote, setRemote] = useState<{ key: string; source: FullSource | null; job: FullJob | null; error: string } | null>(null);
  useEffect(() => {
    if (!enabled || !project) return;
    const abort = new AbortController(); const expected = remoteKey;
    void Promise.all([fullTrackingApi.source(project.id, abort.signal), fullTrackingApi.latest(project.id, abort.signal)]).then(([original, job]) => {
      if (!abort.signal.aborted && remoteCurrent.current === expected) setRemote({ key: expected, source: original.source, job, error: '' });
    }).catch(reason => { if (!abort.signal.aborted && remoteCurrent.current === expected) setRemote({ key: expected, source: null, job: null,
      error: reason instanceof Error ? reason.message : '원본과 추적 정보를 확인하지 못했어요.' }); });
    return () => abort.abort();
  }, [remoteKey]);
  const original = remote?.key === remoteKey ? remote : null;
  const snapshot = enabled && project ? getRenderSnapshot(project.id) : null;
  const savedClip = snapshot && clip ? getProjectClips(snapshot.project).find(item => item.id === clip.id) : null;
  const saved = !!snapshot && snapshot.ownerId === user?.id && syncStatus === 'saved' && !hasUnsavedChanges
    && !!savedClip && JSON.stringify(savedClip.edit) === JSON.stringify(clip?.edit);
  const browserFrames = typeof HTMLVideoElement !== 'undefined' && typeof HTMLVideoElement.prototype.requestVideoFrameCallback === 'function';
  const geometryIssue = clip?.edit.autoCrop ? autoCropEditIssue(clip.edit) : null;
  const setupIssue = !enabled ? '이 출력 서버는 자동 구도를 지원하지 않아요.' : !browserFrames ? '이 브라우저는 자동 구도의 표시 프레임 시각을 지원하지 않아요.'
    : !original ? '원본·추적 정보를 확인하는 중이에요.' : original.error || (!original.source ? '피사체 탭에서 서버에 원본을 보관해 주세요.' : null);
  const activeJob = original?.job && sameStoredSource(original.source, original.job.source) ? original.job : null;
  const requestKey = JSON.stringify([remoteKey, snapshot?.version, clip?.id, clip?.edit, transcript, saved, geometryIssue, setupIssue, original?.source]);
  const current = useRef(requestKey); current.current = requestKey;
  const [record, setRecord] = useState<{ key: string; result: CropPlanResult | null; error: string } | null>(null);
  const canRead = !!project && !!clip?.edit.autoCrop && !!original?.source && saved && !setupIssue && !geometryIssue;
  useEffect(() => {
    if (!canRead || !project || !savedClip || !snapshot || !original?.source) return;
    const abort = new AbortController(); const expected = requestKey;
    void fetchCropPlan(project.id, savedClip, original.source, snapshot.version, transcript, abort.signal).then(result => {
      if (!abort.signal.aborted && current.current === expected) setRecord({ key: expected, result, error: '' });
    }).catch(reason => { if (!abort.signal.aborted && current.current === expected) setRecord({ key: expected, result: null,
      error: reason instanceof Error ? reason.message : '자동 구도를 불러오지 못했어요.' }); });
    return () => abort.abort();
  }, [requestKey, canRead]);
  const latest = record?.key === requestKey ? record : null;
  const issue = !clip?.edit.autoCrop ? null : geometryIssue || setupIssue || (!saved ? '자동 구도 설정을 서버에 저장한 뒤 미리보기와 출력을 확인할 수 있어요.' : null)
    || latest?.error || (!latest?.result ? '저장된 대상의 자동 구도를 계산하는 중이에요.' : null);
  return { result: !issue ? latest?.result ?? null : null, issue, loading: !!clip?.edit.autoCrop && canRead && !latest,
    source: original?.source ?? null, jobId: activeJob?.id ?? null,
    toggleIssue: setupIssue || (!activeJob ? '피사체 탭에서 전체 영상 추적을 먼저 실행해 주세요.' : null),
    refresh: () => setReload(value => value + 1) };
}
export type AutoCropState = ReturnType<typeof useAutoCrop>;
