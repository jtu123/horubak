import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { Link, useParams, useSearchParams } from 'react-router-dom';
import { ArrowLeft, Crosshair, Info, Keyboard, Layers3, Plus, Redo2, ShieldCheck, SlidersHorizontal, Subtitles, Undo2, X } from 'lucide-react';
import { getProjectCandidates } from '../data';
import { getSportsSample } from '../sports-samples';
import { useWorkspace } from '../store';
import { getActiveClip, getProjectClips } from '../workspace-model';
import { describeProject } from '../project-presentation';
import { formatTime, rangeError } from '../lib';
import type { Candidate, EditState } from '../types';
import { transcriptPreview } from '../transcript-words';
import { Modal } from '../components/Modal';
import { getOutputProfile } from '../output-profile';
import { EMPTY_EDIT_HISTORY, loadEditHistories, rememberEdit, saveEditHistories, stepEditHistory } from '../edit-history';
import type { EditHistories } from '../edit-history';
import { MP4_RENDER_ENABLED } from '../services/api';
import { renderEditIssue, supportsInformationLayout, supportsWordHighlight } from '../services/media-render';
import { useInformationAnalysis } from '../services/information';
import { DisabledReason } from '../components/DisabledReason';
import { useMediaConfig } from '../services/useMediaConfig';
import { outputAvailability } from '../output-availability';
import { useProjectTranscript } from '../services/useProjectTranscript';
import { usePlaybackTranscript } from '../services/usePlaybackTranscript';
import { TrackingPanel } from '../components/TrackingPanel';
import { useAutoCrop } from '../services/useAutoCrop';
import { transcriptExpectation } from '../services/useAssemblyRender';
import { useNaturalCommand } from '../services/useNaturalCommand';
import { useContextReview } from '../services/useContextReview';
import { EditorTrackingDialog } from '../components/EditorTrackingDialog';
import { EditorExportMenu } from '../components/EditorExportMenu';
import { EditorClipPanel } from '../components/editor/EditorClipPanel';
import type { EditorLeftTab } from '../components/editor/EditorClipPanel';
import { EditorPreviewPanel } from '../components/editor/EditorPreviewPanel';
import { EditorTimeline } from '../components/editor/EditorTimeline';
import { SubtitleInspector } from '../components/editor/SubtitleInspector';
import { CropInspector } from '../components/editor/CropInspector';
import { AiInspector } from '../components/editor/AiInspector';
import type { AiMode } from '../components/editor/AiInspector';
import { ContextReviewModal, SampleReviewModal } from '../components/editor/ContextReviewModals';
import { recommendationContextIssue, recommendationSourceIssue, savedClipCandidate } from '../recommendation-model';
import '../styles/editor-v3.css';
import '../styles/editor-history.css';
import '../styles/editor-reference.css';

type InspectorTab = 'subtitles' | 'crop' | 'ai';
const INSPECTOR_TITLES: Record<InspectorTab, string> = { subtitles: '자막', crop: '구도', ai: 'AI 검토' };

/**
 * 클립 편집 화면. 왼쪽(클립·전사), 가운데(미리보기·타임라인), 오른쪽(자막·구도·AI 검토)을 조립한다.
 *
 * 편집값을 바꾸는 길은 commit(patch) 하나뿐이다. commit은
 *   ① 진행 중인 자연어 명령을 취소하고 ② 저장소에 반영한 뒤 ③ 바뀌기 전 값을 실행 취소 이력에 남긴다.
 * 그래서 각 패널은 edit(현재 값)와 commit만 받으면 되고, 실행 취소도 패널과 상관없이 동작한다.
 */
