import { useEffect, useRef, useState } from 'react';
import { useWorkspace } from '../store';
import { getProjectClips } from '../workspace-model';
import { downloadText, rangeError } from '../lib';
import { describeProject } from '../project-presentation';
import { buildClipWordTiming } from '../transcript-words';
import { getOutputProfile } from '../output-profile';
import { getClipSubtitleExport, loadClipSubtitleUtterances } from '../clip-subtitles';
import type { FullSource } from '../full-tracking-model';
import type { Clip, Project, Utterance } from '../types';
import { fullTrackingApi } from './full-tracking';
import { sourceUploadKey } from './source-upload';
import { recommendationSourceIssue } from '../recommendation-model';
import type { ProjectTranscriptState } from './useProjectTranscript';
import { MP4_RENDER_ENABLED } from './api';
import { renderEditIssue, renderJobMessage, renderSubtitle, renderVideo, styledRender, supportsRenderJobs, USER_CANCEL } from './media-render';
import { sameRenderSnapshot, transcriptExpectation } from './useAssemblyRender';
import type { AutoCropState } from './useAutoCrop';
import type { useMediaConfig } from './useMediaConfig';

export interface ClipExportStatus {
  state: 'idle' | 'rendering' | 'completed' | 'failed' | 'cancelled';
  message: string;
  /** 백그라운드 출력의 인코딩 진행률(0~1). 없으면 진행 막대를 단계 표시 없이 보여준다. */
  progress?: number;
}
const IDLE_EXPORT: ClipExportStatus = { state: 'idle', message: '' };

