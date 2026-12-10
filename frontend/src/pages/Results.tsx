import { useCallback, useEffect, useRef, useState } from 'react';
import { Link, useParams, useSearchParams } from 'react-router-dom';
import { ArrowLeft, ArrowRight, Check, Download, FileJson, FileText, Film, Info, Layers3, PencilLine } from 'lucide-react';
import { useWorkspace } from '../store';
import { getActiveClip, getProjectClips } from '../workspace-model';
import { downloadText, formatTime, rangeError } from '../lib';
import { describeProject } from '../project-presentation';
import { VideoPreview } from '../components/VideoPreview';
import { AutoCropStatus } from '../components/AutoCropControls';
import { useAutoCrop } from '../services/useAutoCrop';
import { buildClipWordTiming, transcriptPreview } from '../transcript-words';
import { getOutputProfile } from '../output-profile';
import { getClipSubtitleExport, loadClipSubtitleUtterances } from '../clip-subtitles';
import type { FullSource } from '../full-tracking-model';
import type { Utterance } from '../types';
import { fullTrackingApi } from '../services/full-tracking';
import { sourceUploadKey } from '../services/source-upload';
import { recommendationSourceIssue } from '../recommendation-model';
import { useProjectTranscript } from '../services/useProjectTranscript';
import { useInformationAnalysis } from '../services/information';
import { MP4_RENDER_ENABLED } from '../services/api';
import { mediaConfig, renderEditIssue, renderSubtitle, renderVideo, styledRender } from '../services/media-render';
import type { MediaConfig } from '../services/media-render';
import { sameRenderSnapshot, transcriptExpectation } from '../services/useAssemblyRender';
import { projectHistoryApi } from '../services/project-history';
import '../styles/editor-v3.css';

