import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { Link, useParams, useSearchParams } from 'react-router-dom';
import { ArrowLeft, ArrowRight, Check, ChevronDown, ChevronRight, ChevronUp, Crosshair, FileText, Info, Keyboard, Layers3, MessageSquare, Plus, Redo2, ScanLine, Search, ShieldCheck, SlidersHorizontal, Subtitles, Undo2, X } from 'lucide-react';
import { getProjectCandidates, getProjectEvidence } from '../data';
import { getSportsSample } from '../sports-samples';
import { useWorkspace } from '../store';
import { getActiveClip, getProjectClips } from '../workspace-model';
import { describeProject } from '../project-presentation';
import { formatTime, rangeError } from '../lib';
import type { Candidate, EditState, Utterance } from '../types';
import { PillTabs } from '../components/lucian/PillTabs';
import { SourceReconnect, VideoPreview } from '../components/VideoPreview';
import { transcriptPreview } from '../transcript-words';
import { Modal } from '../components/Modal';
import { OutputControls } from '../components/OutputControls';
import { getOutputProfile } from '../output-profile';
import { EMPTY_EDIT_HISTORY, rememberEdit, stepEditHistory } from '../edit-history';
import type { EditHistories } from '../edit-history';
import { analysisApi } from '../services/analysis';
import { MP4_RENDER_ENABLED } from '../services/api';
import { renderEditIssue, supportsInformationLayout, supportsWordHighlight } from '../services/media-render';
import { useInformationAnalysis } from '../services/information';
import { DisabledReason } from '../components/DisabledReason';
import { InformationPanel } from '../components/InformationPanel';
import { FullInformationPanel } from '../components/FullInformationPanel';
import { useMediaConfig } from '../services/useMediaConfig';
import { outputAvailability } from '../output-availability';
import type { ContextResult } from '../services/analysis';
import { useProjectTranscript } from '../services/useProjectTranscript';
import { usePlaybackTranscript } from '../services/usePlaybackTranscript';
import { TranscriptAnalysis } from '../components/TranscriptAnalysis';
import { ClipTimeline } from '../components/ClipTimeline';
import { TrackingPanel } from '../components/TrackingPanel';
import { AutoCropControls, AutoCropStatus } from '../components/AutoCropControls';
import { useAutoCrop } from '../services/useAutoCrop';
import { transcriptExpectation } from '../services/useAssemblyRender';
import { EditorTrackingDialog } from '../components/EditorTrackingDialog';
import { EditorExportMenu } from '../components/EditorExportMenu';
import { recommendationContextIssue, recommendationSourceIssue, savedClipCandidate } from '../recommendation-model';
import { createNaturalEditRequests, parseNaturalEditCommand, validateNaturalEditCommand } from '../natural-edit-command';
import '../styles/editor-v3.css';
import '../styles/editor-history.css';
import '../styles/editor-reference.css';

