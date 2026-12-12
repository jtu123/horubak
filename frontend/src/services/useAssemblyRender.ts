import { useEffect, useRef, useState } from 'react';
import { MP4_RENDER_ENABLED } from './api';
import { renderAssembly, renderEditIssue, renderJobMessage, supportsRenderJobs, USER_CANCEL } from './media-render';
import type { MediaConfig, TranscriptExpectation } from './media-render';
import type { AspectRatio, Project, WorkspaceRenderSnapshot } from '../types';
import type { FullSource } from '../full-tracking-model';
import type { FullTranscriptionJob } from '../full-transcription-model';
import { sceneSelectionIssue } from '../scene-selection';
import { getProjectClips } from '../workspace-model';

export function transcriptExpectation(job: FullTranscriptionJob | null): TranscriptExpectation {
  return job?.state === 'completed' && /^[a-f0-9]{64}$/i.test(job.sourceSha256 ?? '')
    ? { jobId: job.id, sourceSha256: job.sourceSha256! } : null;
}
export function sameRenderSnapshot(left: WorkspaceRenderSnapshot, right: WorkspaceRenderSnapshot | null) {
  return !!right && JSON.stringify(left) === JSON.stringify(right);
}
export function useAssemblyRender({ project, source, config, configError, enabled, ownerId, pendingSave, saveError, job, transcriptLoading, transcriptError = '',
  getRenderSnapshot, notify }: {
  project?: Project; source: FullSource | null; config: MediaConfig | null; configError: string; enabled: boolean; ownerId?: string;
  pendingSave: boolean; saveError: string; job: FullTranscriptionJob | null; transcriptLoading: boolean; transcriptError?: string;
  getRenderSnapshot: (projectId: string) => WorkspaceRenderSnapshot | null;
  notify: (title: string, description?: string, type?: 'success' | 'error') => void;
}) {
  const [aspectRatio, setAspectRatio] = useState<AspectRatio>('9:16');
  const [rendering, setRendering] = useState(false);
  const [progress, setProgress] = useState('');
  const active = useRef<AbortController | null>(null);
  const snapshot = project ? getRenderSnapshot(project.id) : null;
  const transcript = transcriptExpectation(job);
  const key = JSON.stringify([ownerId, enabled, project, source, config, snapshot?.version, aspectRatio, pendingSave, saveError, transcript, job?.state, transcriptLoading, transcriptError]);
  const current = useRef(key); current.current = key;
  const snapshotReader = useRef(getRenderSnapshot); snapshotReader.current = getRenderSnapshot;
  useEffect(() => {
    if (active.current && !active.current.signal.aborted) {
      active.current.abort();
      if (supportsRenderJobs(config)) notify('편집이 바뀌어 합본 진행 표시를 멈췄어요', '출력은 요청 시점 내용으로 계속되며, 결과 화면의 출력 기록에서 받을 수 있어요.');
      else notify('저장 내용이 바뀌어 합본 출력을 중단했어요', '저장 후 다시 시도해 주세요.');
    }
  }, [key]);
  useEffect(() => () => active.current?.abort(), []);
  const issue = (() => {
    if (!MP4_RENDER_ENABLED) return '합본 출력 서버 연결 준비 중';
    if (!enabled) return '로그인 후 서버에 저장한 장면을 출력할 수 있어요.';
    if (!config) return configError || '출력 서버 확인 중…';
    if (!config.enabled || config.mode !== 'cloud' || !config.assembly) return '이 출력 서버는 합본 MP4를 지원하지 않아요.';
    if (pendingSave || saveError || !snapshot || snapshot.ownerId !== ownerId) return saveError || '변경 내용을 서버에 저장한 뒤 출력할 수 있어요.';
    if (!project || !source) return '서버 원본을 먼저 확인해 주세요.';
    const selectionIssue = sceneSelectionIssue(snapshot.project, source); if (selectionIssue) return selectionIssue;
    const selected = getProjectClips(snapshot.project).filter(clip => snapshot.project.sceneSelection!.clipIds.includes(clip.id));
    if (selected.some(clip => clip.edit.autoCrop)) return '자동 구도 클립은 단일 MP4로 출력해 주세요. 합본에서는 자동 구도를 지원하지 않아요.';
    for (const clip of selected) { const editIssue = renderEditIssue(clip.edit, config); if (editIssue) return editIssue; }
    const captions = selected.filter(clip => clip.edit.subtitleVisible);
    if (captions.length) {
      if (transcriptLoading) return '자막을 확인하는 중이에요.';
      if (transcriptError) return transcriptError;
      if (job && !transcript) return '진행 중인 서버 전사를 완료한 뒤 출력해 주세요.';
      if (captions.some(clip => clip.edit.subtitleWordHighlight === true) && !transcript) return '말하는 어절 강조는 완료된 서버 전사가 필요해요.';
    }
    return null;
  })();
  const render = async () => {
    if (issue || rendering || !snapshot || !source || !config) return;
    const expected = key; const abort = new AbortController(); active.current = abort; setRendering(true);
    try {
      const blob = await renderAssembly(config, snapshot, source, aspectRatio, transcript, abort.signal, job => {
        if (!abort.signal.aborted && current.current === expected) setProgress(job.state === 'completed' ? '완성된 합본을 내려받는 중…' : renderJobMessage(job));
      });
      if (abort.signal.aborted || current.current !== expected) return;
      if (!sameRenderSnapshot(snapshot, snapshotReader.current(snapshot.project.id))) { notify('저장 내용을 다시 확인해 주세요', '저장 후 합본 출력을 다시 시도해 주세요.'); return; }
      const url = URL.createObjectURL(blob); const anchor = document.createElement('a');
      anchor.href = url; anchor.download = snapshot.project.title + '_합본.mp4'; anchor.click();
      window.setTimeout(() => URL.revokeObjectURL(url), 1000); notify('합본 MP4를 만들고 내려받았어요');
    } catch (reason) {
      if (!abort.signal.aborted && current.current === expected) notify('합본 MP4 출력 실패', reason instanceof Error ? reason.message : '영상을 만들지 못했어요.', 'error');
    } finally { if (active.current === abort) { active.current = null; setRendering(false); setProgress(''); } }
  };
  const cancel = () => { active.current?.abort(USER_CANCEL); notify('합본 MP4 출력을 취소했어요'); };
  return { aspectRatio, setAspectRatio, issue, rendering, render, cancel, progress, background: supportsRenderJobs(config) };
}