export function Results() {
  const { id } = useParams();
  const [params] = useSearchParams();
  const { projects, notify, videos, storageError: localError, selectClip, updateProject, serverAuth, user, syncStatus, hasUnsavedChanges, getRenderSnapshot } = useWorkspace();
  const storageError = localError || ['error', 'conflict'].includes(syncStatus);
  const serverUser = serverAuth && !!user && !user.guest;
  const storagePlace = serverUser ? (syncStatus === 'saving' ? '서버 저장 중' : '서버 DB') : '현재 브라우저';
  const mediaKey = JSON.stringify([user?.id, serverUser]);
  const [media, setMedia] = useState<{ key: string; config: MediaConfig | null; error: string }>({ key: '', config: null, error: '' });
  const config = media.key === mediaKey ? media.config : null;
  useEffect(() => {
    const abort = new AbortController();
    if (MP4_RENDER_ENABLED && serverUser) void mediaConfig(abort.signal).then(value => {
      if (!abort.signal.aborted) setMedia({ key: mediaKey, config: value, error: '' });
    }).catch(error => { if (!abort.signal.aborted) setMedia({ key: mediaKey, config: null, error: error instanceof Error ? error.message : '출력 서버를 확인하지 못했어요.' }); });
    return () => abort.abort();
  }, [mediaKey]);
  const project = projects.find(item => item.id === id);
  const clips = project ? getProjectClips(project) : [];
  const clip = clips.find(item => item.id === params.get('clip')) ?? (project ? getActiveClip(project) : undefined);
  const transcript = useProjectTranscript(project, serverUser, user?.id, clip?.edit.start ?? 0);
  const sourceKey = JSON.stringify([project ? sourceUploadKey(user?.id, project) : '', clip?.recommendationRef?.sourceUploadId]);
  const [verifiedSource, setVerifiedSource] = useState<{ key: string; source: FullSource | null; error: string } | null>(null);
  const information = useInformationAnalysis(project, clip, transcript.source ?? (verifiedSource?.key === sourceKey ? verifiedSource.source : null), serverUser, user?.id);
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
  const [time, setTime] = useState(clip?.edit.start ?? 0);
  const [playing, setPlaying] = useState(false);
  const [rendering, setRendering] = useState(false);
  const [renderedPreview, setRenderedPreview] = useState<{ key: string; url: string }>();
  const renderedPreviewKey = JSON.stringify([user?.id, project?.id, clip?.id, clip?.edit]);
  const shownRender = renderedPreview?.key === renderedPreviewKey ? renderedPreview.url : undefined;
  useEffect(() => () => { if (renderedPreview) URL.revokeObjectURL(renderedPreview.url); }, [renderedPreview]);
  useEffect(() => { setRenderedPreview(current => current?.key === renderedPreviewKey ? current : undefined); }, [renderedPreviewKey]);
  const [versions, setVersions] = useState<Awaited<ReturnType<typeof projectHistoryApi.versions>>['versions']>([]);
  const [renderResults, setRenderResults] = useState<Awaited<ReturnType<typeof projectHistoryApi.results>>['results']>([]);
  const [historyBusy, setHistoryBusy] = useState(false);
  const onTime = useCallback((value: number) => setTime(value), []);
  const onPlaying = useCallback((value: boolean) => setPlaying(value), []);
  useEffect(() => { setPlaying(false); setTime(clip?.edit.start ?? 0); }, [id, clip?.id]);
  useEffect(() => { if (project && clip && project.activeClipId !== clip.id) selectClip(project.id, clip.id); }, [project?.id, project?.activeClipId, clip?.id, selectClip]);
  const historyKey = JSON.stringify([user?.id, project?.id]);
  const currentHistory = useRef(historyKey);
  currentHistory.current = historyKey;
  useEffect(() => {
    setVersions([]);
    setRenderResults([]);
    setHistoryBusy(false);
    if (!project || !serverUser) return;
    const abort = new AbortController();
    void projectHistoryApi.versions(project.id, abort.signal).then(value => {
      if (!abort.signal.aborted) setVersions(value.versions);
    }).catch(() => undefined);
    if (config?.mode === 'local') void projectHistoryApi.results(project.id, abort.signal).then(value => {
      if (!abort.signal.aborted) setRenderResults(value.results);
    }).catch(() => undefined);
    return () => abort.abort();
  }, [historyKey, serverUser, config?.mode]);
  useEffect(() => {
    if (!project || !serverUser || !clip?.recommendationRef && config?.mode !== 'cloud') return;
    const abort = new AbortController(); const expected = sourceKey;
    void fullTrackingApi.source(project.id, abort.signal).then(value => {
      if (!abort.signal.aborted) setVerifiedSource({ key: expected, source: value.source, error: '' });
    }).catch(reason => { if (!abort.signal.aborted) setVerifiedSource({ key: expected, source: null, error: reason instanceof Error ? reason.message : '원본을 확인하지 못했어요.' }); });
    return () => abort.abort();
  }, [sourceKey, serverUser, config?.mode]);
  const automaticCrop = useAutoCrop(project, clip, config, transcriptExpectation(transcript.job));
  const renderSource = verifiedSource?.key === sourceKey ? verifiedSource.source : transcript.source ?? automaticCrop.source;
  const acknowledged = project && serverUser ? getRenderSnapshot(project.id) : null;
  const snapshotReader = useRef(getRenderSnapshot); snapshotReader.current = getRenderSnapshot;
  const renderKey = JSON.stringify([mediaKey, sourceKey, project, acknowledged?.version, renderSource, config, automaticCrop.result?.fingerprint, automaticCrop.issue, syncStatus, hasUnsavedChanges, clip?.edit.subtitleVisible ? transcript.identity : null, clip?.edit.subtitleVisible ? clipTranscript.items : null]);
  const currentRender = useRef(renderKey); currentRender.current = renderKey;
  const renderAbort = useRef<AbortController | null>(null);
  useEffect(() => {
    if (renderAbort.current && !renderAbort.current.signal.aborted) {
      renderAbort.current.abort(); notify('저장 내용이 바뀌어 MP4 출력을 중단했어요', '저장 후 다시 시도해 주세요.');
    }
  }, [renderKey]);
  useEffect(() => () => renderAbort.current?.abort(), []);
  if (!project) return <div className="empty-state"><h1>프로젝트를 찾을 수 없어요</h1><Link className="btn primary" to="/projects">프로젝트 목록</Link></div>;
  if (!clip) return <div className="v3-hub-empty"><Layers3 size={32} /><h1>확인할 클립이 없어요</h1><p>프로젝트에서 클립을 먼저 만들어주세요.</p><Link className="btn primary" to={'/projects/' + project.id}>프로젝트로<ArrowRight size={15} /></Link></div>;
  const edit = clip.edit;
  const profile = getOutputProfile(edit.aspectRatio);
  const info = describeProject(project, edit, !!videos[project.id]);
  const readState = clipTranscript.key === readKey ? clipTranscript : null;
  const subtitleError = previewIssue || subtitleSourceIssue || transcript.error || readState?.error;
  const subtitleLoading = transcript.loading || canReadTranscript && (!readState || readState.loading);
  const subtitleItems = sample ? transcript.windowItems : readState?.items ?? [];
  const baseSubtitles = getClipSubtitleExport(project, edit, subtitleItems, subtitleLoading);
  const subtitles = { ...baseSubtitles, available: baseSubtitles.available && !subtitleError && !transcript.analyzing,
    description: subtitleError || (transcript.analyzing ? '전체 전사가 완료된 뒤 받을 수 있어요' : baseSubtitles.description) };
  const hasTranscript = !!transcript.job || transcript.windowItems.length > 0;
  const mp4Subtitles = renderSubtitle(edit, { content: subtitles.content, available: subtitles.available, loading: !!subtitleLoading || transcript.analyzing,
    hasTranscript, error: hasTranscript ? subtitleError : previewIssue || transcript.error });
  const previewCaption = transcriptPreview(edit, subtitleItems, time, hasTranscript);
  const wordTimingAvailable = !subtitleLoading && !subtitleError && !transcript.analyzing && transcript.job?.state === 'completed'
    && subtitleItems.some(item => item.words?.some(word => word.endSeconds > edit.start && word.startSeconds < edit.end));
  const editorPath = '/projects/' + project.id + '/editor?clip=' + encodeURIComponent(clip.id);
  const json = () => {
    if (!info.canDownloadJson) return;
    const { showSafeArea: _previewGuide, ...outputEdit } = edit;
    downloadText(clip.title + '_edit.json', JSON.stringify({ schemaVersion: 2, dataMode: serverUser ? 'server-workspace' : 'frontend-demo', projectId: project.id, clipId: clip.id, clipTitle: clip.title, sourceName: project.sourceName, timeBase: 'source_seconds', contentProfile: project.contentProfile, legacyGenre: project.genre, edit: { ...outputEdit, aspectRatio: profile.ratio }, target: { width: profile.width, height: profile.height, videoCodec: 'h264', audioCodec: 'aac' }, rendered: false }, null, 2), 'application/json;charset=utf-8');
    notify('편집 정보를 내려받았어요', 'JSON은 영상 파일이 아닙니다.');
  };
  const srt = () => {
    if (!subtitles.available) return;
    downloadText(clip.title + subtitles.suffix, subtitles.content, 'application/x-subrip;charset=utf-8');
    notify(subtitles.sample ? '클립 구간의 샘플 자막을 내려받았어요' : '클립 구간의 원본 자막을 내려받았어요');
  };
  const downloadWordTiming = () => {
    if (!wordTimingAvailable) return;
    try {
      const timing = buildClipWordTiming({ project, clip, items: subtitleItems, source: transcript.source, job: transcript.job });
      downloadText(clip.title + '_words.json', JSON.stringify(timing, null, 2), 'application/json;charset=utf-8');
      notify('어절 시간 자료를 내려받았어요', 'JSON 자료이며 완성 영상이나 강조 렌더 결과는 아닙니다.');
    } catch (reason) { notify('어절 자료를 내보낼 수 없어요', reason instanceof Error ? reason.message : '전사와 원본을 다시 확인해 주세요.', 'error'); }
  };
  const renderIssue = (() => {
    if (!MP4_RENDER_ENABLED) return '출력 서버 연결 준비 중';
    if (!serverUser) return '로그인 후 서버에 저장한 클립을 출력할 수 있어요.';
    if (!config) return media.key === mediaKey && media.error || '출력 서버 확인 중…';
    if (!config.enabled) return '출력 서버 연결 준비 중';
    if (storageError || hasUnsavedChanges || syncStatus !== 'saved') return '편집 내용을 서버에 저장한 뒤 출력할 수 있어요.';
    return info.rangeIssue || previewIssue || renderEditIssue(edit, config) || automaticCrop.issue
      || ((styledRender(edit) || config.mode === 'local') && !acknowledged ? '편집 내용을 서버에 저장한 뒤 출력할 수 있어요.' : null)
      || (edit.subtitleVisible && edit.subtitleWordHighlight === true && !wordTimingAvailable ? '말하는 어절 강조는 현재 클립의 서버 어절 시간이 필요해요.' : null)
      || (config.mode === 'cloud' && !renderSource ? '서버에 보관된 원본을 확인해 주세요.' : null) || mp4Subtitles.issue;
  })();
  const renderMp4 = async () => {
    if (renderIssue || rendering || !config) return;
    const expected = renderKey; const abort = new AbortController(); renderAbort.current = abort; setRendering(true);
    const storedClip = acknowledged ? getProjectClips(acknowledged.project).find(item => item.id === clip.id) : null;
    if (styledRender(edit) && (!acknowledged || acknowledged.ownerId !== user?.id || !storedClip)) { setRendering(false); renderAbort.current = null; return; }
    const snapshot = structuredClone(styledRender(edit) ? storedClip! : clip);
    const expectation = (styledRender(edit) || config.mode === 'local') && acknowledged ? { workspaceVersion: acknowledged.version, transcript: transcriptExpectation(transcript.job), ...(edit.autoCrop ? { cropPlanFingerprint: automaticCrop.result?.fingerprint } : {}) } : undefined;
    try {
      const blob = await renderVideo(project.id, config, snapshot, renderSource ? { ...renderSource } : null, mp4Subtitles.content, abort.signal, expectation);
      if (abort.signal.aborted || currentRender.current !== expected) return;
      if (styledRender(edit) && acknowledged && !sameRenderSnapshot(acknowledged, snapshotReader.current(project.id))) {
        notify('저장 내용을 다시 확인해 주세요', '저장 후 MP4 출력을 다시 시도해 주세요.'); return;
      }
      const url = URL.createObjectURL(blob); const anchor = document.createElement('a'); anchor.href = url; anchor.download = snapshot.title + '.mp4'; anchor.click();
      setPlaying(false);
      setRenderedPreview({ key: renderedPreviewKey, url });
      notify('MP4 영상을 만들고 내려받았어요');
      if (config.mode === 'local') {
        void projectHistoryApi.results(project.id, abort.signal).then(value => {
          if (!abort.signal.aborted && currentRender.current === expected) setRenderResults(value.results);
        }).catch(() => undefined);
        void projectHistoryApi.versions(project.id, abort.signal).then(value => {
          if (!abort.signal.aborted && currentRender.current === expected) setVersions(value.versions);
        }).catch(() => undefined);
      }
    } catch (error) { if (!abort.signal.aborted && currentRender.current === expected) notify('MP4 렌더링 실패', error instanceof Error ? error.message : 'MP4 영상을 만들지 못했어요.', 'error'); }
    finally { if (renderAbort.current === abort) { renderAbort.current = null; setRendering(false); } }
  };
  return <div className="results-page v3-results opus-results">
    <header className="opus-results-heading">
      <div><Link to={'/projects/' + project.id + '?tab=clips'} className="back-link"><ArrowLeft size={15} />클립 목록</Link><h1>{clip.title}</h1><p>{project.title}</p></div>
      <Link className="btn secondary" to={editorPath}><PencilLine size={15} />편집으로 돌아가기</Link>
    </header>
    <div className="results-layout">
      <div className="results-preview"><div className="v3-panel-caption"><h2>클립 미리보기</h2><span>{profile.ratio} · {formatTime(edit.end - edit.start)}</span></div>{previewIssue ? <div className="v3-hub-empty" role="status"><Info size={24} /><p>{previewIssue}</p><Link to={editorPath} className="text-link">편집 화면에서 확인</Link></div> : <VideoPreview informationAnalysis={information.analysis} project={project} edit={previewCaption.edit} words={previewCaption.words} time={time} playing={playing} onTime={onTime} onPlaying={onPlaying} sourceVersion={clip.recommendationRef?.sourceUploadId ?? renderSource?.uploadId ?? transcript.source?.uploadId} cropPlan={automaticCrop.result?.plan} cropIssue={automaticCrop.issue} />}<AutoCropStatus state={automaticCrop} />{shownRender && <section aria-label="출력 영상 미리보기"><h3>출력 영상 미리보기</h3><video className="rendered-result-preview" controls playsInline preload="metadata" src={shownRender} style={{ width: '100%', maxHeight: '30rem' }} /></section>}<div className="opus-preview-note"><Info size={14} />원본에 편집 설정을 적용한 미리보기입니다.</div></div>
      <section className="results-card" aria-label="출력과 다운로드">
        <div className="v3-output-heading"><h2>내보내기</h2><span className="tiny-tag">{serverUser ? '서버 작업공간' : '브라우저 데모'}</span></div>
        <div className="opus-output-spec"><span className="opus-output-ratio">{profile.ratio}</span><div><b>{profile.width} × {profile.height}</b><span>{formatTime(edit.end - edit.start)} · {info.sourceLabel}</span></div><Film size={20} /></div>
        <div className="result-facts"><span>원본 구간<b>{formatTime(edit.start)} — {formatTime(edit.end)}</b></span><span>맥락 보정<b>{edit.contextApplied ? '확인 후 적용' : '미적용'}</b></span><span>저장 위치<b>{storageError ? '저장 실패' : storagePlace}</b></span></div>
        {info.rangeIssue && <p className="field-error" role="alert">{info.rangeIssue} 편집 화면에서 수정해 주세요.</p>}
        <h3 className="opus-download-title">파일 형식</h3>
        <div className="download-list">
          <button onClick={downloadWordTiming} disabled={!wordTimingAvailable}><span className="download-icon"><FileText size={19} /></span><span><b>어절 시간 자료</b><small>{wordTimingAvailable ? 'JSON · 원본·클립 기준 인식 시각' : '저장된 어절 시간 없음'}</small></span><Download size={17} /></button>
          <button onClick={srt} disabled={!subtitles.available}><span className="download-icon"><FileText size={19} /></span><span><b>{subtitles.sample ? '샘플 자막' : '원본 전사 자막'}</b><small>{subtitles.description}</small></span><Download size={17} /></button>
          <button onClick={json} disabled={!info.canDownloadJson}><span className="download-icon"><FileJson size={19} /></span><span><b>편집 정보</b><small>JSON · 구간·자막·구도 설정</small></span><Download size={17} /></button>
          <button onClick={renderMp4} disabled={!!renderIssue || rendering}><span className="download-icon"><Film size={19} /></span><span><b>MP4 영상</b><small>{rendering ? '영상 렌더링·다운로드 중…' : renderIssue || (mp4Subtitles.mode === 'off' ? '자막 없이 · 저장한 구도 적용' : mp4Subtitles.mode === 'manual' ? '저장한 수동 문구 · 구도 적용' : '저장된 전사 자막 · 구도 적용')}</small></span><Download size={17} /></button>
        </div>
        {rendering && <button type="button" className="btn secondary" onClick={() => { renderAbort.current?.abort(); notify('MP4 출력을 취소했어요', '편집 내용과 원본은 유지됩니다.'); }}>MP4 출력 취소</button>}
        {serverUser && <div className="project-history" aria-label="프로젝트 버전 및 결과 이력">
          <div className="control-title"><h3>프로젝트 버전</h3><button className="text-link" disabled={historyBusy || syncStatus !== 'saved' || hasUnsavedChanges || !acknowledged} onClick={async () => {
            if (!acknowledged) return;
            const expectedHistory = historyKey;
            setHistoryBusy(true);
            try { const value = await projectHistoryApi.saveVersion(project.id, acknowledged.version, `편집 버전 ${versions.length + 1}`); if (currentHistory.current !== expectedHistory) return; setVersions(current => [value.version, ...current]); notify('현재 편집 상태를 버전으로 저장했어요'); }
            catch (error) { if (currentHistory.current === expectedHistory) notify('버전 저장 실패', error instanceof Error ? error.message : '버전을 저장하지 못했어요.', 'error'); }
            finally { if (currentHistory.current === expectedHistory) setHistoryBusy(false); }
          }}>현재 상태 저장</button></div>
          {versions.length === 0 ? <p className="v3-tool-footnote">저장된 버전이 없습니다.</p> : <div className="history-list">{versions.map(version => <div className="history-row" key={version.id}><span>v{version.versionNumber} · {new Date(version.createdAt).toLocaleString('ko-KR')}</span><button className="text-link" disabled={historyBusy || syncStatus !== 'saved' || hasUnsavedChanges || !acknowledged} onClick={async () => {
            if (!acknowledged) return;
            const expectedHistory = historyKey;
            if (!window.confirm(`v${version.versionNumber}으로 복원할까요?`)) return;
            setHistoryBusy(true);
            try { await projectHistoryApi.restore(project.id, version.id, acknowledged.version); if (currentHistory.current !== expectedHistory) return; notify('버전을 복원했어요'); window.location.reload(); }
            catch (error) { if (currentHistory.current === expectedHistory) notify('버전 복원 실패', error instanceof Error ? error.message : '버전을 복원하지 못했어요.', 'error'); }
            finally { if (currentHistory.current === expectedHistory) setHistoryBusy(false); }
          }}>복원</button></div>)}</div>}
          {config?.mode === 'local' && <><div className="control-title"><h3>렌더링 결과 이력</h3></div>
          {renderResults.length === 0 ? <p className="v3-tool-footnote">아직 생성된 결과가 없습니다.</p> : <div className="history-list">{renderResults.map(result => <div className="history-row" key={result.id}><span>{new Date(result.createdAt).toLocaleString('ko-KR')} · {result.status === 'completed' ? '완료' : '실패'}</span>{result.status === 'completed' && <a className="text-link" href={result.downloadUrl}>다운로드</a>}</div>)}</div>}</>}
        </div>}
        {subtitleError && <div className="opus-transcript-error" role="alert"><p>{subtitleError}</p><button type="button" className="text-link" onClick={transcript.reload}>전사 다시 불러오기</button></div>}
        <p className="opus-output-note">{MP4_RENDER_ENABLED ? '30~60초 · 원본 전체 또는 피사체 중심을 지원합니다. 자막 강조는 서버 지원과 저장 전사를 확인합니다. 렌더·전송은 최대 180초이며 초과하면 중단됩니다.' : 'MP4 출력은 아직 연결되지 않았어요. 자막과 편집 정보는 내려받을 수 있어요.'}</p>
        <div className="result-actions"><Link className="btn secondary" to={'/projects/' + project.id + '?tab=clips'}>클립 목록</Link><button className="btn primary" disabled={!!info.rangeIssue || !!previewIssue || storageError || project.status === 'completed'} onClick={() => { if (updateProject(project.id, { status: 'completed' })) notify('편집 확인을 완료했어요'); }}><Check size={15} />{project.status === 'completed' ? '편집 확인 완료' : '편집 확인 완료하기'}</button></div>
      </section>
    </div>
  </div>;
}