const NATURAL_COMMAND_PENDING = '편집 요청을 해석하고 있어요.';
const LAYOUT_LABELS = { speaker: '피사체 중심', full: '원본 전체', material: '자료 중심', split: '분할 화면' };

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
  const [leftTab, setLeftTab] = useState<'clips' | 'source'>('source');
  const [rightTab, setRightTab] = useState<'subtitles' | 'crop' | 'ai'>('subtitles');
  const inspectorTrigger = useRef<HTMLButtonElement | null>(null);
  const [inspectorExpanded, setInspectorExpanded] = useState(false);
  const [timelineCollapsed, setTimelineCollapsed] = useState(false);
  const [playbackControlsTarget, setPlaybackControlsTarget] = useState<HTMLDivElement | null>(null);
  const [trackingDialog, setTrackingDialog] = useState<{ projectId: string; open: boolean } | null>(null);
  const trackingTrigger = useRef<HTMLButtonElement>(null);
  const [aiMode, setAiMode] = useState<'context' | 'command' | 'screen'>('context');
  const [naturalCommand, setNaturalCommand] = useState('');
  const [naturalCommandMessage, setNaturalCommandMessage] = useState('');
  const [naturalCommandLoading, setNaturalCommandLoading] = useState(false);
  const [naturalRequests] = useState(createNaturalEditRequests);
  const cancelNaturalCommand = useCallback(() => {
    naturalRequests.invalidate(); setNaturalCommandLoading(false);
    setNaturalCommandMessage(message => message === NATURAL_COMMAND_PENDING ? '편집 상태가 바뀌어 이전 요청을 취소했어요. 다시 요청해 주세요.' : message);
  }, [naturalRequests]);
  const [playing, setPlaying] = useState(false);
  const [time, setTime] = useState(clip?.edit.start ?? 0);
  const [histories, setHistories] = useState<EditHistories>({});
  const [review, setReview] = useState<Candidate | null>(null);
  const [transcriptQuery, setTranscriptQuery] = useState('');
  const [shortcuts, setShortcuts] = useState(false);
  const previewSourceKey = JSON.stringify([user?.id, project?.id, project?.source, project?.sourceName, project?.duration, project?.fileSize, project?.sourceUrl, project?.sportsSampleId]);
  const [readySource, setReadySource] = useState<{ key: string; uploadId: string } | null>(null);
  const previewSourceVersion = readySource?.key === previewSourceKey ? readySource.uploadId : undefined;
  const canAnalyze = serverAuth && !!user && !user.guest;
  const renderConfig = useMediaConfig(canAnalyze, user?.id);
  const transcriptState = useProjectTranscript(project, canAnalyze, user?.id, clip?.edit.start ?? 0);
  const playbackTranscript = usePlaybackTranscript(clip?.edit, transcriptState);
  const automaticCrop = useAutoCrop(project, clip, renderConfig.config, transcriptExpectation(transcriptState.job));
  const information = useInformationAnalysis(project, clip, transcriptState.source, canAnalyze, user?.id);
  const [contextReview, setContextReview] = useState<{ key: string; identity: string; result: ContextResult; items: Utterance[] } | null>(null);
  const [contextLoading, setContextLoading] = useState(false);
  const [contextError, setContextError] = useState('');
  const contextKey = `${user?.id ?? ''}:${id}:${clipId}:${clip?.edit.start}:${clip?.edit.end}`;
  const activeContext = useRef(contextKey); activeContext.current = contextKey;
  const contextAbort = useRef<AbortController | null>(null);
  useEffect(() => {
    setContextReview(null); setContextLoading(false); setContextError('');
    contextAbort.current?.abort();
    return () => contextAbort.current?.abort();
  }, [contextKey, transcriptState.identity]);
  const currentTranscript = useRef(transcriptState.identity); currentTranscript.current = transcriptState.identity;
  useLayoutEffect(() => {
    cancelNaturalCommand();
    return () => naturalRequests.invalidate();
  }, [cancelNaturalCommand, naturalRequests, user?.id, user?.guest, id, clipId, clip?.edit, previewSourceKey, previewSourceVersion, videos[id ?? '']]);
  const sourceReady = useCallback((uploadId: string) => {
    if (uploadId !== previewSourceVersion) cancelNaturalCommand();
    setReadySource(current => current?.key === previewSourceKey && current.uploadId === uploadId ? current : { key: previewSourceKey, uploadId });
    if (project && !project.sourceUploaded) updateProject(project.id, { sourceUploaded: true });
    transcriptState.syncSource(uploadId);
  }, [previewSourceKey, previewSourceVersion, cancelNaturalCommand, project?.id, project?.sourceUploaded, updateProject, transcriptState.syncSource]);
  const onPlaying = useCallback((value: boolean) => setPlaying(value), []);
  const onTime = useCallback((value: number) => setTime(value), []);
  useEffect(() => {
    if (project && requestedClip && project.activeClipId !== requestedClip.id) selectClip(project.id, requestedClip.id);
  }, [project?.id, project?.activeClipId, requestedClip?.id, selectClip]);
  useEffect(() => { setTime(clip?.edit.start ?? 0); setPlaying(false); setReview(null); setTranscriptQuery(''); }, [id, clipId]);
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
  if (!clip) return <div className="v3-hub-empty"><Layers3 size={32} /><h1>편집할 클립을 만들어주세요</h1><p>원본에서 구간을 지정하거나 추천 후보를 채택할 수 있어요.</p><div className="v3-empty-actions"><Link className="btn secondary" to={'/projects/' + project.id}>프로젝트로</Link><button className="btn primary" disabled={project.duration < 30 || !['ready', 'completed'].includes(project.status)} onClick={() => { const next = createClip(project.id); if (next) setParams({ clip: next }); }}><Plus size={16} />직접 클립 만들기</button></div>{project.duration < 30 ? <DisabledReason>원본이 30초보다 짧아 클립을 만들 수 없습니다. 30초 이상 영상을 올려 주세요.</DisabledReason> : !['ready', 'completed'].includes(project.status) && <DisabledReason>원본 준비가 끝난 뒤 클립을 만들 수 있습니다.</DisabledReason>}</div>;
  const edit = clip.edit;
  const output = getOutputProfile(edit.aspectRatio);
  const candidates = getProjectCandidates(project);
  const transcript = transcriptState.items;
  const evidence = getProjectEvidence(project);
  const visibleTranscript = transcript.filter(item => item.text.toLocaleLowerCase('ko-KR').includes(transcriptQuery.trim().toLocaleLowerCase('ko-KR')));
  const selected = savedClipCandidate(clip, candidates);
  // Playback keeps the complete clip independently of transcript list browsing.
  const previewCaption = transcriptPreview(edit, playbackTranscript.items, time,
    !!transcriptState.job || transcriptState.windowItems.length > 0);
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
  const seek = (value: number) => { setTime(value); setPlaying(false); };
  const applyNaturalCommand = async () => {
    const instruction = naturalCommand.trim();
    if (!instruction) { setNaturalCommandMessage('편집 요청을 입력해 주세요.'); return; }
    const pending = naturalRequests.begin();
    setNaturalCommandLoading(true); setNaturalCommandMessage(NATURAL_COMMAND_PENDING);
    try {
      const command = await analysisApi.interpretEdit(instruction, {
        subtitlePosition: edit.subtitlePosition, subtitleSize: edit.subtitleSize, aspectRatio: output.ratio,
        start: edit.start, end: edit.end, sourceDuration: project.duration,
      }, pending.signal);
      if (!pending.isCurrent()) return;
      const result = validateNaturalEditCommand(command, edit, project.duration);
      if ('patch' in result) {
        if (!commit(result.patch)) { setNaturalCommandMessage('변경 사항을 적용하지 않았어요. 현재 편집 상태와 저장 권한을 확인해 주세요.'); return; }
        setNaturalCommandMessage(result.summary); notify('AI 자연어 편집 적용', result.summary);
      } else {
        setNaturalCommandMessage('message' in result ? result.message : result.error);
      }
    } catch (reason) {
      if (!pending.isCurrent()) return;
      const result = parseNaturalEditCommand(instruction, edit);
      if ('patch' in result) {
        if (commit(result.patch)) setNaturalCommandMessage(`${result.summary} (로컬 보조 해석)`);
        else setNaturalCommandMessage('변경 사항을 적용하지 않았어요. 현재 편집 상태와 저장 권한을 확인해 주세요.');
      } else setNaturalCommandMessage('message' in result ? result.message : reason instanceof Error ? reason.message : result.error);
    } finally { if (pending.isCurrent()) setNaturalCommandLoading(false); }
  };
  const switchClip = (nextId: string) => { cancelNaturalCommand(); selectClip(project.id, nextId); setParams({ clip: nextId }); };
  const checkContext = async () => {
    if (!canAnalyze || !transcriptState.contextReady || transcriptState.analyzing || contextLoading || error || pinnedContextIssue) return;
    contextAbort.current?.abort();
    const abort = new AbortController(); contextAbort.current = abort;
    const requestKey = contextKey;
    const requestTranscript = transcriptState.identity;
    setContextLoading(true); setContextError(''); setContextReview(null); setPlaying(false);
    try {
      const items = await transcriptState.contextItems(edit.start, edit.end, abort.signal);
      abort.signal.throwIfAborted();
      if (transcriptState.job && !transcriptState.job.sourceSha256) throw new Error('전사 원본의 지문을 확인하지 못했어요. 다시 불러와 주세요.');
      const expected = transcriptState.job ? { expectedJobId: transcriptState.job.id, expectedSourceSha256: transcriptState.job.sourceSha256! } : undefined;
      const result = await analysisApi.context(project.id, edit.start, edit.end, project.duration, abort.signal, expected);
      if (!abort.signal.aborted && activeContext.current === requestKey) {
        if (currentTranscript.current !== requestTranscript) setContextError('전사가 변경됐어요. 현재 구간의 맥락을 다시 확인해 주세요.');
        else setContextReview({ key: requestKey, identity: requestTranscript, result, items });
      }
    } catch (reason) {
      if (!abort.signal.aborted && activeContext.current === requestKey) setContextError(reason instanceof Error ? reason.message : '맥락을 확인하지 못했어요.');
    } finally { if (!abort.signal.aborted && activeContext.current === requestKey) setContextLoading(false); }
  };
  const applyContext = () => {
    if (!contextReview || contextReview.key !== contextKey || contextReview.identity !== transcriptState.identity || contextReview.result.status !== 'expand' || pinnedContextIssue) return;
    const { suggestion, originalStartSeconds, originalEndSeconds } = contextReview.result;
    if (!suggestion || edit.start !== originalStartSeconds || edit.end !== originalEndSeconds) return;
    const invalid = rangeError(suggestion.startSeconds, suggestion.endSeconds, project.duration);
    if (invalid || suggestion.startSeconds > edit.start || suggestion.endSeconds < edit.end) { notify('보정안을 적용할 수 없어요', invalid ?? '현재 구간을 포함하지 않는 보정안입니다.', 'error'); return; }
    if (!commit({ start: suggestion.startSeconds, end: suggestion.endSeconds, contextApplied: true, contextCorrection: {
      source: 'ai', reason: contextReview.result.reason, beforeStart: edit.start, beforeEnd: edit.end,
      afterStart: suggestion.startSeconds, afterEnd: suggestion.endSeconds, appliedAt: new Date().toISOString() } })) return;
    seek(suggestion.startSeconds); setContextReview(null); notify('이 클립에 맥락 보정안을 적용했어요');
  };
  const openInspector = (tool: typeof rightTab, trigger: HTMLButtonElement, forceOpen = false) => {
    inspectorTrigger.current = trigger;
    setInspectorExpanded(current => forceOpen || rightTab !== tool || !current);
    setRightTab(tool);
  };
  const closeInspector = () => { setInspectorExpanded(false); inspectorTrigger.current?.focus(); };
  const openTracking = () => {
    setPlaying(false); setInspectorExpanded(false);
    setTrackingDialog({ projectId: project.id, open: true });
  };
  const inspectorTitle = rightTab === 'subtitles' ? '자막' : rightTab === 'crop' ? '구도' : 'AI 검토';
  return <div className="editor-page v3-editor opus-editor reference-editor" data-inspector-open={inspectorExpanded} data-timeline-collapsed={timelineCollapsed}>
    <div className="v3-editor-heading"><div className="reference-editor-title"><Link to={'/projects/' + project.id + '?tab=clips'} className="back-link" aria-label="클립 목록으로 돌아가기" title={project.title}><ArrowLeft size={17} /></Link><div className="v3-editor-title"><h1 title={clip.title}>{clip.title}</h1><span className="v3-count">{formatTime(Math.max(0, edit.end - edit.start))}</span></div></div>
      <div className="v3-editor-actions"><label className="v3-clip-switch"><Layers3 size={15} /><span className="sr-only">편집할 클립</span><select aria-label="편집할 클립" value={clip.id} onChange={event => switchClip(event.target.value)}>{clips.map(item => <option key={item.id} value={item.id}>{item.title}</option>)}</select></label>
        <div className="v3-history-actions" role="group" aria-label="편집 이력"><button className="icon-button" aria-label="되돌리기" title="되돌리기 (Ctrl/⌘ Z)" disabled={!history.past.length} onClick={() => stepHistory('undo')}><Undo2 size={16} /></button><button className="icon-button" aria-label="다시 실행" title="다시 실행 (Ctrl/⌘ Shift Z)" disabled={!history.future.length} onClick={() => stepHistory('redo')}><Redo2 size={16} /></button></div>
        <button className="icon-button v3-shortcut-help" aria-label="편집 단축키" title="편집 단축키" onClick={() => setShortcuts(true)}><Keyboard size={16} /></button>
        <span className={storageError ? 'v3-save-status is-error' : 'v3-save-status'} role="status">{storageError ? '저장 실패' : (serverAuth && !user?.guest ? (syncStatus === 'saving' ? '서버 저장 중…' : ['error', 'conflict'].includes(syncStatus) ? '서버 저장 확인 필요' : '서버에 저장됨') : '브라우저에 저장됨')}</span>
        <EditorExportMenu project={project} clip={clip} time={time} transcript={transcriptState} renderConfig={renderConfig} automaticCrop={automaticCrop} onOpen={() => setPlaying(false)} />
      </div>
    </div>
    {sample && <div className="v3-demo-strip"><Info size={14} /><span>{match ? '경기 샘플 영상 · 미리 정한 후보 · ' + mp4Status : '샘플 분석·이미지 · ' + mp4Status}</span></div>}
    <div className="editor-layout">
      <aside className="candidate-panel editor-panel v3-editor-explorer">
        <PillTabs label="편집 탐색" value={leftTab} onChange={setLeftTab} options={[{ value: 'clips', label: '내 클립' }, { value: 'source', label: '전사·근거' }]} />
        {leftTab === 'clips' ? <><div className="panel-subheading"><span>저장한 클립</span><b>{clips.length}</b></div><div className="v3-editor-clips">{clips.map((item, index) => <button key={item.id} className={'v3-editor-clip' + (item.id === clip.id ? ' selected' : '')} aria-pressed={item.id === clip.id} onClick={() => switchClip(item.id)}><span className="v3-editor-clip-index">{String(index + 1).padStart(2, '0')}</span><span><b>{item.title}</b><small>{formatTime(item.edit.start)} — {formatTime(item.edit.end)}</small></span>{item.id === clip.id && <Check size={14} />}</button>)}</div><Link className="v3-explorer-link" to={'/projects/' + project.id + '?tab=candidates'}><Plus size={14} />다른 후보에서 클립 만들기<ArrowRight size={14} /></Link></> : <><div className="panel-subheading"><span>{transcript.length ? '발화 근거' : '장면·이벤트 근거'}</span><b>{transcript.length || evidence.length}</b></div><details className="reference-transcript-analysis" open={!transcriptState.job || transcriptState.analyzing || !!transcriptState.error || !!transcriptState.job?.error}><summary>{transcriptState.job?.state === 'completed' ? '전체 한국어 전사 완료' : '전체 영상 한국어 전사'}<ChevronDown size={13} /></summary><TranscriptAnalysis project={project} videoUrl={videos[project.id]} enabled={canAnalyze} ownerId={user?.id} transcript={transcriptState} onSourceReady={sourceReady} /></details><div className="opus-transcript-search"><Search size={14} /><input type="search" aria-label="현재 전사 페이지 검색" placeholder="현재 페이지 검색" value={transcriptQuery} onChange={event => setTranscriptQuery(event.target.value)} /></div><div className="v3-editor-evidence">{transcript.length ? <>{visibleTranscript.map(item => <button key={item.id} className={'v3-evidence-row' + (time >= item.start && time < item.end ? ' is-current' : '')} onClick={() => seek(item.start)}><span>{formatTime(item.start)}<b>{item.speaker}</b></span><p>{item.text}</p></button>)}{!visibleTranscript.length && <p className="opus-transcript-no-results" role="status">일치하는 발화가 없어요.</p>}</> : evidence.length ? evidence.map(item => <button key={item.id} className={'v3-evidence-row' + (time >= item.start && time < item.end ? ' is-current' : '')} onClick={() => seek(item.start)}><span>{formatTime(item.start)}<b>{item.kind === 'sound' ? '소리' : '장면'}</b></span><h3>{item.title}</h3><p>{item.description}</p></button>) : <div className="v3-evidence-empty"><ScanLine size={26} /><h3>{transcriptState.loading || transcriptState.windowLoading ? '전사 불러오는 중…' : transcriptState.job ? '다른 전사 구간도 확인할 수 있어요' : '저장된 전사가 없어요'}</h3><p>{transcriptState.job ? '위의 전사 구간 이동에서 확인할 위치를 선택하세요.' : '한국어 전사를 시작하거나 원본에서 직접 구간을 지정하세요.'}</p></div>}</div>{sample && !transcript.length && <div className="v3-inline-note"><Info size={13} />음성 없는 영상의 샘플입니다.</div>}</>}
      </aside>
      <div className="editor-center">
        <section className="preview-panel"><div className="preview-toolbar"><span className="sr-only">미리보기</span><div className="reference-canvas-tools"><button type="button" aria-label={'화면 비율 ' + output.ratio} onClick={event => openInspector('crop', event.currentTarget, true)}>{output.ratio}</button><button type="button" onClick={event => openInspector('crop', event.currentTarget, true)}><SlidersHorizontal size={14} />{LAYOUT_LABELS[edit.layout]}</button><button ref={trackingTrigger} type="button" aria-label="피사체 추적 열기" onClick={openTracking}><Crosshair size={14} />피사체 추적</button></div></div>{recommendationMediaIssue ? <div className="v3-hub-empty" role="status"><Info size={24} /><p>{recommendationMediaIssue}</p><Link className="text-link" to={'/projects/' + project.id + '?tab=candidates'}>프로젝트에서 다시 추천<ArrowRight size={14} /></Link></div> : <><VideoPreview informationAnalysis={information.analysis} project={project} edit={previewCaption.edit} words={previewCaption.words} time={time} playing={playing} onTime={onTime} onPlaying={onPlaying} controlsTarget={playbackControlsTarget} sourceVersion={clip.recommendationRef?.sourceUploadId ?? automaticCrop.source?.uploadId ?? previewSourceVersion ?? transcriptState.source?.uploadId} cropPlan={automaticCrop.result?.plan} cropIssue={automaticCrop.issue} /><AutoCropStatus state={automaticCrop} />{playbackTranscript.error && <p className="field-error" role="alert">{playbackTranscript.error}</p>}<SourceReconnect project={project} /></>}{selected && <details className="v3-reason opus-clip-reason"><summary><span>{selected.evidenceKind === 'scene' ? <ScanLine size={14} /> : <FileText size={14} />}선정 근거</span><ChevronRight size={14} /></summary><div className="opus-reason-content"><p>{selected.reason}</p>{selected.evidence?.map(item => <p key={item.id} className="muted">{formatTime(item.start)} · {item.description}</p>)}{selected.warnings?.map((warning, index) => <p key={index} className="field-error">{warning}</p>)}<button className="text-link" onClick={() => { setLeftTab('source'); seek(selected.start); }}>원본 근거<ArrowRight size={13} /></button>{selected.warning && <button className="v3-context-open" onClick={() => { setReview(selected); setPlaying(false); }}><ShieldCheck size={15} /><span>{edit.contextApplied ? '맥락 보정 적용됨' : selected.warning.title}</span><ChevronRight size={14} /></button>}</div></details>}</section>
        {outputIssue && <p className="editor-output-issue" role="status"><Info size={14} aria-hidden="true" /><span><b>MP4 출력 전 확인</b> {outputIssue}</span></p>}
        <section className="timeline editor-panel v3-timeline" data-collapsed={timelineCollapsed} aria-label="클립 구간 편집"><div className="timeline-heading"><button type="button" className="icon-button reference-timeline-collapse" aria-label={timelineCollapsed ? '타임라인 펼치기' : '타임라인 접기'} aria-expanded={!timelineCollapsed} aria-controls="editor-timeline-track" onClick={() => setTimelineCollapsed(value => !value)}>{timelineCollapsed ? <ChevronUp size={16} /> : <ChevronDown size={16} />}</button><h2 className="sr-only">타임라인 <small>원본 기준</small></h2><div className="reference-playback-controls" ref={setPlaybackControlsTarget} /><span className="reference-timeline-range">{formatTime(edit.start)} — {formatTime(edit.end)}<b>{Math.max(0, edit.end - edit.start).toLocaleString("ko-KR", { maximumFractionDigits: 1 })}초</b></span></div><div id="editor-timeline-track" className="reference-timeline-track"><ClipTimeline key={historyKey} project={project} sourceVersion={clip.recommendationRef?.sourceUploadId ?? previewSourceVersion} blockedReason={recommendationMediaIssue} subtitle={edit.subtitleVisible ? edit.subtitle : undefined} range={edit} duration={project.duration} title={clip.title} time={time} onSeek={seek} onCommit={next => { if (commit({ ...next, contextApplied: false })) seek(next.start); }} /></div><div className="range-inputs" hidden={timelineCollapsed}><label>시작<input aria-label="클립 시작 초" type="number" min={0} max={Math.max(0, edit.end - 30)} value={edit.start} step={1} onChange={event => { const start = Number(event.target.value); commit({ start, contextApplied: false }); seek(start); }} /><span>초</span></label><span>—</span><label>종료<input aria-label="클립 종료 초" type="number" min={edit.start + 30} max={project.duration} value={edit.end} step={1} onChange={event => commit({ end: Number(event.target.value), contextApplied: false })} /><span>초</span></label><span className={'range-validation' + (error ? ' invalid' : '')}>{error ? <><Info size={13} />{error}</> : <><Check size={13} />30~60초 구간</>}</span></div></section>
      </div>
      <aside id="editor-inspector" className="inspector-panel editor-panel v3-inspector" hidden={!inspectorExpanded} aria-label={inspectorTitle}><div className="inspector-heading"><h2>{inspectorTitle}</h2><button type="button" className="icon-button" aria-label="설정 패널 닫기" onClick={closeInspector}><X size={16} /></button></div><div className="inspector-body">
       {rightTab === 'subtitles' && <>
  <div className="control-title">
    <h3>자막 표시</h3>

    <button
      className={'toggle' + (edit.subtitleVisible ? ' on' : '')}
      role="switch"
      aria-checked={edit.subtitleVisible}
      aria-label="자막 표시"
      onClick={() =>
        commit({ subtitleVisible: !edit.subtitleVisible })
      }
    >
      <span />
    </button>
  </div>

  <label className="field-label" htmlFor="subtitle">
    자막 문구
  </label>

  <textarea
    id="subtitle"
    className="text-input subtitle-text"
    maxLength={120}
    value={edit.subtitle}
    onChange={event =>
      commit({ subtitle: event.target.value })
    }
    placeholder="자막 내용을 입력하세요."
  />

  <label
    className="range-label"
    htmlFor="subtitle-size"
  >
    글자 크기
    <b title="출력 영상 기준 크기예요. 미리보기는 최종 MP4와 같은 비율로 보여요.">{edit.subtitleSize}</b>
  </label>

  <input
    id="subtitle-size"
    type="range"
    min={16}
    max={48}
    value={edit.subtitleSize}
    onChange={event =>
      commit({
        subtitleSize: Number(event.target.value)
      })
    }
  />

  <span className="field-label v3-control-label">
    자막 위치
  </span>

  <div className="subtitle-position-picker">
    <button
      className={
        edit.subtitlePosition === 'top'
          ? 'selected'
          : ''
      }
      onClick={() =>
        commit({ subtitlePosition: 'top' })
      }
    >
      상단
    </button>

    <button
      className={
        edit.subtitlePosition === 'center'
          ? 'selected'
          : ''
      }
      onClick={() =>
        commit({ subtitlePosition: 'center' })
      }
    >
      중앙
    </button>

    <button
      className={
        edit.subtitlePosition === 'bottom'
          ? 'selected'
          : ''
      }
      onClick={() =>
        commit({ subtitlePosition: 'bottom' })
      }
    >
      하단
    </button>
  </div>

  <div className="control-title">
    <h3>강조 효과</h3>

    <button
      className={
        'toggle' +
        (edit.subtitleBold ? ' on' : '')
      }
      role="switch"
      aria-checked={edit.subtitleBold}
      aria-label="자막 굵게"
      onClick={() =>
        commit({
          subtitleBold: !edit.subtitleBold
        })
      }
    >
      <span />
    </button>
  </div>

  <div className="control-title">
    <h3>말하는 어절 강조</h3>
    <button type="button" className={'toggle' + (edit.subtitleWordHighlight === true ? ' on' : '')} role="switch"
      aria-checked={edit.subtitleWordHighlight === true} aria-label="말하는 어절 강조" aria-describedby="word-highlight-status"
      disabled={edit.subtitleWordHighlight !== true && !!wordHighlightIssue}
      onClick={() => { if (edit.subtitleWordHighlight === true || !wordHighlightIssue) commit({ subtitleWordHighlight: edit.subtitleWordHighlight !== true }); }}><span /></button>
  </div>
  <p id="word-highlight-status" className="v3-tool-footnote" role="status">{wordHighlightIssue || '실제 어절이 말해지는 동안 밑줄을 표시합니다.'}</p>

  <label
    className="field-label"
    htmlFor="subtitle-keywords"
  >
    강조할 핵심어
  </label>

  <input
    id="subtitle-keywords"
    className="text-input"
    placeholder="예: AI, 데이터, 핵심"
    value={edit.subtitleHighlightKeywords.join(', ')}
    onChange={event => {
      const keywords = event.target.value
        .split(',')
        .map(keyword => keyword.trim())
        .filter(Boolean);

      commit({
        subtitleHighlightKeywords: keywords
      });
    }}
  />

  <span className="field-label v3-control-label">
    자막 색상
  </span>

  <div className="color-swatches">
    {[
      '#ffffff',
      '#ffe18b',
      '#a7edcf',
      '#b8caff',
      '#ffb3a5'
    ].map(color => (
      <button
        key={color}
        aria-label={'자막 색상 ' + color}
        aria-pressed={
          color === edit.subtitleColor
        }
        style={{
          background: color
        }}
        onClick={() =>
          commit({
            subtitleColor: color
          })
        }
      >
        {color === edit.subtitleColor && (
          <Check size={15} />
        )}
      </button>
    ))}
  </div>

  <span className="field-label v3-control-label">
    강조 색상
  </span>

  <div className="color-swatches">
    {[
      '#ffe18b',
      '#ff8f8f',
      '#8fd3ff',
      '#a7edcf'
    ].map(color => (
      <button
        key={color}
        aria-label={'강조 색상 ' + color}
        aria-pressed={
          color === edit.subtitleHighlightColor
        }
        style={{
          background: color
        }}
        onClick={() =>
          commit({
            subtitleHighlightColor: color
          })
        }
      >
        {color === edit.subtitleHighlightColor && (
          <Check size={15} />
        )}
      </button>
    ))}
  </div>

  <div className="settings-note">
    <Info size={14} />
    핵심어를 쉼표로 구분하면 미리보기에서 강조됩니다.
  </div></>}
        {rightTab === 'crop' && <><OutputControls edit={edit} onChange={commit} /><AutoCropControls edit={edit} state={automaticCrop} onChange={commit} /><div className="control-title"><h3>화면 구성</h3><span className="tiny-tag">수동</span></div><div className="layout-picker"><button className={edit.layout === 'speaker' ? 'selected' : ''} onClick={() => commit({ layout: 'speaker', autoCrop: undefined })}><span className="layout-glyph portrait" /><b>피사체 중심</b></button><button className={edit.layout === 'full' ? 'selected' : ''} onClick={() => commit({ layout: 'full', autoCrop: undefined })}><span className="layout-glyph landscape" /><b>원본 전체</b></button><button type="button" onClick={() => { setRightTab('ai'); setAiMode('screen'); }} className={edit.layout === 'material' ? 'selected' : ''}><span className="layout-glyph landscape" /><b>자료 중심</b><small>자료 분석</small></button><button type="button" onClick={() => { setRightTab('ai'); setAiMode('screen'); }} className={edit.layout === 'split' ? 'selected' : ''}><span className="layout-glyph landscape" /><b>분할 화면</b><small>자료 분석</small></button></div>{([{ label: '가로 위치', key: 'cropX', min: 0, max: 100, step: 1 }, { label: '세로 위치', key: 'cropY', min: 0, max: 100, step: 1 }, { label: '확대', key: 'scale', min: 1, max: 2, step: .05 }] as const).map(control => <div key={control.key}><label className="range-label" htmlFor={control.key}>{control.label}<b>{control.key === 'scale' ? edit[control.key].toFixed(2) + '×' : edit[control.key] + '%'}</b></label><input id={control.key} type="range" min={control.min} max={control.max} step={control.step} disabled={!!edit.autoCrop} value={edit[control.key]} onChange={event => commit({ [control.key]: Number(event.target.value) })} /></div>)}<button className="text-link v3-reset-crop" disabled={!!edit.autoCrop} onClick={() => commit({ cropX: 50, cropY: 50, scale: 1 })}><Undo2 size={13} />구도 초기화</button>{edit.autoCrop && <DisabledReason>자동 구도가 켜져 있어 위치와 확대를 직접 바꿀 수 없습니다. 자동 구도를 끄면 직접 조정할 수 있습니다.</DisabledReason>}<div className="settings-note"><ScanLine size={15} />피사체 탭에서 대상을 선택하고 자동 구도를 켤 수 있어요. 자동 구도를 끄면 기존 수동 위치와 확대를 다시 사용합니다.</div></>}
        {rightTab === 'ai' && <><div className="v3-ai-modes" role="group" aria-label="AI 기능"><button aria-pressed={aiMode === 'context'} onClick={() => setAiMode('context')}>맥락</button><button aria-pressed={aiMode === 'command'} onClick={() => setAiMode('command')}>자연어</button><button aria-pressed={aiMode === 'screen'} onClick={() => setAiMode('screen')}>화면 보존</button></div>{aiMode === 'context' ? <div className="v3-ai-content"><ShieldCheck size={26} /><h3>{edit.contextApplied ? '보정안을 적용했어요' : '앞뒤 맥락을 확인해요'}</h3>
          {sample ? <><p>{selected?.warning?.description ?? '샘플의 원본 근거를 확인하고 구간을 결정해 주세요.'}</p>{selected?.warning && <button className="btn secondary full" onClick={() => setReview(selected)}>보정 전후 비교<ArrowRight size={14} /></button>}</> : <><p>전사와 현재 클립의 앞뒤 발화를 함께 검토합니다.</p><button type="button" className="btn secondary full" disabled={!canAnalyze || !transcriptState.contextReady || transcriptState.analyzing || contextLoading || !!error || !!pinnedContextIssue} onClick={() => void checkContext()}>{contextLoading ? '맥락 검토 중…' : '현재 구간 맥락 확인'}<ShieldCheck size={14} /></button>{!canAnalyze ? <DisabledReason>로그인 후 사용할 수 있습니다.</DisabledReason> : transcriptState.analyzing ? <DisabledReason>전사가 진행 중입니다. 완료 후 사용할 수 있습니다.</DisabledReason> : !transcriptState.contextReady && <span className="v3-tool-footnote">전사 완료 후 사용할 수 있습니다. 원본 근거에서 한국어 전사를 먼저 생성해 주세요.</span>}{error && <p className="field-error">{error}</p>}{pinnedContextIssue && <p className="field-error" role="status">{pinnedContextIssue}</p>}{contextError && <p className="field-error" role="alert">{contextError}</p>}</>}
          <button className="text-link" onClick={() => setLeftTab('source')}>원본 근거 열기<ArrowRight size={13} /></button></div> : aiMode === 'command' ? <div className="v3-ai-content" aria-busy={naturalCommandLoading}><MessageSquare size={26} /><h3>말로 편집하기</h3><p>구간·자막 위치·자막 크기·화면 비율을 한 번에 한 가지씩 요청해 주세요.</p><label className="field-label" htmlFor="natural-command">편집 요청</label><textarea id="natural-command" className="text-input" rows={3} maxLength={500} disabled={naturalCommandLoading} value={naturalCommand} onChange={event => setNaturalCommand(event.target.value)} placeholder="예: 자막을 위로 옮겨줘" aria-describedby="natural-command-status" /><button type="button" className="btn secondary full" disabled={naturalCommandLoading || !naturalCommand.trim()} onClick={() => void applyNaturalCommand()}>{naturalCommandLoading ? '명령 해석 중…' : '명령 해석·적용'}</button><p id="natural-command-status" className="v3-tool-footnote" role="status" aria-live="polite">{naturalCommandMessage}</p></div> : <><InformationPanel clip={clip} state={information} enabled={canAnalyze && !!transcriptState.source} saved={syncStatus !== 'saving' && !storageError} canRender={supportsInformationLayout(renderConfig.config)} onApply={patch => commit({ ...patch, autoCrop: undefined })} onTime={seek} /><FullInformationPanel project={project} source={transcriptState.source} enabled={canAnalyze} ownerId={user?.id} initialTime={clip.edit.start} onPause={() => setPlaying(false)} /></>}</>}
      </div></aside>
      <nav className="reference-editor-tool-rail" aria-label="편집 도구">
        <button type="button" aria-pressed={inspectorExpanded && rightTab === 'ai'} aria-controls="editor-inspector" onClick={event => openInspector('ai', event.currentTarget)}><ShieldCheck size={21} /><span>AI 검토</span></button>
        <button type="button" aria-pressed={inspectorExpanded && rightTab === 'subtitles'} aria-controls="editor-inspector" onClick={event => openInspector('subtitles', event.currentTarget)}><Subtitles size={21} /><span>자막</span></button>
        <button type="button" aria-pressed={inspectorExpanded && rightTab === 'crop'} aria-controls="editor-inspector" onClick={event => openInspector('crop', event.currentTarget)}><SlidersHorizontal size={21} /><span>구도</span></button>
        <button type="button" aria-pressed={trackingDialog?.projectId === project.id && trackingDialog.open} onClick={openTracking}><Crosshair size={21} /><span>피사체</span></button>
      </nav>
    </div>
    {trackingDialog?.projectId === project.id && <EditorTrackingDialog open={trackingDialog.open} onClose={() => setTrackingDialog(current => current ? { ...current, open: false } : null)} returnFocusRef={trackingTrigger}><TrackingPanel key={project.id} presentation="dialog" project={project} clip={clip} enabled={canAnalyze} ownerId={user?.id} videoUrl={videos[project.id]} onSourceReady={sourceReady} onTrackingChange={automaticCrop.refresh} onSelectionChange={information.reload} /></EditorTrackingDialog>}
    {contextReview?.key === contextKey && contextReview.identity === transcriptState.identity && <Modal title="맥락 확인 결과" onClose={() => setContextReview(null)}>
      <span className="modal-kicker">현재 클립 · {contextReview.result.status === 'expand' ? '구간 보정 제안' : contextReview.result.status === 'keep' ? '현재 구간 유지' : '직접 확인 필요'}</span>
      <div className="context-evidence"><Info size={17} /><div><b>검토 근거</b><p>{contextReview.result.reason}</p></div></div>
      <div className="comparison-grid"><div><span>현재 구간</span><b>{formatTime(edit.start)} — {formatTime(edit.end)}</b><small>{(edit.end - edit.start).toLocaleString('ko-KR', { maximumFractionDigits: 1 })}초</small><p>{contextReview.items.filter(item => item.end > edit.start && item.start < edit.end).map(item => item.text).join(' ').slice(0, 1000)}</p><button className="text-link" onClick={() => { seek(edit.start); transcriptState.selectTime(edit.start); setLeftTab('source'); setContextReview(null); }}>원본에서 확인</button></div>{contextReview.result.suggestion && <div><span>제안 구간</span><b>{formatTime(contextReview.result.suggestion.startSeconds)} — {formatTime(contextReview.result.suggestion.endSeconds)}</b><small>{contextReview.result.suggestion.durationSeconds.toLocaleString('ko-KR', { maximumFractionDigits: 1 })}초</small><p>{contextReview.items.filter(item => item.end > contextReview.result.suggestion!.startSeconds && item.start < contextReview.result.suggestion!.endSeconds).map(item => item.text).join(' ').slice(0, 1000)}</p></div>}</div>
      <p className="muted">원본 발화를 확인한 뒤 보정안을 적용해 주세요.</p><div className="modal-actions"><button className="btn secondary" onClick={() => setContextReview(null)}>닫기</button>{contextReview.result.status === 'expand' && contextReview.result.suggestion && <button className="btn primary" onClick={applyContext}>확인하고 적용<Check size={15} /></button>}</div>
    </Modal>}
    {shortcuts && <Modal title="편집 단축키" onClose={() => setShortcuts(false)}><table className="v3-shortcut-table"><tbody><tr><th scope="row">되돌리기</th><td><kbd>Ctrl / ⌘ Z</kbd></td></tr><tr><th scope="row">다시 실행</th><td><kbd>Ctrl / ⌘ Shift Z</kbd><br /><kbd>Ctrl Y</kbd></td></tr><tr><th scope="row">대화상자 닫기</th><td><kbd>Esc</kbd></td></tr></tbody></table><p className="v3-shortcut-note">현재 클립의 최근 20개 편집을 이 화면에서 되돌리거나 다시 실행합니다. 새로고침하면 이력은 초기화됩니다. 입력 중에는 브라우저의 글자 되돌리기를 사용합니다.</p><div className="modal-actions"><button className="btn primary" onClick={() => setShortcuts(false)}>확인</button></div></Modal>}
    {review?.warning && <Modal title="맥락 보정 전후 비교" onClose={() => setReview(null)}><span className="modal-kicker">샘플 맥락 검토 · 현재 클립에 적용</span><h3>{review.title}</h3><div className="context-evidence"><Info size={17} /><div><b>{review.warning.title}</b><p>{review.warning.evidence}</p></div></div><div className="comparison-grid"><div><span>보정 전</span><b>{formatTime(edit.start)} — {formatTime(edit.end)}</b><small>{(edit.end - edit.start).toLocaleString("ko-KR", { maximumFractionDigits: 1 })}초</small></div><div><span>제안 구간</span><b>{formatTime(review.warning.correctedStart)} — {formatTime(review.warning.correctedEnd)}</b><small>{(review.warning.correctedEnd - review.warning.correctedStart).toLocaleString("ko-KR", { maximumFractionDigits: 1 })}초</small></div></div><p className="muted">누락된 앞뒤 근거를 포함합니다. 다른 클립은 변경되지 않습니다.</p><div className="modal-actions"><button className="btn secondary" onClick={() => setReview(null)}>취소</button><button className="btn primary" onClick={() => { const warning = review.warning!; const invalid = rangeError(warning.correctedStart, warning.correctedEnd, project.duration); if (invalid) { notify('보정안을 적용할 수 없어요', invalid, 'error'); return; } commit({ start: warning.correctedStart, end: warning.correctedEnd, contextApplied: true, contextCorrection: { source: 'sample', reason: warning.description, beforeStart: edit.start, beforeEnd: edit.end, afterStart: warning.correctedStart, afterEnd: warning.correctedEnd, appliedAt: new Date().toISOString() } }); seek(warning.correctedStart); setReview(null); notify('이 클립에 맥락 보정안을 적용했어요'); }}>확인하고 적용<Check size={15} /></button></div></Modal>}

  </div>;
}
