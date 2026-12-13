import { useCallback, useEffect, useRef, useState } from 'react';
import { Link, useParams, useSearchParams } from 'react-router-dom';
import { ArrowLeft, ArrowRight, Check, Download, FileJson, FileText, Film, Info, Layers3, PencilLine } from 'lucide-react';
import { useWorkspace } from '../store';
import { getActiveClip, getProjectClips } from '../workspace-model';
import { formatTime } from '../lib';
import { VideoPreview } from '../components/VideoPreview';
import { AutoCropStatus } from '../components/AutoCropControls';
import { useInformationAnalysis } from '../services/information';
import { projectHistoryApi } from '../services/project-history';
import { RenderJobList } from '../components/RenderJobList';
import { transcriptPreview } from '../transcript-words';
import { useClipExports } from '../services/useClipExports';
import { useProjectTranscript } from '../services/useProjectTranscript';
import { useMediaConfig } from '../services/useMediaConfig';
import { useAutoCrop } from '../services/useAutoCrop';
import { transcriptExpectation } from '../services/useAssemblyRender';
import '../styles/editor-v3.css';
import '../styles/opus-results-priority.css';

export function Results() {
  const { id } = useParams();
  const [params] = useSearchParams();
  const { projects, notify, selectClip, updateProject, serverAuth, user, syncStatus, hasUnsavedChanges, getRenderSnapshot } = useWorkspace();
  const project = projects.find(item => item.id === id);
  const clips = project ? getProjectClips(project) : [];
  const clip = clips.find(item => item.id === params.get('clip')) ?? (project ? getActiveClip(project) : undefined);
  const serverUser = serverAuth && !!user && !user.guest;
  const renderConfig = useMediaConfig(serverUser, user?.id);
  const transcriptState = useProjectTranscript(project, serverAuth && !!user && !user.guest, user?.id, clip?.edit.start ?? 0);
  const automaticCrop = useAutoCrop(project, clip, renderConfig.config, transcriptExpectation(transcriptState.job));
  const { renderedPreview, profile, info, renderSource, previewIssue, subtitleItems, hasTranscript, subtitles, subtitleError,
    wordTimingAvailable, storagePlace, storageError, renderIssue, outputHint, rendering, exportStatus, transcript,
    renderMp4, cancelRender, json, srt, downloadWordTiming } = useClipExports(project, clip, transcriptState, renderConfig, automaticCrop);
  const information = useInformationAnalysis(project, clip, renderSource, serverUser, user?.id);
  const acknowledged = project && serverUser ? getRenderSnapshot(project.id) : null;
  const [versions, setVersions] = useState<Awaited<ReturnType<typeof projectHistoryApi.versions>>['versions']>([]);
  const [renderResults, setRenderResults] = useState<Awaited<ReturnType<typeof projectHistoryApi.results>>['results']>([]);
  const [historyBusy, setHistoryBusy] = useState(false);
  const [historyTick, setHistoryTick] = useState(0);
  const reloadResults = useCallback(() => setHistoryTick(value => value + 1), []);
  const [time, setTime] = useState(clip?.edit.start ?? 0);
  const [playing, setPlaying] = useState(false);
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
    // 출력 이력은 로컬·AI 서버 출력 모두 서버에 기록된다.
    void projectHistoryApi.results(project.id, abort.signal).then(value => {
      if (!abort.signal.aborted) setRenderResults(value.results);
    }).catch(() => undefined);
    return () => abort.abort();
  }, [historyKey, serverUser, renderedPreview, historyTick]);
  if (!project) return <div className="empty-state"><h1>프로젝트를 찾을 수 없어요</h1><Link className="btn primary" to="/projects">프로젝트 목록</Link></div>;
  if (!clip || !info) return <div className="v3-hub-empty"><Layers3 size={32} /><h1>확인할 클립이 없어요</h1><p>프로젝트에서 클립을 먼저 만들어주세요.</p><Link className="btn primary" to={'/projects/' + project.id}>프로젝트로<ArrowRight size={15} /></Link></div>;
  const edit = clip.edit;
  const previewCaption = transcriptPreview(edit, subtitleItems, time, hasTranscript);
  const editorPath = '/projects/' + project.id + '/editor?clip=' + encodeURIComponent(clip.id);
  return <div className="results-page v3-results opus-results opus-results-priority">
    <header className="opus-results-heading">
      <div><Link to={'/projects/' + project.id + '?tab=clips'} className="back-link"><ArrowLeft size={15} />클립 목록</Link><h1>{clip.title}</h1><p>{project.title}</p></div>
      <Link className="btn secondary" to={editorPath}><PencilLine size={15} />편집으로 돌아가기</Link>
    </header>
    <div className="results-layout">
      <div className="results-preview"><div className="v3-panel-caption"><h2>클립 미리보기</h2><span>{profile.ratio} · {formatTime(edit.end - edit.start)}</span></div>{previewIssue ? <div className="v3-hub-empty" role="status"><Info size={24} /><p>{previewIssue}</p><Link to={editorPath} className="text-link">편집 화면에서 확인</Link></div> : <VideoPreview informationAnalysis={information.analysis} cropPlan={automaticCrop.result?.plan} cropIssue={automaticCrop.issue} project={project} edit={previewCaption.edit} words={previewCaption.words} time={time} playing={playing} onTime={onTime} onPlaying={onPlaying} sourceVersion={clip.recommendationRef?.sourceUploadId ?? renderSource?.uploadId} />}<AutoCropStatus state={automaticCrop} />{renderedPreview && <section aria-label="출력 영상 미리보기"><h3>출력 영상 미리보기</h3><video className="rendered-result-preview" controls playsInline preload="metadata" src={renderedPreview} style={{ width: '100%', maxHeight: '30rem' }} /></section>}<div className="opus-preview-note"><Info size={14} />원본에 편집 설정을 적용한 미리보기입니다.</div></div>
      <section className="results-card" aria-label="출력과 다운로드">
        <div className="v3-output-heading"><h2>내보내기</h2></div>
        <div className="opus-output-spec"><span className="opus-output-ratio">{profile.ratio}</span><div><b>{profile.width} × {profile.height}</b><span>{formatTime(edit.end - edit.start)} · {info.sourceLabel}</span></div><Film size={20} /></div>
        <div className="opus-primary-output">
          <button type="button" className="btn primary opus-mp4-download" onClick={renderMp4} disabled={!!renderIssue || rendering} aria-busy={rendering} aria-describedby={outputHint ? 'mp4-output-status' : undefined} title={renderIssue ?? undefined}><Download size={17} /><span>{rendering ? 'MP4 영상 생성 중…' : 'MP4 영상'}</span></button>
          {outputHint && <p id="mp4-output-status" className="opus-output-status" data-state={exportStatus.state} role={exportStatus.state === 'failed' ? 'alert' : 'status'}>{outputHint}</p>}
          {rendering && <button type="button" className="btn secondary opus-output-cancel" onClick={cancelRender}>영상 만들기 취소</button>}
        </div>
        <div className="result-facts"><span>원본 구간<b>{formatTime(edit.start)} — {formatTime(edit.end)}</b></span><span title={edit.contextApplied && edit.contextCorrection ? edit.contextCorrection.reason : undefined}>앞뒤 다듬기<b>{edit.contextApplied ? edit.contextCorrection ? `${formatTime(edit.contextCorrection.beforeStart)}–${formatTime(edit.contextCorrection.beforeEnd)} → ${formatTime(edit.contextCorrection.afterStart)}–${formatTime(edit.contextCorrection.afterEnd)}` : '확인 후 적용' : '미적용'}</b>{edit.contextApplied && edit.contextCorrection && <small className="result-correction-reason">{edit.contextCorrection.reason}</small>}</span><span>저장 위치<b>{storageError ? '저장 실패' : storagePlace}</b></span></div>
        {info.rangeIssue && <p className="field-error" role="alert">{info.rangeIssue} 편집 화면에서 수정해 주세요.</p>}
        <div className="download-list">
          <button onClick={srt} disabled={!subtitles.available}><span className="download-icon"><FileText size={19} /></span><span><b>{subtitles.sample ? '샘플 자막' : '원본 전사 자막'}</b><small>{subtitles.description}</small></span><Download size={17} /></button>
          <button onClick={json} disabled={!info.canDownloadJson}><span className="download-icon"><FileJson size={19} /></span><span><b>편집 정보</b><small>JSON · 구간·자막·구도 설정</small></span><Download size={17} /></button>
          <button onClick={downloadWordTiming} disabled={!wordTimingAvailable}><span className="download-icon"><FileText size={19} /></span><span><b>어절 시간 자료</b><small>{wordTimingAvailable ? 'JSON · 원본·클립 기준 인식 시각' : '저장된 어절 시간 없음'}</small></span><Download size={17} /></button>
        </div>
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
          {<><div className="control-title"><h3>진행 중인 출력</h3></div>
          <RenderJobList projectId={project.id} enabled={serverUser && !!renderConfig.config?.renderJobVersion} onSettled={reloadResults}
            empty={<p className="v3-tool-footnote">진행 중인 출력이 없습니다.</p>} />
          <div className="control-title"><h3>렌더링 결과 이력</h3></div>
          {renderResults.length === 0 ? <p className="v3-tool-footnote">아직 생성된 결과가 없습니다.</p> : <div className="history-list">{renderResults.map(result => <div className="history-row" key={result.id}><span>{new Date(result.createdAt).toLocaleString('ko-KR')} · {result.displayName} · {result.status === 'completed' ? '완료' : '실패'}{result.status === 'failed' && result.errorMessage ? ` (${result.errorMessage})` : ''}</span>{result.downloadUrl ? <a className="text-link" href={result.downloadUrl}>다운로드</a> : result.status === 'completed' && <small className="v3-tool-footnote">파일 미보관 · 다시 출력해 주세요</small>}</div>)}</div>}</>}
        </div>}
        {subtitleError && <div className="opus-transcript-error" role="alert"><p>{subtitleError}</p><button type="button" className="text-link" onClick={transcript.reload}>자막 다시 불러오기</button></div>}
        <div className="result-actions"><Link className="btn secondary" to={'/projects/' + project.id + '?tab=clips'}>클립 목록</Link><button className="btn secondary" disabled={!!info.rangeIssue || !!previewIssue || storageError || project.status === 'completed'} onClick={() => { if (updateProject(project.id, { status: 'completed' })) notify('편집 확인을 완료했어요'); }}><Check size={15} />{project.status === 'completed' ? '편집 확인 완료' : '편집 확인 완료하기'}</button></div>
      </section>
    </div>
  </div>;
}