export function Editor() {
  const { id } = useParams();
  const [params, setParams] = useSearchParams();
  const { projects, createClip, selectClip, updateClip, updateProject, notify, videos, storageError: localStorageError, serverAuth, user, syncStatus } = useWorkspace();
  const storageError = localStorageError || ['error', 'conflict'].includes(syncStatus);
  const project = projects.find(item => item.id === id);
  const clips = project ? getProjectClips(project) : [];
  const requestedClip = clips.find(item => item.id === params.get('clip'));
  const clip = requestedClip ?? (project ? getActiveClip(project) : undefined);
  const clipId = clip?.id;

  // ── 화면 배치 ──
  const [leftTab, setLeftTab] = useState<EditorLeftTab>('source');
  const [rightTab, setRightTab] = useState<InspectorTab>('subtitles');
  const [aiMode, setAiMode] = useState<AiMode>('context');
  const inspectorTrigger = useRef<HTMLButtonElement | null>(null);
  const [inspectorExpanded, setInspectorExpanded] = useState(false);
  const [timelineCollapsed, setTimelineCollapsed] = useState(false);
  const [playbackControlsTarget, setPlaybackControlsTarget] = useState<HTMLDivElement | null>(null);
  const [trackingDialog, setTrackingDialog] = useState<{ projectId: string; open: boolean } | null>(null);
  const trackingTrigger = useRef<HTMLButtonElement>(null);
  const [shortcuts, setShortcuts] = useState(false);
  const [transcriptQuery, setTranscriptQuery] = useState('');
  const [review, setReview] = useState<Candidate | null>(null);

  // ── 재생 ──
  const [playing, setPlaying] = useState(false);
  const [time, setTime] = useState(clip?.edit.start ?? 0);
  const onPlaying = useCallback((value: boolean) => setPlaying(value), []);
  const onTime = useCallback((value: number) => setTime(value), []);

  // ── 서버 데이터 ──
  const previewSourceKey = JSON.stringify([user?.id, project?.id, project?.source, project?.sourceName, project?.duration, project?.fileSize, project?.sourceUrl, project?.sportsSampleId]);
  const [readySource, setReadySource] = useState<{ key: string; uploadId: string } | null>(null);
  const previewSourceVersion = readySource?.key === previewSourceKey ? readySource.uploadId : undefined;
  const canAnalyze = serverAuth && !!user && !user.guest;
  const renderConfig = useMediaConfig(canAnalyze, user?.id);
  const transcriptState = useProjectTranscript(project, canAnalyze, user?.id, clip?.edit.start ?? 0);
  const playbackTranscript = usePlaybackTranscript(clip?.edit, transcriptState);
  const automaticCrop = useAutoCrop(project, clip, renderConfig.config, transcriptExpectation(transcriptState.job));
  const information = useInformationAnalysis(project, clip, transcriptState.source, canAnalyze, user?.id);
  const contextKey = `${user?.id ?? ''}:${id}:${clipId}:${clip?.edit.start}:${clip?.edit.end}`;
  const contextReview = useContextReview(contextKey, transcriptState);
  const natural = useNaturalCommand();
  const cancelNaturalCommand = natural.cancel;

  // 편집 상태·원본이 바뀌면 진행 중인 자연어 명령은 더 이상 맞지 않으므로 취소한다.
  useLayoutEffect(() => {
    cancelNaturalCommand();
    return () => natural.invalidate();
  }, [cancelNaturalCommand, natural.invalidate, user?.id, user?.guest, id, clipId, clip?.edit, previewSourceKey, previewSourceVersion, videos[id ?? '']]);
  const sourceReady = useCallback((uploadId: string) => {
    if (uploadId !== previewSourceVersion) cancelNaturalCommand();
    setReadySource(current => current?.key === previewSourceKey && current.uploadId === uploadId ? current : { key: previewSourceKey, uploadId });
    if (project && !project.sourceUploaded) updateProject(project.id, { sourceUploaded: true });
    transcriptState.syncSource(uploadId);
  }, [previewSourceKey, previewSourceVersion, cancelNaturalCommand, project?.id, project?.sourceUploaded, updateProject, transcriptState.syncSource]);
  useEffect(() => {
    if (project && requestedClip && project.activeClipId !== requestedClip.id) selectClip(project.id, requestedClip.id);
  }, [project?.id, project?.activeClipId, requestedClip?.id, selectClip]);
  useEffect(() => { setTime(clip?.edit.start ?? 0); setPlaying(false); setReview(null); setTranscriptQuery(''); }, [id, clipId]);

  // ── 편집 이력 (클립마다 따로, 최근 20개, 새로고침하면 초기화) ──
  // 실행 취소 이력은 탭을 닫기 전까지 유지한다(새로고침해도 남음). 탭마다 따로 보관한다.
  const [histories, setHistories] = useState<EditHistories>(loadEditHistories);
  useEffect(() => saveEditHistories(histories), [histories]);
  const historyKey = project && clip ? project.id + ':' + clip.id : '';
  const history = histories[historyKey] ?? EMPTY_EDIT_HISTORY;
  const commit = useCallback((patch: Partial<EditState>) => {
    if (!project || !clip || !Object.entries(patch).some(([key, value]) => clip.edit[key as keyof EditState] !== value)) return false;
    const snapshot = { ...clip.edit, aspectRatio: getOutputProfile(clip.edit.aspectRatio).ratio, showSafeArea: clip.edit.showSafeArea ?? false };
    cancelNaturalCommand();
    if (!updateClip(project.id, clip.id, patch)) return false;
    setHistories(old => rememberEdit(old, historyKey, snapshot));
    return true;
  }, [project, clip, historyKey, updateClip, cancelNaturalCommand]);
  const stepHistory = useCallback((direction: 'undo' | 'redo') => {
    if (!project || !clip) return;
    const snapshot = { ...clip.edit, aspectRatio: getOutputProfile(clip.edit.aspectRatio).ratio, showSafeArea: clip.edit.showSafeArea ?? false };
    const result = stepEditHistory(histories, historyKey, snapshot, direction);
    if (!result.edit) return;
    cancelNaturalCommand();
    if (!updateClip(project.id, clip.id, result.edit)) return;
    setHistories(result.histories);
    setTime(result.edit.start); setPlaying(false);
  }, [project, clip, histories, historyKey, updateClip, cancelNaturalCommand]);
  // Ctrl/⌘ Z, Ctrl/⌘ Shift Z, Ctrl Y. 입력칸 안이나 대화상자가 열려 있을 때는 브라우저 기본 동작에 맡긴다.
  useEffect(() => {
    const handleKey = (event: KeyboardEvent) => {
      const target = event.target;
      if (event.defaultPrevented || event.isComposing || event.altKey || !(event.ctrlKey || event.metaKey)
        || document.querySelector('dialog[open], #main-content[inert]')
        || target instanceof Element && target.closest('input,textarea,select,[contenteditable]:not([contenteditable="false"])')) return;
      const key = event.key.toLowerCase();
      const direction = key === 'z' ? event.shiftKey ? 'redo' : 'undo' : key === 'y' && event.ctrlKey && !event.shiftKey ? 'redo' : null;
      if (!direction || !project || !clip) return;
      event.preventDefault();
      stepHistory(direction);
    };
    window.addEventListener('keydown', handleKey);
    return () => window.removeEventListener('keydown', handleKey);
  }, [stepHistory, project, clip]);

  if (!project) return <div className="empty-state"><h1>프로젝트를 찾을 수 없어요</h1><Link to="/projects" className="btn primary">프로젝트 목록</Link></div>;
  if (!clip) {
    const shortSource = project.duration < 30;
    const notReady = !['ready', 'completed'].includes(project.status);
    return <div className="v3-hub-empty">
      <Layers3 size={32} /><h1>편집할 클립을 만들어주세요</h1><p>원본에서 구간을 지정하거나 추천 후보를 채택할 수 있어요.</p>
      <div className="v3-empty-actions">
        <Link className="btn secondary" to={'/projects/' + project.id}>프로젝트로</Link>
        <button className="btn primary" disabled={shortSource || notReady} onClick={() => { const next = createClip(project.id); if (next) setParams({ clip: next }); }}><Plus size={16} />직접 클립 만들기</button>
      </div>
      {shortSource ? <DisabledReason>원본이 30초보다 짧아 클립을 만들 수 없습니다. 30초 이상 영상을 올려 주세요.</DisabledReason>
        : notReady && <DisabledReason>원본 준비가 끝난 뒤 클립을 만들 수 있습니다.</DisabledReason>}
    </div>;
  }

  // ── 화면에 쓰는 계산값 ──
  const edit = clip.edit;
  const output = getOutputProfile(edit.aspectRatio);
  const selected = savedClipCandidate(clip, getProjectCandidates(project));
  // 재생 자막은 왼쪽 전사 목록을 어디까지 넘겼는지와 상관없이 클립 전체 구간을 쓴다.
  const previewCaption = transcriptPreview(edit, playbackTranscript.items, time, !!transcriptState.job || transcriptState.windowItems.length > 0);
  const recommendationMediaIssue = recommendationSourceIssue(clip, transcriptState.source);
  const pinnedContextIssue = recommendationMediaIssue ?? recommendationContextIssue(clip, transcriptState.job);
  const wordHighlightIssue = !supportsWordHighlight(renderConfig.config) ? renderConfig.error || '이 출력 서버는 말하는 어절 강조를 지원하지 않아요.'
    : !edit.subtitleVisible ? '자막 표시를 먼저 켜 주세요.'
    : transcriptState.loading || transcriptState.analyzing ? '서버 전사를 확인하는 중이에요.'
    : pinnedContextIssue || transcriptState.error || playbackTranscript.error || (transcriptState.job?.state !== 'completed'
      || !playbackTranscript.items.some(item => item.words?.some(word => word.endSeconds > edit.start && word.startSeconds < edit.end))
      ? '현재 클립에 시간이 있는 어절이 필요해요. 서버 전사를 먼저 완료해 주세요.' : null);
  const sample = project.source === 'sample';
  const mp4Status = outputAvailability({ enabled: MP4_RENDER_ENABLED, authenticated: canAnalyze, config: renderConfig.config, error: renderConfig.error }).label;
  // 출력 버튼을 누르기 전에, 지금 편집 설정이 MP4로 나갈 수 없는 이유를 편집 화면에서 바로 알려 준다.
  const outputIssue = !sample && canAnalyze && MP4_RENDER_ENABLED && renderConfig.config?.enabled ? renderEditIssue(edit, renderConfig.config) : null;
  const match = getSportsSample(project);
  const error = describeProject(project, edit, !!videos[project.id]).rangeIssue;
  const saveStatus = storageError ? '저장 실패' : serverAuth && !user?.guest
    ? syncStatus === 'saving' ? '서버 저장 중…' : ['error', 'conflict'].includes(syncStatus) ? '서버 저장 확인 필요' : '서버에 저장됨'
    : '브라우저에 저장됨';

  // ── 동작 ──
  const seek = (value: number) => { setTime(value); setPlaying(false); };
  const switchClip = (nextId: string) => { cancelNaturalCommand(); selectClip(project.id, nextId); setParams({ clip: nextId }); };
  const openReview = (candidate: Candidate) => { setReview(candidate); setPlaying(false); };
  const checkContext = () => {
    if (!canAnalyze || !transcriptState.contextReady || transcriptState.analyzing || contextReview.loading || error || pinnedContextIssue) return;
    setPlaying(false);
    void contextReview.check({ projectId: project.id, start: edit.start, end: edit.end, duration: project.duration });
  };
  const applyContext = () => {
    const current = contextReview.review;
    if (!current || current.result.status !== 'expand' || pinnedContextIssue) return;
    const { suggestion, originalStartSeconds, originalEndSeconds } = current.result;
    if (!suggestion || edit.start !== originalStartSeconds || edit.end !== originalEndSeconds) return;
    const invalid = rangeError(suggestion.startSeconds, suggestion.endSeconds, project.duration);
    if (invalid || suggestion.startSeconds > edit.start || suggestion.endSeconds < edit.end) { notify('보정안을 적용할 수 없어요', invalid ?? '현재 구간을 포함하지 않는 보정안입니다.', 'error'); return; }
    if (!commit({ start: suggestion.startSeconds, end: suggestion.endSeconds, contextApplied: true, contextCorrection: {
      source: 'ai', reason: current.result.reason, beforeStart: edit.start, beforeEnd: edit.end,
      afterStart: suggestion.startSeconds, afterEnd: suggestion.endSeconds, appliedAt: new Date().toISOString() } })) return;
    seek(suggestion.startSeconds); contextReview.close(); notify('이 클립에 맥락 보정안을 적용했어요');
  };
  const applySampleReview = (warning: NonNullable<Candidate['warning']>) => {
    const invalid = rangeError(warning.correctedStart, warning.correctedEnd, project.duration);
    if (invalid) { notify('보정안을 적용할 수 없어요', invalid, 'error'); return; }
    commit({ start: warning.correctedStart, end: warning.correctedEnd, contextApplied: true, contextCorrection: {
      source: 'sample', reason: warning.description, beforeStart: edit.start, beforeEnd: edit.end,
      afterStart: warning.correctedStart, afterEnd: warning.correctedEnd, appliedAt: new Date().toISOString() } });
    seek(warning.correctedStart); setReview(null); notify('이 클립에 맥락 보정안을 적용했어요');
  };
  const openInspector = (tool: InspectorTab, trigger: HTMLButtonElement, forceOpen = false) => {
    inspectorTrigger.current = trigger;
    setInspectorExpanded(current => forceOpen || rightTab !== tool || !current);
    setRightTab(tool);
  };
  const closeInspector = () => { setInspectorExpanded(false); inspectorTrigger.current?.focus(); };
  const openTracking = () => {
    setPlaying(false); setInspectorExpanded(false);
    setTrackingDialog({ projectId: project.id, open: true });
  };
  const inspectorTitle = INSPECTOR_TITLES[rightTab];
  const tools: Array<{ tab: InspectorTab; icon: typeof ShieldCheck; label: string }> = [
    { tab: 'ai', icon: ShieldCheck, label: 'AI 검토' },
    { tab: 'subtitles', icon: Subtitles, label: '자막' },
    { tab: 'crop', icon: SlidersHorizontal, label: '구도' },
  ];

  return <div className="editor-page v3-editor opus-editor reference-editor" data-inspector-open={inspectorExpanded} data-timeline-collapsed={timelineCollapsed}>
    <div className="v3-editor-heading">
      <div className="reference-editor-title">
        <Link to={'/projects/' + project.id + '?tab=clips'} className="back-link" aria-label="클립 목록으로 돌아가기" title={project.title}><ArrowLeft size={17} /></Link>
        <div className="v3-editor-title"><h1 title={clip.title}>{clip.title}</h1><span className="v3-count">{formatTime(Math.max(0, edit.end - edit.start))}</span></div>
      </div>
      <div className="v3-editor-actions">
        <label className="v3-clip-switch">
          <Layers3 size={15} /><span className="sr-only">편집할 클립</span>
          <select aria-label="편집할 클립" value={clip.id} onChange={event => switchClip(event.target.value)}>
            {clips.map(item => <option key={item.id} value={item.id}>{item.title}</option>)}
          </select>
        </label>
        <div className="v3-history-actions" role="group" aria-label="편집 이력">
          <button className="icon-button" aria-label="되돌리기" title="되돌리기 (Ctrl/⌘ Z)" disabled={!history.past.length} onClick={() => stepHistory('undo')}><Undo2 size={16} /></button>
          <button className="icon-button" aria-label="다시 실행" title="다시 실행 (Ctrl/⌘ Shift Z)" disabled={!history.future.length} onClick={() => stepHistory('redo')}><Redo2 size={16} /></button>
        </div>
        <button className="icon-button v3-shortcut-help" aria-label="편집 단축키" title="편집 단축키" onClick={() => setShortcuts(true)}><Keyboard size={16} /></button>
        <span className={storageError ? 'v3-save-status is-error' : 'v3-save-status'} role="status">{saveStatus}</span>
        <EditorExportMenu project={project} clip={clip} time={time} transcript={transcriptState} renderConfig={renderConfig} automaticCrop={automaticCrop} onOpen={() => setPlaying(false)} />
      </div>
    </div>
    {sample && <div className="v3-demo-strip"><Info size={14} /><span>{match ? '경기 샘플 영상 · 미리 정한 후보 · ' + mp4Status : '샘플 분석·이미지 · ' + mp4Status}</span></div>}

    <div className="editor-layout">
      <EditorClipPanel project={project} clip={clip} clips={clips} tab={leftTab} onTab={setLeftTab} transcriptState={transcriptState}
        canAnalyze={canAnalyze} ownerId={user?.id} videoUrl={videos[project.id]} sample={sample}
        query={transcriptQuery} onQuery={setTranscriptQuery} time={time} onSeek={seek} onSwitchClip={switchClip} onSourceReady={sourceReady} />

      <div className="editor-center">
        <EditorPreviewPanel project={project} clip={clip} edit={edit} ratio={output.ratio} caption={previewCaption}
          time={time} playing={playing} onTime={onTime} onPlaying={onPlaying} controlsTarget={playbackControlsTarget}
          sourceVersion={clip.recommendationRef?.sourceUploadId ?? automaticCrop.source?.uploadId ?? previewSourceVersion ?? transcriptState.source?.uploadId}
          automaticCrop={automaticCrop} information={information} playbackError={playbackTranscript.error} mediaIssue={recommendationMediaIssue}
          selected={selected} trackingTrigger={trackingTrigger} onOpenCrop={trigger => openInspector('crop', trigger, true)} onOpenTracking={openTracking}
          onShowEvidence={start => { setLeftTab('source'); seek(start); }} onReview={openReview} />
        {outputIssue && <p className="editor-output-issue" role="status"><Info size={14} aria-hidden="true" /><span><b>MP4 출력 전 확인</b> {outputIssue}</span></p>}
        <EditorTimeline project={project} clip={clip} edit={edit} historyKey={historyKey} collapsed={timelineCollapsed} onCollapsed={setTimelineCollapsed}
          controlsRef={setPlaybackControlsTarget} sourceVersion={clip.recommendationRef?.sourceUploadId ?? previewSourceVersion}
          blockedReason={recommendationMediaIssue} time={time} rangeIssue={error} onSeek={seek} commit={commit} />
      </div>

      <aside id="editor-inspector" className="inspector-panel editor-panel v3-inspector" hidden={!inspectorExpanded} aria-label={inspectorTitle}>
        <div className="inspector-heading"><h2>{inspectorTitle}</h2><button type="button" className="icon-button" aria-label="설정 패널 닫기" onClick={closeInspector}><X size={16} /></button></div>
        <div className="inspector-body">
          {rightTab === 'subtitles' && <SubtitleInspector edit={edit} commit={commit} wordHighlightIssue={wordHighlightIssue} />}
          {rightTab === 'crop' && <CropInspector edit={edit} commit={commit} automaticCrop={automaticCrop} onOpenScreenAnalysis={() => { setRightTab('ai'); setAiMode('screen'); }} />}
          {rightTab === 'ai' && <AiInspector mode={aiMode} onMode={setAiMode} project={project} clip={clip} edit={edit} sample={sample} selected={selected}
            canAnalyze={canAnalyze} ownerId={user?.id} transcriptState={transcriptState} rangeIssue={error} pinnedContextIssue={pinnedContextIssue}
            context={{ loading: contextReview.loading, error: contextReview.error, onCheck: checkContext }}
            natural={natural} onApplyNatural={() => void natural.apply({ edit, duration: project.duration })}
            onConfirmNatural={() => natural.confirm({ commit, notify })}
            information={information} informationSaved={syncStatus !== 'saving' && !storageError} canRenderInformation={supportsInformationLayout(renderConfig.config)}
            commit={commit} onReview={setReview} onOpenSource={() => setLeftTab('source')} onSeek={seek} onPause={() => setPlaying(false)} />}
        </div>
      </aside>

      <nav className="reference-editor-tool-rail" aria-label="편집 도구">
        {tools.map(({ tab, icon: Icon, label }) => <button key={tab} type="button" aria-pressed={inspectorExpanded && rightTab === tab} aria-controls="editor-inspector"
          onClick={event => openInspector(tab, event.currentTarget)}><Icon size={21} /><span>{label}</span></button>)}
        <button type="button" aria-pressed={trackingDialog?.projectId === project.id && trackingDialog.open} onClick={openTracking}><Crosshair size={21} /><span>피사체</span></button>
      </nav>
    </div>

    {trackingDialog?.projectId === project.id && <EditorTrackingDialog open={trackingDialog.open}
      onClose={() => setTrackingDialog(current => current ? { ...current, open: false } : null)} returnFocusRef={trackingTrigger}>
      <TrackingPanel key={project.id} presentation="dialog" project={project} clip={clip} enabled={canAnalyze} ownerId={user?.id} videoUrl={videos[project.id]}
        onSourceReady={sourceReady} onTrackingChange={automaticCrop.refresh} onSelectionChange={information.reload} />
    </EditorTrackingDialog>}

    {contextReview.review && <ContextReviewModal review={contextReview.review} edit={edit} onClose={contextReview.close} onApply={applyContext}
      onShowInSource={() => { seek(edit.start); transcriptState.selectTime(edit.start); setLeftTab('source'); contextReview.close(); }} />}

    {shortcuts && <Modal title="편집 단축키" onClose={() => setShortcuts(false)}>
      <table className="v3-shortcut-table"><tbody>
        <tr><th scope="row">되돌리기</th><td><kbd>Ctrl / ⌘ Z</kbd></td></tr>
        <tr><th scope="row">다시 실행</th><td><kbd>Ctrl / ⌘ Shift Z</kbd><br /><kbd>Ctrl Y</kbd></td></tr>
        <tr><th scope="row">대화상자 닫기</th><td><kbd>Esc</kbd></td></tr>
      </tbody></table>
      <p className="v3-shortcut-note">현재 클립의 최근 20개 편집을 이 화면에서 되돌리거나 다시 실행합니다. 새로고침하면 이력은 초기화됩니다. 입력 중에는 브라우저의 글자 되돌리기를 사용합니다.</p>
      <div className="modal-actions"><button className="btn primary" onClick={() => setShortcuts(false)}>확인</button></div>
    </Modal>}

    {review?.warning && <SampleReviewModal candidate={review} warning={review.warning} edit={edit} onClose={() => setReview(null)}
      onApply={() => applySampleReview(review.warning!)} />}
  </div>;
}
