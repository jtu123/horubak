import { useCallback, useEffect, useRef, useState } from 'react';
import { Link, useParams, useSearchParams } from 'react-router-dom';
import { ArrowLeft, ArrowRight, Check, Download, FileJson, FileText, Film, Info, Layers3, PencilLine } from 'lucide-react';
import { useWorkspace } from '../store';
import { getActiveClip, getProjectClips } from '../workspace-model';
import { downloadText, formatTime, rangeError } from '../lib';
import { describeProject } from '../project-presentation';
import { VideoPreview } from '../components/VideoPreview';
import { getOutputProfile } from '../output-profile';
import { getClipSubtitleExport, loadClipSubtitleUtterances } from '../clip-subtitles';
import type { Utterance } from '../types';
import { fullTrackingApi } from '../services/full-tracking';
import { sourceUploadKey } from '../services/source-upload';
import { recommendationSourceIssue } from '../recommendation-model';
import { useProjectTranscript } from '../services/useProjectTranscript';
import { requestBlob } from '../services/api';
import { projectHistoryApi } from '../services/project-history';
import '../styles/editor-v3.css';

export function Results() {
  const { id } = useParams();
  const [params] = useSearchParams();
  const { projects, notify, videos, storageError: localError, selectClip, updateProject, serverAuth, user, syncStatus } = useWorkspace();
  const storageError = localError || ['error', 'conflict'].includes(syncStatus);
  const serverUser = serverAuth && !!user && !user.guest;
  const storagePlace = serverUser ? (syncStatus === 'saving' ? '서버 저장 중' : '서버 DB') : '현재 브라우저';
  const project = projects.find(item => item.id === id);
  const clips = project ? getProjectClips(project) : [];
  const clip = clips.find(item => item.id === params.get('clip')) ?? (project ? getActiveClip(project) : undefined);
  const transcript = useProjectTranscript(project, serverUser, user?.id, clip?.edit.start ?? 0);
  const sourceKey = JSON.stringify([project ? sourceUploadKey(user?.id, project) : '', clip?.recommendationRef?.sourceUploadId]);
  const [verifiedSource, setVerifiedSource] = useState<{ key: string; source: { uploadId: string } | null; error: string } | null>(null);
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
  const [renderedPreviewUrl, setRenderedPreviewUrl] = useState<string>();
  const [versions, setVersions] = useState<Awaited<ReturnType<typeof projectHistoryApi.versions>>['versions']>([]);
  const [renderResults, setRenderResults] = useState<Awaited<ReturnType<typeof projectHistoryApi.results>>['results']>([]);
  const [historyBusy, setHistoryBusy] = useState(false);
  const onTime = useCallback((value: number) => setTime(value), []);
  const onPlaying = useCallback((value: boolean) => setPlaying(value), []);
  useEffect(() => { setPlaying(false); setTime(clip?.edit.start ?? 0); return () => { if (renderedPreviewUrl) URL.revokeObjectURL(renderedPreviewUrl); }; }, [id, clip?.id, renderedPreviewUrl]);
  useEffect(() => { if (project && clip && project.activeClipId !== clip.id) selectClip(project.id, clip.id); }, [project?.id, project?.activeClipId, clip?.id, selectClip]);
  useEffect(() => {
    if (!project || !serverUser) return;
    const abort = new AbortController();
    void Promise.all([projectHistoryApi.versions(project.id, abort.signal), projectHistoryApi.results(project.id, abort.signal)]).then(([v, r]) => {
      if (!abort.signal.aborted) { setVersions(v.versions); setRenderResults(r.results); }
    }).catch(() => undefined);
    return () => abort.abort();
  }, [project?.id, serverUser]);
  useEffect(() => {
    if (!project || !clip?.recommendationRef || !serverUser) return;
    const abort = new AbortController(); const expected = sourceKey;
    void fullTrackingApi.source(project.id, abort.signal).then(value => {
      if (!abort.signal.aborted) setVerifiedSource({ key: expected, source: value.source, error: '' });
    }).catch(reason => { if (!abort.signal.aborted) setVerifiedSource({ key: expected, source: null, error: reason instanceof Error ? reason.message : '원본을 확인하지 못했어요.' }); });
    return () => abort.abort();
  }, [sourceKey, serverUser]);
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
  const activeUtterance = subtitleItems.find(item => time >= item.start && time < item.end);
  const previewEdit = activeUtterance && edit.subtitleVisible ? { ...edit, subtitle: activeUtterance.text } : edit;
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
  const renderMp4 = async () => {
    if (rendering || info.rangeIssue || previewIssue || !subtitles.available) return;
    setRendering(true);
    try {
      let versionId: string | null = null;
      if (serverUser) {
        const saved = await projectHistoryApi.saveVersion(project.id, `렌더링 버전 ${versions.length + 1}`);
        versionId = saved.version.id; setVersions(current => [saved.version, ...current]);
      }
      const blob = await requestBlob(`/api/projects/${encodeURIComponent(project.id)}/render`, { method: 'POST', body: JSON.stringify({ renderRequestId: crypto.randomUUID(),clipId: clip.id,versionId, startSeconds: edit.start, endSeconds: edit.end, aspectRatio: edit.aspectRatio,layout: edit.layout,cropX: edit.cropX,cropY: edit.cropY,scale: edit.scale, subtitleSrt: edit.subtitleVisible ? subtitles.content : '', subtitleVisible: edit.subtitleVisible, subtitleSize: edit.subtitleSize, subtitleColor: edit.subtitleColor, subtitlePosition: edit.subtitlePosition, subtitleBold: edit.subtitleBold }) });
      const url = URL.createObjectURL(blob); setRenderedPreviewUrl(current => { if (current) URL.revokeObjectURL(current); return url; }); setTime(0); const anchor = document.createElement('a'); anchor.href = url; anchor.download = `${clip.title}.mp4`; anchor.click(); notify('MP4 영상을 만들고 내려받았어요');
      if (serverUser) setRenderResults((await projectHistoryApi.results(project.id)).results);
    } catch (error) { notify('MP4 렌더링 실패', error instanceof Error ? error.message : 'MP4 영상을 만들지 못했어요.', 'error'); } finally { setRendering(false); }
  };
  return <div className="results-page v3-results opus-results">
    <header className="opus-results-heading">
      <div><Link to={'/projects/' + project.id + '?tab=clips'} className="back-link"><ArrowLeft size={15} />클립 목록</Link><h1>{clip.title}</h1><p>{project.title}</p></div>
      <Link className="btn secondary" to={editorPath}><PencilLine size={15} />편집으로 돌아가기</Link>
    </header>
    <div className="results-layout">
      <div className="results-preview"><div className="v3-panel-caption"><h2>클립 미리보기</h2><span>{profile.ratio} · {formatTime(edit.end - edit.start)}</span></div>{previewIssue ? <div className="v3-hub-empty" role="status"><Info size={24} /><p>{previewIssue}</p><Link to={editorPath} className="text-link">편집 화면에서 확인</Link></div> : <VideoPreview project={project} edit={previewEdit} time={time} renderedUrl={renderedPreviewUrl} playing={playing} onTime={onTime} onPlaying={onPlaying} sourceVersion={clip.recommendationRef?.sourceUploadId ?? transcript.source?.uploadId} />}<div className="opus-preview-note"><Info size={14} />원본에 편집 설정을 적용한 미리보기입니다.</div></div>
      <section className="results-card" aria-label="출력과 다운로드">
        <div className="v3-output-heading"><h2>내보내기</h2><span className="tiny-tag">{serverUser ? '서버 작업공간' : '브라우저 데모'}</span></div>
        <div className="opus-output-spec"><span className="opus-output-ratio">{profile.ratio}</span><div><b>{profile.width} × {profile.height}</b><span>{formatTime(edit.end - edit.start)} · {info.sourceLabel}</span></div><Film size={20} /></div>
        <div className="result-facts"><span>원본 구간<b>{formatTime(edit.start)} — {formatTime(edit.end)}</b></span><span>맥락 보정<b>{edit.contextApplied ? '확인 후 적용' : '미적용'}</b></span><span>저장 위치<b>{storageError ? '저장 실패' : storagePlace}</b></span></div>
        {info.rangeIssue && <p className="field-error" role="alert">{info.rangeIssue} 편집 화면에서 수정해 주세요.</p>}
        <h3 className="opus-download-title">파일 형식</h3>
        <div className="download-list">
          <button onClick={srt} disabled={!subtitles.available}><span className="download-icon"><FileText size={19} /></span><span><b>{subtitles.sample ? '샘플 자막' : '원본 전사 자막'}</b><small>{subtitles.description}</small></span><Download size={17} /></button>
          <button onClick={json} disabled={!info.canDownloadJson}><span className="download-icon"><FileJson size={19} /></span><span><b>편집 정보</b><small>JSON · 구간·자막·구도 설정</small></span><Download size={17} /></button>
          <button onClick={renderMp4} disabled={rendering || !!info.rangeIssue || !!previewIssue || !subtitles.available}><span className="download-icon"><Film size={19} /></span><span><b>MP4 영상</b><small>{rendering ? '영상 렌더링 중…' : '자막·구도 설정을 적용한 영상'}</small></span><Download size={17} /></button>
        </div>
        {serverUser && <div className="project-history" aria-label="프로젝트 버전 및 결과 이력">
          <div className="control-title"><h3>프로젝트 버전</h3><button className="text-link" disabled={historyBusy} onClick={async () => {
            setHistoryBusy(true);
            try { const value = await projectHistoryApi.saveVersion(project.id, `편집 버전 ${versions.length + 1}`); setVersions(current => [value.version, ...current]); notify('현재 편집 상태를 버전으로 저장했어요'); }
            catch (error) { notify('버전 저장 실패', error instanceof Error ? error.message : '버전을 저장하지 못했어요.', 'error'); }
            finally { setHistoryBusy(false); }
          }}>현재 상태 저장</button></div>
          {versions.length === 0 ? <p className="v3-tool-footnote">저장된 버전이 없습니다.</p> : <div className="history-list">{versions.map(version => <div className="history-row" key={version.id}><span>v{version.versionNumber} · {new Date(version.createdAt).toLocaleString('ko-KR')}</span><button className="text-link" disabled={historyBusy} onClick={async () => {
            if (!window.confirm(`v${version.versionNumber}으로 복원할까요?`)) return;
            setHistoryBusy(true);
            try { await projectHistoryApi.restore(project.id, version.id); notify('버전을 복원했어요'); window.location.reload(); }
            catch (error) { notify('버전 복원 실패', error instanceof Error ? error.message : '버전을 복원하지 못했어요.', 'error'); }
            finally { setHistoryBusy(false); }
          }}>복원</button></div>)}</div>}
          <div className="control-title"><h3>렌더링 결과 이력</h3></div>
          {renderResults.length === 0 ? <p className="v3-tool-footnote">아직 생성된 결과가 없습니다.</p> : <div className="history-list">{renderResults.map(result => <div className="history-row" key={result.id}><span>{new Date(result.createdAt).toLocaleString('ko-KR')} · {result.status === 'completed' ? '완료' : '실패'}</span>{result.status === 'completed' && <a className="text-link" href={result.downloadUrl}>다운로드</a>}</div>)}</div>}
        </div>}
        {subtitleError && <div className="opus-transcript-error" role="alert"><p>{subtitleError}</p><button type="button" className="text-link" onClick={transcript.reload}>전사 다시 불러오기</button></div>}
        <p className="opus-output-note">MP4는 선택한 구간에 자막과 화면 비율을 적용해 서버에서 생성합니다.</p>
        <div className="result-actions"><Link className="btn secondary" to={'/projects/' + project.id + '?tab=clips'}>클립 목록</Link><button className="btn primary" disabled={!!info.rangeIssue || !!previewIssue || storageError || project.status === 'completed'} onClick={() => { if (updateProject(project.id, { status: 'completed' })) notify('편집 확인을 완료했어요'); }}><Check size={15} />{project.status === 'completed' ? '편집 확인 완료' : '편집 확인 완료하기'}</button></div>
      </section>
    </div>
  </div>;
}