/** The existing results-page export contract, shared with the editor menu. */
export function useClipExports(
  project: Project | undefined, clip: Clip | undefined, transcript: ProjectTranscriptState,
  renderConfig: Pick<ReturnType<typeof useMediaConfig>, 'config' | 'error'>, automaticCrop: AutoCropState,
) {
  const { notify, videos, storageError: localError, serverAuth, user, syncStatus, hasUnsavedChanges, getRenderSnapshot } = useWorkspace();
  const storageError = localError || ['error', 'conflict'].includes(syncStatus);
  const serverUser = serverAuth && !!user && !user.guest;
  const storagePlace = serverUser ? (syncStatus === 'saving' ? '서버 저장 중' : '서버 DB') : '현재 브라우저';
  const mediaKey = JSON.stringify([user?.id, serverUser]);
  const config = renderConfig.config;
  const sourceKey = JSON.stringify([project ? sourceUploadKey(user?.id, project) : '', clip?.recommendationRef?.sourceUploadId]);
  const [verifiedSource, setVerifiedSource] = useState<{ key: string; source: FullSource | null; error: string } | null>(null);
  const previewIssue = !clip ? null : verifiedSource?.key === sourceKey && verifiedSource.error
    || recommendationSourceIssue(clip, transcript.source ?? (verifiedSource?.key === sourceKey ? verifiedSource.source : null));
  const subtitleSourceIssue = !clip?.recommendationRef ? null : !transcript.job
    ? '추천 클립의 전사 원본 지문을 확인하려면 전체 한국어 전사를 완료해 주세요.'
    : clip.recommendationRef.sourceSha256 !== transcript.job.sourceSha256
      ? '추천 당시의 원본과 전사 원본이 달라요. 원본을 확인한 뒤 다시 불러와 주세요.' : null;
  const sample = project?.source === 'sample';
  const readKey = JSON.stringify([sourceKey, clip?.id, clip?.edit.start, clip?.edit.end, transcript.identity,
    transcript.loading, transcript.analyzing, transcript.contextReady, transcript.error, previewIssue, subtitleSourceIssue, serverUser]);
  const activeRead = useRef(readKey); activeRead.current = readKey;
  const readTranscript = useRef(transcript.contextItems); readTranscript.current = transcript.contextItems;
  const [clipTranscript, setClipTranscript] = useState<{ key: string; items: Utterance[]; loading: boolean; error: string }>({ key: '', items: [], loading: false, error: '' });
  const canReadTranscript = !!project && !!clip && !sample && serverUser && !transcript.loading && !transcript.analyzing
    && transcript.contextReady && !transcript.error && !previewIssue && !subtitleSourceIssue
    && !rangeError(clip.edit.start, clip.edit.end, project.duration);
  useEffect(() => {
    const abort = new AbortController(); const expected = readKey;
    setClipTranscript({ key: expected, items: [], loading: canReadTranscript, error: '' });
    if (canReadTranscript && clip) {
      // The hook's items are only the visible 100-row page. Read both complete clip-boundary windows instead.
      void loadClipSubtitleUtterances(clip.edit, readTranscript.current, abort.signal, () => activeRead.current === expected).then(items => {
        if (!abort.signal.aborted && activeRead.current === expected) setClipTranscript({ key: expected, items, loading: false, error: '' });
      }).catch(reason => {
        if (!abort.signal.aborted && activeRead.current === expected) setClipTranscript({ key: expected, items: [], loading: false, error: reason instanceof Error ? reason.message : '클립 전사를 불러오지 못했어요.' });
      });
    }
    return () => abort.abort();
  }, [readKey, canReadTranscript]);
  useEffect(() => {
    if (!project || !serverUser || !clip?.recommendationRef && config?.mode !== 'cloud') return;
    const abort = new AbortController(); const expected = sourceKey;
    void fullTrackingApi.source(project.id, abort.signal).then(value => {
      if (!abort.signal.aborted) setVerifiedSource({ key: expected, source: value.source, error: '' });
    }).catch(reason => { if (!abort.signal.aborted) setVerifiedSource({ key: expected, source: null, error: reason instanceof Error ? reason.message : '원본을 확인하지 못했어요.' }); });
    return () => abort.abort();
  }, [sourceKey, serverUser, config?.mode]);
  const renderSource = verifiedSource?.key === sourceKey ? verifiedSource.source : transcript.source ?? automaticCrop.source;
  const acknowledged = project && serverUser ? getRenderSnapshot(project.id) : null;
  const snapshotReader = useRef(getRenderSnapshot); snapshotReader.current = getRenderSnapshot;
  const renderKey = JSON.stringify([mediaKey, sourceKey, project, clip?.id, clip?.edit, acknowledged?.version, renderSource, config, automaticCrop.result?.fingerprint, automaticCrop.issue, syncStatus, hasUnsavedChanges,
    clip?.edit.subtitleVisible ? transcript.identity : null, clip?.edit.subtitleVisible ? clipTranscript.items : null]);
  const currentRender = useRef(renderKey); currentRender.current = renderKey;
  const renderAbort = useRef<AbortController | null>(null);
  const backgroundRender = useRef(false);
  const [rendering, setRendering] = useState(false);
  const [rendered, setRendered] = useState<{ key: string; url: string }>();
  const previewKey = JSON.stringify([user?.id, project?.id, clip?.id, clip?.edit]);
  const renderedPreview = rendered?.key === previewKey ? rendered.url : undefined;
  useEffect(() => () => { if (rendered) URL.revokeObjectURL(rendered.url); }, [rendered]);
  useEffect(() => { setRendered(current => current?.key === previewKey ? current : undefined); }, [previewKey]);
  const [status, setStatus] = useState<{ key: string; value: ClipExportStatus }>({ key: '', value: IDLE_EXPORT });
  const exportStatus = status.key === renderKey ? status.value : IDLE_EXPORT;
  useEffect(() => {
    if (renderAbort.current && !renderAbort.current.signal.aborted) {
      renderAbort.current.abort();
      if (backgroundRender.current) {
        // 백그라운드 출력은 요청한 순간의 저장본으로 계속 진행된다. 이 화면의 진행 표시만 멈춘다.
        setStatus({ key: renderKey, value: { state: 'cancelled', message: '편집이 바뀌어 진행 표시를 멈췄어요. 출력은 요청 시점 내용으로 계속돼요.' } });
        notify('편집이 바뀌어 진행 표시를 멈췄어요', '출력은 계속되며, 결과 화면의 출력 기록에서 받을 수 있어요.');
      } else {
        setStatus({ key: renderKey, value: { state: 'cancelled', message: '저장 내용이 바뀌어 MP4 출력을 중단했어요' } });
        notify('저장 내용이 바뀌어 MP4 출력을 중단했어요', '저장 후 다시 시도해 주세요.');
      }
    }
  }, [renderKey]);
  useEffect(() => () => renderAbort.current?.abort(), []);

  const edit = clip?.edit;
  const profile = getOutputProfile(edit?.aspectRatio);
  const info = project && edit ? describeProject(project, edit, !!videos[project.id]) : null;
  const readState = clipTranscript.key === readKey ? clipTranscript : null;
  const subtitleError = previewIssue || subtitleSourceIssue || transcript.error || readState?.error;
  const subtitleLoading = transcript.loading || canReadTranscript && (!readState || readState.loading);
  const subtitleItems = sample ? transcript.windowItems : readState?.items ?? [];
  const baseSubtitles = project && edit ? getClipSubtitleExport(project, edit, subtitleItems, subtitleLoading)
    : { content: '', available: false, sample: false, description: '저장된 전사 없음', suffix: '.srt' };
  const subtitles = { ...baseSubtitles, available: baseSubtitles.available && !subtitleError && !transcript.analyzing,
    description: subtitleError || (transcript.analyzing ? '전체 전사가 완료된 뒤 받을 수 있어요' : baseSubtitles.description) };
  const hasTranscript = !!transcript.job || transcript.windowItems.length > 0;
  const mp4Subtitles = edit ? renderSubtitle(edit, { content: subtitles.content, available: subtitles.available, loading: !!subtitleLoading || transcript.analyzing,
    hasTranscript, error: hasTranscript ? subtitleError : previewIssue || transcript.error }) : { content: '', issue: null };
  const wordTimingAvailable = !!edit && !subtitleLoading && !subtitleError && !transcript.analyzing && transcript.job?.state === 'completed'
    && subtitleItems.some(item => item.words?.some(word => word.endSeconds > edit.start && word.startSeconds < edit.end));
  const json = () => {
    if (!project || !clip || !edit || !info?.canDownloadJson) return;
    const { showSafeArea: _previewGuide, ...outputEdit } = edit;
    downloadText(clip.title + '_edit.json', JSON.stringify({ schemaVersion: 2, dataMode: serverUser ? 'server-workspace' : 'frontend-demo', projectId: project.id, clipId: clip.id, clipTitle: clip.title, sourceName: project.sourceName, timeBase: 'source_seconds', contentProfile: project.contentProfile, legacyGenre: project.genre, edit: { ...outputEdit, aspectRatio: profile.ratio }, target: { width: profile.width, height: profile.height, videoCodec: 'h264', audioCodec: 'aac' }, rendered: false }, null, 2), 'application/json;charset=utf-8');
    notify('편집 정보를 내려받았어요', 'JSON은 영상 파일이 아닙니다.');
  };
  const srt = () => {
    if (!clip || !subtitles.available) return;
    downloadText(clip.title + subtitles.suffix, subtitles.content, 'application/x-subrip;charset=utf-8');
    notify(subtitles.sample ? '클립 구간의 샘플 자막을 내려받았어요' : '클립 구간의 원본 자막을 내려받았어요');
  };
  const downloadWordTiming = () => {
    if (!project || !clip || !wordTimingAvailable) return;
    try {
      const timing = buildClipWordTiming({ project, clip, items: subtitleItems, source: transcript.source, job: transcript.job });
      downloadText(clip.title + '_words.json', JSON.stringify(timing, null, 2), 'application/json;charset=utf-8');
      notify('어절 시간 자료를 내려받았어요', 'JSON 자료이며 완성 영상이나 강조 렌더 결과는 아닙니다.');
    } catch (reason) { notify('어절 자료를 내보낼 수 없어요', reason instanceof Error ? reason.message : '전사와 원본을 다시 확인해 주세요.', 'error'); }
  };
  const renderIssue = (() => {
    if (!project || !clip || !edit || !info) return '확인할 클립이 없어요';
    if (!MP4_RENDER_ENABLED) return '출력 서버 연결 준비 중';
    if (!serverUser) return '로그인 후 서버에 저장한 클립을 출력할 수 있어요.';
    if (!config) return renderConfig.error || '출력 서버 확인 중…';
    if (!config.enabled) return '출력 서버 연결 준비 중';
    if (storageError || hasUnsavedChanges || syncStatus !== 'saved') return '편집 내용을 서버에 저장한 뒤 출력할 수 있어요.';
    return info.rangeIssue || previewIssue || renderEditIssue(edit, config) || automaticCrop.issue
      || ((styledRender(edit) || config.mode === 'local') && !acknowledged ? '편집 내용을 서버에 저장한 뒤 출력할 수 있어요.' : null)
      || (edit.subtitleVisible && edit.subtitleWordHighlight === true && !wordTimingAvailable ? '말하는 어절 강조는 현재 클립의 서버 어절 시간이 필요해요.' : null)
      || (config.mode === 'cloud' && !renderSource ? '서버에 보관된 원본을 확인해 주세요.' : null) || mp4Subtitles.issue;
  })();
  const outputHint = rendering ? exportStatus.message || '영상 렌더링·다운로드 중…' : !MP4_RENDER_ENABLED || config?.enabled === false
    ? 'MP4 출력은 아직 연결되지 않았어요. 자막과 편집 정보는 내려받을 수 있어요.' : renderIssue || exportStatus.message || null;
  const renderMp4 = async () => {
    if (!project || !clip || !edit || renderIssue || rendering || renderAbort.current || !config) return;
    const expected = renderKey; const abort = new AbortController(); renderAbort.current = abort; setRendering(true);
    const background = supportsRenderJobs(config); backgroundRender.current = background;
    setStatus({ key: expected, value: { state: 'rendering', message: background ? '출력 작업을 만드는 중…' : '영상 렌더링·다운로드 중…' } });
    const storedClip = acknowledged ? getProjectClips(acknowledged.project).find(item => item.id === clip.id) : null;
    const savedRender = styledRender(edit) || config.mode === 'local';
    if (savedRender && (!acknowledged || acknowledged.ownerId !== user?.id || !storedClip)) {
      setRendering(false); renderAbort.current = null;
      setStatus({ key: expected, value: { state: 'failed', message: '편집 내용을 서버에 저장한 뒤 출력할 수 있어요.' } });
      return;
    }
    const snapshot = structuredClone(savedRender ? storedClip! : clip);
    const expectation = savedRender && acknowledged ? { workspaceVersion: acknowledged.version, transcript: transcriptExpectation(transcript.job),
      ...(edit.autoCrop ? { cropPlanFingerprint: automaticCrop.result?.fingerprint } : {}) } : undefined;
    try {
      const blob = await renderVideo(project.id, config, snapshot, renderSource ? { ...renderSource } : null, mp4Subtitles.content, abort.signal, expectation, job => {
        if (abort.signal.aborted || currentRender.current !== expected) return;
        const done = job.state === 'completed';
        setStatus({ key: expected, value: { state: 'rendering', message: done ? '완성된 영상을 내려받는 중…' : renderJobMessage(job),
          ...(job.state === 'running' && job.stage === 'encoding' ? { progress: job.progress } : {}) } });
      });
      if (abort.signal.aborted || currentRender.current !== expected) return;
      if (savedRender && acknowledged && !sameRenderSnapshot(acknowledged, snapshotReader.current(project.id))) {
        setStatus({ key: expected, value: { state: 'failed', message: '저장 내용을 다시 확인해 주세요' } });
        notify('저장 내용을 다시 확인해 주세요', '저장 후 MP4 출력을 다시 시도해 주세요.'); return;
      }
      const url = URL.createObjectURL(blob); const anchor = document.createElement('a'); anchor.href = url; anchor.download = snapshot.title + '.mp4'; anchor.click();
      setRendered({ key: previewKey, url });
      setStatus({ key: expected, value: { state: 'completed', message: background ? 'MP4 영상을 만들고 내려받았어요. 결과 화면의 출력 기록에서도 다시 받을 수 있어요.' : 'MP4 영상을 만들고 내려받았어요' } });
      notify('MP4 영상을 만들고 내려받았어요');
    } catch (error) {
      if (!abort.signal.aborted && currentRender.current === expected) {
        const message = error instanceof Error ? error.message : 'MP4 영상을 만들지 못했어요.';
        setStatus({ key: expected, value: { state: 'failed', message } });
        notify('MP4 렌더링 실패', message, 'error');
      }
    } finally { if (renderAbort.current === abort) { renderAbort.current = null; setRendering(false); } }
  };
  const cancelRender = () => {
    if (!renderAbort.current || renderAbort.current.signal.aborted) return;
    renderAbort.current.abort(USER_CANCEL);
    setStatus({ key: renderKey, value: { state: 'cancelled', message: 'MP4 출력을 취소했어요' } });
    notify('MP4 출력을 취소했어요', '편집 내용과 원본은 유지됩니다.');
  };
  /** 진행 창을 닫는다: 서버 출력은 계속되고, 이 화면은 더 이상 기다리거나 자동으로 내려받지 않는다. */
  const detachRender = () => {
    if (!backgroundRender.current || !renderAbort.current || renderAbort.current.signal.aborted) return;
    renderAbort.current.abort();
    setStatus({ key: renderKey, value: IDLE_EXPORT });
    notify('출력은 계속 진행돼요', '완료되면 결과 화면의 출력 기록에서 받을 수 있어요.');
  };
  const background = supportsRenderJobs(config);
  return { config, automaticCrop, renderedPreview, background, detachRender, profile, info, renderSource, previewIssue, subtitleItems, hasTranscript, subtitles, subtitleError, subtitleLoading,
    wordTimingAvailable, storagePlace, storageError, renderIssue, outputHint, rendering, exportStatus, transcript,
    renderMp4, cancelRender, json, srt, downloadWordTiming };
}
