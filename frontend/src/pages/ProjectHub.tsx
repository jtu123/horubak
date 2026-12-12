import { RenderJobList } from '../components/RenderJobList';
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { Link, useNavigate, useParams, useSearchParams } from 'react-router-dom';
import { ArrowDown, ArrowUp, ArrowLeft, ArrowRight, ArrowUpRight, Check, CheckSquare, Clapperboard, Download, FileText, Film, Grid2X2, Info, Layers3, List, ListFilter, MoreHorizontal, Play, Plus, RotateCcw, ScanLine, Search, X } from 'lucide-react';
import { getProjectCandidates, getProjectEvidence, getProjectLabel, initialEdit } from '../data';
import { downloadText, formatTime } from '../lib';
import { useWorkspace } from '../store';
import { getSportsSample, SPORTS_SAMPLE_CREDITS } from '../sports-samples';
import { getActiveClip, getProjectClips } from '../workspace-model';
import { searchClips } from '../clip-search';
import { searchText } from '../project-search';
import { DEFAULT_CANDIDATE_FILTERS, exploreCandidates, planCandidateAdoption } from '../candidate-explorer';
import type { CandidateFilters, CandidateKind, CandidateLength, CandidateSort } from '../candidate-explorer';
import type { Candidate, Clip, EditState } from '../types';
import { Modal } from '../components/Modal';
import { PillTabs } from '../components/lucian/PillTabs';
import { SourcePoster } from '../components/SourcePoster';
import { ClipActionsMenu } from '../components/ClipActionsMenu';
import { SourceReconnect, VideoPreview } from '../components/VideoPreview';
import { useProjectTranscript } from '../services/useProjectTranscript';
import { TranscriptAnalysis } from '../components/TranscriptAnalysis';
import { RecommendationPanel } from '../components/RecommendationPanel';
import { SourceEventSearch } from '../components/SourceEventSearch';
import { SceneSelectionPanel } from '../components/SceneSelectionPanel';
import { CandidateEvidence } from '../components/CandidateEvidence';
import { useRecommendations } from '../services/useRecommendations';
import { useRecommendationComparison } from '../services/useRecommendationComparison';
import { RecommendationComparison } from '../components/RecommendationComparison';
import { recommendationSourceIssue, validRecommendationRef } from '../recommendation-model';
import { useMediaConfig } from '../services/useMediaConfig';
import { MP4_RENDER_ENABLED } from '../services/api';
import { outputAvailability } from '../output-availability';
import { useAssemblyRender } from '../services/useAssemblyRender';
import { ProjectProgress } from '../components/ProjectProgress';
import { DisabledReason } from '../components/DisabledReason';
import { sceneSelectionIssue } from '../scene-selection';
import '../styles/editor-v3.css';
import '../styles/candidate-explorer.css';
import '../styles/opus-hub-priority.css';
import '../styles/clip-workspace-redesign.css';

type HubTab = 'candidates' | 'clips' | 'source' | 'jobs';
const HUB_TABS: Array<{ value: HubTab; label: string }> = [
  { value: 'clips', label: '내 클립' }, { value: 'candidates', label: '추천 후보' },
  { value: 'source', label: '원본 탐색' }, { value: 'jobs', label: '작업·출력' },
];
const RECOMMENDATION_STATES = { queued: '추천 대기', running: '추천 분석 중', cancelling: '추천 중단 중', cancelled: '추천 중단됨',
  interrupted: '추천 실행 중단', failed: '최근 추천 실패', completed: '추천 완료', partial: '일부 구간 분석됨', paused: '추천 일시중지' };
const RECOMMENDATION_OPERATIONS = { preparing: '원본 확인 중…', upload: '원본 업로드 중…', start: '추천 시작 중…',
  cancel: '추천 중단 요청 중…', resume: '추천 재개 중…' };

function matchesCandidate(clip: Clip, candidate: Candidate) {
  if (clip.edit.candidateId !== candidate.id) return false;
  const saved = clip.recommendationRef, current = candidate.recommendationRef;
  if (saved === undefined || current === undefined) return saved === current;
  if (!validRecommendationRef(saved) || !validRecommendationRef(current)) return false;
  return saved.jobId === current.jobId && saved.resultVersion === current.resultVersion
    && saved.candidateId === current.candidateId && saved.inputHash === current.inputHash
    && saved.sourceUploadId === current.sourceUploadId && saved.sourceSha256 === current.sourceSha256
    && saved.transcript?.jobId === current.transcript?.jobId && saved.transcript?.sourceSha256 === current.transcript?.sourceSha256;
}

/** 카드에 보일 후보별 근거: 목적 평가 이유가 있으면 그것을, 없으면 추천 요약을 쓴다. */
const candidateReason = (candidate: Candidate) => (candidate.assessment?.status === 'evaluated' && candidate.assessment.reason.trim()) || candidate.summary;

export function ProjectHub() {
  const { id } = useParams();
  const [params, setParams] = useSearchParams();
  const navigate = useNavigate();
  const { projects, createClip, createClips, selectClip, duplicateClip, renameClip, moveClip, deleteClip, updateProject, notify, storageError: localStorageError, user, serverAuth, syncStatus, syncError, hasUnsavedChanges,
    prepareSceneSelection, setSceneSelection, clearSceneSelection, exportScenePlan, videos, getRenderSnapshot } = useWorkspace();
  const storageError = localStorageError || ['error', 'conflict'].includes(syncStatus);
  const saveLabel = storageError ? '저장 실패' : serverAuth && !user?.guest ? syncStatus === 'saving' ? '서버 저장 중…' : '서버에 저장됨' : '브라우저에 저장됨';
  const project = projects.find(p => p.id === id);
  const canAnalyze = serverAuth && !!user && !user.guest;
  const requested = params.get('tab');
  const tab: HubTab = HUB_TABS.some(t => t.value === requested) ? requested as HubTab : project && getProjectClips(project).length ? 'clips' : project?.source === 'sample' ? 'candidates' : 'source';
  const [preview, setPreview] = useState<Candidate | null>(null);
  const [previewSource, setPreviewSource] = useState(false);
  const [time, setTime] = useState(0);
  const transcriptState = useProjectTranscript(project, canAnalyze, user?.id, time);
  const recommendations = useRecommendations(project, canAnalyze, user?.id);
  const comparison = useRecommendationComparison(project, canAnalyze, user?.id, recommendations.source, recommendations.job, recommendations.result);
  const renderConfig = useMediaConfig(canAnalyze, user?.id);
  const sceneSource = recommendations.source ?? transcriptState.source;
  const assembly = useAssemblyRender({ project, source: sceneSource, config: renderConfig.config, configError: renderConfig.error,
    enabled: canAnalyze, ownerId: user?.id, pendingSave: syncStatus === 'saving' || hasUnsavedChanges,
    saveError: storageError ? syncError || '저장 상태를 확인해 주세요.' : '', job: transcriptState.job,
    transcriptLoading: transcriptState.loading || transcriptState.analyzing, transcriptError: transcriptState.error, getRenderSnapshot, notify });
  const [readySource, setReadySource] = useState<{ key: string; uploadId: string } | null>(null);
  const sourceKey = project ? JSON.stringify([user?.id, project.id, project.sourceName, project.duration, project.fileSize]) : '';
  const sourceReady = (uploadId: string) => {
    setReadySource(current => current?.key === sourceKey && current.uploadId === uploadId ? current : { key: sourceKey, uploadId });
    if (project && !project.sourceUploaded) updateProject(project.id, { sourceUploaded: true });
  };
  const [playing, setPlaying] = useState(false);
  const [rename, setRename] = useState<Clip | null>(null);
  const [name, setName] = useState('');
  const [clipQuery, setClipQuery] = useState('');
  const clipSearchInput = useRef<HTMLInputElement>(null);
  const pendingMoveFocus = useRef<HTMLButtonElement | null>(null);
  const [remove, setRemove] = useState<Clip | null>(null);
  const [filters, setFilters] = useState<CandidateFilters>(DEFAULT_CANDIDATE_FILTERS);
  const [selectedIds, setSelectedIds] = useState<string[]>([]);
  const [selectionNotice, setSelectionNotice] = useState('');
  const [clipSort, setClipSort] = useState('saved');
  const [clipLayout, setClipLayout] = useState<'grid' | 'list'>('grid');
  const [candidateLayout, setCandidateLayout] = useState<'grid' | 'list'>('grid');
  const [selectingClips, setSelectingClips] = useState(false);
  const [selectedClipIds, setSelectedClipIds] = useState<string[]>([]);
  const [settingsExpanded, setSettingsExpanded] = useState(false);
  const [comparisonExpanded, setComparisonExpanded] = useState(false);
  const [sceneExpanded, setSceneExpanded] = useState(false);
  const settingsPanel = useRef<HTMLDivElement>(null);
  const comparisonPanel = useRef<HTMLDivElement>(null);
  const scenePanelContainer = useRef<HTMLDivElement>(null);
  const settingsTrigger = useRef<HTMLButtonElement>(null);
  const comparisonTrigger = useRef<HTMLButtonElement>(null);
  const sceneTrigger = useRef<HTMLButtonElement>(null);
  const clipSelectionTrigger = useRef<HTMLButtonElement>(null);
  const pendingPanelFocus = useRef<'settings' | 'comparison' | 'scene' | 'clips' | null>(null);
  const onTime = useCallback((value: number) => setTime(value), []);
  const onPlaying = useCallback((value: boolean) => setPlaying(value), []);
  useLayoutEffect(() => {
    const button = pendingMoveFocus.current;
    pendingMoveFocus.current = null;
    if (!button?.isConnected) return;
    const actions = button.parentElement;
    const next = button.disabled ? actions?.querySelector<HTMLButtonElement>('button[data-clip-move]:not(:disabled)') : button;
    (next ?? actions?.querySelector<HTMLButtonElement>('button[data-clip-edit]'))?.focus();
  }, [project?.clips]);
  useEffect(() => { setPreview(null); setPreviewSource(false); setPlaying(false); setTime(0); setRename(null); setRemove(null); }, [id, tab]);
  useEffect(() => { setFilters(DEFAULT_CANDIDATE_FILTERS); setSelectedIds([]); setSelectionNotice(''); setClipQuery(''); }, [id]);
  useEffect(() => { setSelectedIds([]); setSelectionNotice(''); }, [tab]);
  // 새 프로젝트 화면에서 "업로드 후 전사 자동 시작"을 고르면 ?start=transcript로 들어온다. 한 번만 시도한다.
  const autoTranscript = useRef<string | null>(null);
  useEffect(() => {
    if (params.get('start') !== 'transcript' || !project || autoTranscript.current === project.id) return;
    if (transcriptState.loading || transcriptState.configured === null) return;
    autoTranscript.current = project.id;
    const next = new URLSearchParams(params); next.delete('start'); setParams(next, { replace: true });
    if (transcriptState.configured && transcriptState.source && !transcriptState.job && !transcriptState.analyzing) void transcriptState.analyze();
  }, [params, project?.id, transcriptState.loading, transcriptState.configured, transcriptState.source, transcriptState.job, transcriptState.analyzing]);
  useEffect(() => { setSelectedIds([]); setSelectionNotice(''); }, [recommendations.result?.jobId, recommendations.result?.resultVersion]);
  useEffect(() => { setSelectedClipIds([]); setSelectingClips(false); setClipQuery(''); setClipSort('saved'); }, [id, tab]);
  useEffect(() => { setSettingsExpanded(false); setComparisonExpanded(false); setSceneExpanded(false); pendingPanelFocus.current = null; }, [id]);
  useEffect(() => { if (assembly.rendering) setSceneExpanded(true); }, [assembly.rendering]);
  useLayoutEffect(() => {
    const pending = pendingPanelFocus.current;
    if (!pending) return;
    if (pending === 'clips') { pendingPanelFocus.current = null; clipSelectionTrigger.current?.focus(); return; }
    const panel = pending === 'settings' ? settingsPanel.current : pending === 'comparison' ? comparisonPanel.current : scenePanelContainer.current;
    if (!panel || panel.hidden) return;
    pendingPanelFocus.current = null;
    panel.focus();
  }, [settingsExpanded, comparisonExpanded, sceneExpanded, project?.sceneSelection, tab]);
  useLayoutEffect(() => {
    if (!project?.sceneSelection && !assembly.rendering && scenePanelContainer.current?.contains(document.activeElement)) {
      clipSelectionTrigger.current?.focus();
    }
  }, [project?.sceneSelection, assembly.rendering]);
  if (!project) return <div className="empty-state"><h1>프로젝트를 찾을 수 없어요</h1><Link className="btn primary" to="/projects">프로젝트 목록</Link></div>;
  const clips = getProjectClips(project);
  const searchingClips = !!searchText(clipQuery);
  const orderLocked = searchingClips || clipSort !== 'saved';
  const visibleClips = searchClips(clips, clipQuery).sort((a, b) => clipSort === 'start' ? a.edit.start - b.edit.start : clipSort === 'name' ? a.title.localeCompare(b.title, 'ko') : clipSort === 'recent' ? b.updatedAt.localeCompare(a.updatedAt) : 0);
  const selectedClips = clips.filter(clip => selectedClipIds.includes(clip.id));
  const clearClipSearch = () => { setClipQuery(''); setSelectedClipIds([]); clipSearchInput.current?.focus(); };
  const moveSavedClip = (clipId: string, direction: -1 | 1, button: HTMLButtonElement) => {
    if (!orderLocked && moveClip(project.id, clipId, direction)) pendingMoveFocus.current = button;
  };
  const active = getActiveClip(project);
  const candidates = project.source === 'sample' ? getProjectCandidates(project) : recommendations.candidates;
  const selectedCandidates = selectedIds.map(id => candidates.find(candidate => candidate.id === id)).filter((candidate): candidate is Candidate => !!candidate);
  const transcript = transcriptState.items;
  const evidence = getProjectEvidence(project);
  const hidden = project.dismissedCandidateIds ?? [];
  const available = candidates.filter(c => !hidden.includes(c.id));
  const visible = exploreCandidates(available, filters);
  const batch = planCandidateAdoption(visible, selectedIds, candidates.filter(candidate => clips.some(clip => matchesCandidate(clip, candidate))).map(candidate => candidate.id));
  const selectionSourceIssue = selectedCandidates.map(candidate => recommendationSourceIssue(candidate, sceneSource)).find(Boolean);
  const allVisibleSelected = visible.length > 0 && visible.every(candidate => selectedIds.includes(candidate.id));
  const filtered = !!filters.query.trim() || filters.kind !== 'all' || filters.length !== 'all';
  const sample = project.source === 'sample';
  const hasCandidates = candidates.length > 0;
  const displayedInput = recommendations.result && recommendations.job?.id === recommendations.result.jobId
    && recommendations.job.resultVersion === recommendations.result.resultVersion ? recommendations.job.input : undefined;
  const displayedRequest = sample ? project.contentProfile?.focus || project.contentProfile?.purpose : displayedInput?.purpose;
  const hasSceneSelection = !!project.sceneSelection;
  const sceneCount = Array.isArray(project.sceneSelection?.clipIds) ? project.sceneSelection.clipIds.length : 0;
  const sceneVisible = hasSceneSelection || assembly.rendering;
  const sceneOpen = sceneExpanded || assembly.rendering;
  const sceneIssue = hasSceneSelection ? (storageError ? syncError || '저장 상태를 확인해 주세요.' : sceneSelectionIssue(project, sceneSource) || assembly.issue) : null;
  const comparisonIssue = comparison.error || comparison.groups.find(group => group.error)?.error
    || (comparison.sourceChanged ? '비교 결과의 원본이 바뀌었어요.' : '');
  const recommendationStatus = recommendations.operation ? RECOMMENDATION_OPERATIONS[recommendations.operation]
    : recommendations.loading || recommendations.resultLoading ? '추천 결과 확인 중…'
      : recommendations.job ? RECOMMENDATION_STATES[recommendations.job.state] : null;
  const match = getSportsSample(project);
  const editable = ['ready', 'completed'].includes(project.status) && project.duration >= 30;
  // 비활성 버튼 옆에 보여 줄 이유. 빈 문자열이면 사용할 수 있다.
  const editReason = editable ? '' : project.duration < 30 ? '30초 이상의 원본에서 클립을 만들 수 있습니다.' : '프로젝트 준비가 끝난 뒤 사용할 수 있습니다.';
  const sceneReason = (count: number) => editReason || (!canAnalyze ? '로그인 후 사용할 수 있습니다.'
    : !sceneSource ? '원본 영상이 서버에 저장되지 않았습니다. 원본 탐색에서 원본을 연결해 주세요.'
      : count > 20 ? '한 번에 20개 장면까지 담을 수 있습니다.' : '');
  const outputStatus = outputAvailability({ enabled: MP4_RENDER_ENABLED, authenticated: canAnalyze, config: renderConfig.config, error: renderConfig.error });
  const sourceEdit: EditState = { ...initialEdit(project.genre), start: 0, end: project.duration, subtitleVisible: false, layout: 'full', cropX: 50, cropY: 50, scale: 1, aspectRatio: match ? '16:9' : undefined };
  const posterSourceVersion = readySource?.key === sourceKey ? readySource.uploadId : undefined;
  const previewIssue = preview ? recommendationSourceIssue(preview, recommendations.source ?? transcriptState.source) : null;
  const openPreview = (candidate: Candidate) => { setPreview(candidate); setPreviewSource(false); setTime(candidate.start); setPlaying(false); };
  const openClip = (clip: Clip) => { selectClip(project.id, clip.id); navigate('/projects/' + project.id + '/editor?clip=' + encodeURIComponent(clip.id)); };
  const adopt = (candidate?: Candidate) => {
    const issue = candidate && recommendationSourceIssue(candidate, sceneSource);
    if (issue) { notify('원본 확인이 필요해요', issue, 'error'); return; }
    const existing = candidate && clips.find(clip => matchesCandidate(clip, candidate));
    if (existing) { openClip(existing); return; }
    const clipId = createClip(project.id, candidate);
    if (!clipId) return;
    navigate('/projects/' + project.id + '/editor?clip=' + encodeURIComponent(clipId));
  };
  const changeFilters = (patch: Partial<CandidateFilters>) => {
    if ('query' in patch || 'kind' in patch || 'length' in patch) {
      setSelectionNotice(selectedIds.length ? '검색·필터가 바뀌어 선택을 해제했어요.' : '');
      setSelectedIds([]);
    }
    setFilters(current => ({ ...current, ...patch }));
  };
  const toggleCandidate = (candidateId: string) => { setSelectionNotice(''); setSelectedIds(current => current.includes(candidateId) ? current.filter(value => value !== candidateId) : [...current, candidateId]); };
  const hideCandidate = (candidateId: string) => {
    setSelectedIds(current => current.filter(value => value !== candidateId));
    if (selectedIds.includes(candidateId)) setSelectionNotice('숨긴 후보의 선택을 해제했어요.');
    updateProject(project.id, { dismissedCandidateIds: [...hidden, candidateId] });
  };
  const adoptSelected = () => {
    if (!editable || !batch.selected || selectionSourceIssue) return;
    if (!createClips(project.id, batch.newCandidates)) return;
    setSelectedIds([]);
    notify('선택한 후보를 보관했어요', `새 클립 ${batch.newCandidates.length}개 · 이미 보관된 클립 ${batch.existing}개`);
    setParams({ tab: 'clips' });
  };
  const prepareSelectedScenes = () => {
    if (!editable || !canAnalyze || !sceneSource || !selectedCandidates.length || selectedCandidates.length > 20) return;
    if (!prepareSceneSelection(project.id, selectedCandidates, sceneSource)) return;
    setSelectedIds([]); setParams({ tab: 'clips' }); setSceneExpanded(true); pendingPanelFocus.current = 'scene';
    notify('합본 준비 목록을 바꿨어요', '저장이 끝나면 순서를 확인하고 계획을 받을 수 있어요.');
  };
  const prepareSavedScenes = () => {
    if (!editable || !canAnalyze || !sceneSource || !selectedClipIds.length || selectedClipIds.length > 20) return;
    if (!setSceneSelection(project.id, selectedClipIds, sceneSource)) return;
    setSelectedClipIds([]); setSelectingClips(false); setSceneExpanded(true); pendingPanelFocus.current = 'scene';
    notify('합본 준비 목록을 바꿨어요', '선택한 순서대로 장면을 담았어요.');
  };
  const scenePanel = <SceneSelectionPanel project={project} source={sceneSource} assembly={assembly} pendingSave={syncStatus === 'saving' || hasUnsavedChanges}
    saveError={storageError ? syncError || '저장 상태를 확인한 뒤 합본 계획을 받아 주세요.' : ''}
    onChange={ids => !!sceneSource && setSceneSelection(project.id, ids, sceneSource)} onClear={() => {
      const cleared = clearSceneSelection(project.id); if (cleared) pendingPanelFocus.current = 'clips'; return cleared;
    }} onEdit={openClip}
    onExport={() => {
      if (!sceneSource) return;
      const plan = exportScenePlan(project.id, sceneSource);
      if (!plan) return;
      downloadText('horubak-scene-plan.json', JSON.stringify(plan, null, 2), 'application/json;charset=utf-8');
      notify('합본 계획을 받았어요', 'JSON 파일이며 완성된 MP4 영상은 포함하지 않습니다.');
    }} />;
  const candidateSearch = <label className="candidate-explorer-search"><Search size={15} /><span className="sr-only">후보 검색</span><input aria-label="후보 검색" placeholder="후보 검색" value={filters.query} onChange={event => changeFilters({ query: event.target.value })} />{filters.query && <button className="icon-button" aria-label="후보 검색 지우기" onClick={() => changeFilters({ query: '' })}><X size={13} /></button>}</label>;
  return <div className="v3-project-hub priority-project-hub collection-project-hub">
    <div className="v3-hub-heading">
      <button className="opus-hub-source-mini" aria-label="원본 탐색 열기" onClick={() => setParams({ tab: 'source' })}><SourcePoster project={project} sourceVersion={posterSourceVersion} /></button>
      <div className="hub-source-heading">
        <Link to="/projects" className="back-link"><ArrowLeft size={15} />프로젝트</Link>
        <div className="hub-source-title">
        <div className="v3-eyebrow">{getProjectLabel(project)}<span>·</span>{formatTime(project.duration)}<span>·</span>{sample ? '샘플' : '원본'}</div>
        <h1 title={project.title}>{project.title}</h1>
        <p>{match ? match.matchInfo + ' · 무음 현장 영상' : project.sourceName}</p>
        {match && <div className="v3-match-links">
          <a className="text-link" href={match.highlightsUrl} target="_blank" rel="noreferrer">공식 하이라이트<ArrowUpRight size={14} /></a>
          <a className="text-link" href={SPORTS_SAMPLE_CREDITS} target="_blank" rel="noreferrer">영상·썸네일 출처<ArrowUpRight size={14} /></a>
        </div>}
        </div>
      </div>
      {tab === 'candidates' && hasCandidates && candidateSearch}
      <div className="v3-hub-heading-actions"><span className={'v3-save-status' + (storageError ? ' is-error' : '')}>{saveLabel}</span><button className="btn primary" disabled={!editable} onClick={() => adopt()} title={editReason || undefined} aria-describedby={editReason ? 'hub-edit-reason' : undefined}><Plus size={16} />직접 클립 만들기</button>{editReason && <DisabledReason id="hub-edit-reason">{editReason}</DisabledReason>}</div>
    </div>
    {sample && <p className="hub-sample-note"><Info size={13} aria-hidden="true" />{match ? '실제 경기 영상 · 미리 정한 후보 구간' : '후보·근거는 제작 흐름을 위한 샘플입니다.'}</p>}
    {!sample && <ProjectProgress signedIn={canAnalyze}
      sourceStored={transcriptState.configured === true ? !!(transcriptState.source || recommendations.source) : !!project.sourceUploaded}
      transcript={transcriptState} recommendation={{ state: recommendations.job?.state ?? null, configured: recommendations.configured, reason: recommendations.reason }}
      candidateCount={candidates.length} clipCount={clips.length} editable={editable}
      output={{ ready: outputStatus.state === 'ready', label: outputStatus.label, href: active ? '/projects/' + project.id + '/results?clip=' + encodeURIComponent(active.id) : null }}
      onGo={value => { const next = new URLSearchParams(params); next.set('tab', value); setParams(next); }}
      onStartTranscript={() => void transcriptState.analyze()} />}
    <PillTabs label="프로젝트 탐색" value={tab} options={HUB_TABS} onChange={value => { const next = new URLSearchParams(params); next.set('tab', value); setParams(next); }} panelId="project-hub-panel" />
    <div id="project-hub-panel" role="tabpanel" className="v3-hub-panel">
      {tab === 'candidates' && <>
        <div className="hub-result-toolbar"><div className="priority-candidate-toolbar"><h2>추천 후보 <span>{visible.length}개</span></h2><div className="priority-candidate-tools">{!sample && <>
          {hasCandidates && <button ref={settingsTrigger} type="button" className="btn secondary" aria-expanded={settingsExpanded} aria-controls="recommendation-settings-panel" onClick={() => {
            setSettingsExpanded(value => !value); if (!settingsExpanded) pendingPanelFocus.current = 'settings';
          }}>추천 설정</button>}
          <button ref={comparisonTrigger} type="button" className="btn secondary" aria-expanded={comparisonExpanded} aria-controls="recommendation-comparison-panel" onClick={() => {
            setComparisonExpanded(value => !value); if (!comparisonExpanded) pendingPanelFocus.current = 'comparison';
          }}>목적별 비교</button>
        </>}{hasCandidates && <div className="view-toggle" role="group" aria-label="후보 보기 방식"><button type="button" aria-label="후보 카드 보기" aria-pressed={candidateLayout === 'grid'} onClick={() => setCandidateLayout('grid')}><Grid2X2 size={16} /></button><button type="button" aria-label="후보 상세 목록 보기" aria-pressed={candidateLayout === 'list'} onClick={() => setCandidateLayout('list')}><List size={17} /></button></div>}</div></div>
        {candidates.length > 0 && <section className="candidate-explorer" aria-label="후보 찾기"><div className="candidate-explorer-fields">
          <details className="hub-filter-menu"><summary><ListFilter size={15} />필터</summary><div><select aria-label="후보 근거 유형" value={filters.kind} onChange={event => changeFilters({ kind: event.target.value as CandidateKind })}><option value="all">모든 근거</option><option value="speech">발화</option><option value="scene">장면</option><option value="sound">소리</option></select>
          <select aria-label="후보 길이" value={filters.length} onChange={event => changeFilters({ length: event.target.value as CandidateLength })}><option value="all">모든 길이</option><option value="short">45초 이하</option><option value="long">45초 초과</option></select></div></details>
          <select aria-label="후보 정렬" value={filters.sort} onChange={event => changeFilters({ sort: event.target.value as CandidateSort })}><option value="original">기본 순서</option><option value="start">원본 시간순</option><option value="duration">길이 짧은순</option></select>
        </div><div className="candidate-explorer-summary"><button className="text-link" disabled={!visible.length} onClick={() => { setSelectionNotice(''); setSelectedIds(allVisibleSelected ? [] : visible.map(candidate => candidate.id)); }}>{allVisibleSelected ? '선택 해제' : '보이는 후보 모두 선택'}</button>{filtered && <button className="text-link" onClick={() => changeFilters(DEFAULT_CANDIDATE_FILTERS)}>검색·필터 초기화</button>}</div>{selectionNotice && <p className="candidate-selection-notice" role="status">{selectionNotice}</p>}</section>}
        </div>
        {hasCandidates && displayedRequest && <p className="hub-result-request">{displayedRequest}<span>({available.length})</span></p>}
        {!sample && hasCandidates && !settingsExpanded && <div className="priority-recommendation-status" aria-label="추천 진행과 표시 결과">
          {recommendationStatus && (recommendations.operation || recommendations.loading || recommendations.resultLoading || recommendations.job?.state !== 'completed') && <span role="status">{recommendationStatus}</span>}
          {recommendations.showingPrevious && <span>이전 결과 v{recommendations.result?.resultVersion} 표시</span>}
          {recommendations.job?.error && <p className="field-error" role="alert">{recommendations.job.error.message}</p>}
          {recommendations.error && <p className="field-error" role="alert">{recommendations.error}</p>}
          {recommendations.notice && <p role="status">{recommendations.notice}</p>}
          {recommendations.configured === false && <p>{recommendations.reason ?? '추천 분석 서버의 연결을 준비하고 있어요.'}</p>}
          {recommendations.operation === 'upload' && <button type="button" className="text-link" onClick={recommendations.stopUpload}>원본 전송 중단</button>}
          {recommendations.job && ['queued', 'running', 'cancelling'].includes(recommendations.job.state) && <button type="button" className="text-link" disabled={recommendations.operation !== null || recommendations.job.state === 'cancelling'} onClick={() => void recommendations.cancel()}>추천 중단</button>}
        </div>}
        {!sample && !comparisonExpanded && comparisonIssue && <p className="priority-comparison-alert field-error" role="alert">{comparisonIssue}<button type="button" className="text-link" onClick={() => { setComparisonExpanded(true); pendingPanelFocus.current = 'comparison'; }}>비교 확인</button></p>}
        {!sample && <>
          <div ref={settingsPanel} id="recommendation-settings-panel" className="priority-disclosure-panel" tabIndex={-1} hidden={hasCandidates && !settingsExpanded}>
            {hasCandidates && <div className="priority-disclosure-heading"><h2>추천 설정</h2><button type="button" className="text-link" onClick={() => { setSettingsExpanded(false); settingsTrigger.current?.focus(); }}>설정 닫기<X size={14} /></button></div>}
            <RecommendationPanel project={project} enabled={canAnalyze} state={recommendations} onSourceReady={sourceReady} onInput={input => updateProject(project.id, { contentProfile: { purpose: input.purpose, focus: input.focus, signals: input.signals } })} />
          </div>
          <div ref={comparisonPanel} id="recommendation-comparison-panel" className="priority-disclosure-panel" tabIndex={-1} hidden={!comparisonExpanded}>
            <div className="priority-disclosure-heading"><h2>목적별 비교</h2><button type="button" className="text-link" onClick={() => { setComparisonExpanded(false); comparisonTrigger.current?.focus(); }}>비교 닫기<X size={14} /></button></div>
            <RecommendationComparison state={comparison} currentJob={recommendations.job} disabled={!editable} onPreview={openPreview} onAdopt={adopt} />
            {!comparison.history.length && !comparison.draft.length && !comparison.error && !comparison.loading && <p className="muted">목적별로 추천받은 결과를 저장해 비교할 수 있어요.</p>}
          </div>
        </>}
        {batch.selected > 0 && <div className="candidate-selection-bar" aria-label="선택한 후보 작업"><span><b>{batch.selected}개 선택</b><small>새 클립 {batch.newCandidates.length}개 · 이미 보관 {batch.existing}개</small></span><button className="text-link" onClick={() => { setSelectedIds([]); setSelectionNotice('선택을 해제했어요.'); }}>선택 해제</button><button className="btn primary" disabled={!editable || !!selectionSourceIssue} onClick={adoptSelected}>선택한 후보 보관<ArrowRight size={14} /></button><button type="button" className="btn secondary" disabled={!editable || !canAnalyze || !sceneSource || !!selectionSourceIssue || selectedCandidates.length > 20}
          title={sceneReason(selectedCandidates.length) || undefined} onClick={prepareSelectedScenes}>선택 장면으로 설정<Layers3 size={14} /></button>{sceneReason(selectedCandidates.length) && <DisabledReason>{sceneReason(selectedCandidates.length)}</DisabledReason>}</div>}
        {batch.selected > 0 && selectionSourceIssue && <p className="field-error" role="alert">{selectionSourceIssue}</p>}
        {hasCandidates && (visible.length ? <div className={'v3-candidate-grid hub-candidate-collection' + (candidateLayout === 'list' ? ' is-list' : '')}>{visible.map(candidate => {
          const saved = clips.some(clip => matchesCandidate(clip, candidate));
          const sourceIssue = recommendationSourceIssue(candidate, sceneSource);
          return <article key={candidate.id} className={'v3-hub-candidate' + (selectedIds.includes(candidate.id) ? ' is-selected' : '')}>
            <button className="v3-candidate-cover" aria-label={candidate.title + ' 원본 미리보기'} onClick={() => openPreview(candidate)}><SourcePoster project={project} candidateId={candidate.id} start={candidate.start} sourceVersion={candidate.recommendationRef?.sourceUploadId ?? posterSourceVersion} blockedReason={sourceIssue ?? undefined} /><span className="v3-cover-play"><Play size={25} fill="currentColor" /></span><span className="v3-cover-duration">{formatTime(candidate.end - candidate.start)}</span>{saved && <span className="v3-cover-index">편집됨</span>}</button>
            <div className="v3-hub-candidate-body"><label className="candidate-card-selection"><input type="checkbox" aria-label={candidate.title + ' 선택'} checked={selectedIds.includes(candidate.id)} onChange={() => toggleCandidate(candidate.id)} /><span className="sr-only">선택</span></label><div className="v3-candidate-meta">{saved && <span className="v3-saved-label"><Check size={12} />클립에 저장됨</span>}</div><h3><button type="button" onClick={() => openPreview(candidate)}>{candidate.title}</button></h3>{candidate.assessment?.status === 'evaluated' && <p className="hub-assessment" aria-label={'목적 적합도 ' + candidate.assessment.score + '점'}><b>{candidate.assessment.score}</b><small>/100</small></p>}{candidateLayout === 'list' && <><p>{candidate.summary}</p><CandidateEvidence candidate={{ ...candidate, assessment: undefined }} disabled={!!sourceIssue} onEvidence={item => { openPreview(candidate); setPreviewSource(true); setTime(item.start); }} /></>}{candidateLayout !== 'list' && <p className="hub-candidate-reason" title={candidateReason(candidate)}>{candidateReason(candidate)}</p>}{sourceIssue && <p className="field-error" role="alert">{sourceIssue}</p>}{candidateLayout === 'list' ? candidate.warnings?.map((warning, warningIndex) => <p key={warningIndex} className="field-error">{warning}</p>)
              : !!candidate.warnings?.length && <p className="hub-candidate-caution" title={candidate.warnings.join('\n')}>원본 확인 필요{candidate.warnings.length > 1 ? ` · ${candidate.warnings.length}건` : ''}</p>}{candidate.warning && <p className="field-error">{candidate.warning.title}</p>}</div>
            <div className="v3-candidate-actions"><button data-candidate-adopt type="button" className="btn primary" aria-label={saved ? '클립 열기' : '클립 만들기'} title={saved ? '클립 열기' : '클립 만들기'} disabled={!editable || !!sourceIssue} onClick={() => adopt(candidate)}>{candidateLayout === 'grid' ? <Clapperboard size={17} /> : saved ? '클립 열기' : '클립 만들기'}</button><details className="hub-candidate-menu"><summary aria-label={candidate.title + ' 더보기'}><MoreHorizontal size={18} /></summary><div><button type="button" aria-label={candidate.title + ' 후보 숨기기'} onClick={() => hideCandidate(candidate.id)}>숨기기</button></div></details></div>
          </article>;
        })}</div> : filtered && available.length > 0 ? <div className="v3-hub-empty"><Search size={32} /><h3>조건에 맞는 후보가 없어요</h3><p>검색어나 근거 유형·길이를 바꿔보세요.</p><button className="btn secondary" onClick={() => changeFilters(DEFAULT_CANDIDATE_FILTERS)}>검색·필터 초기화<RotateCcw size={14} /></button></div> : <div className="v3-hub-empty"><ScanLine size={32} /><h3>모든 후보를 숨겼어요</h3><p>{sample ? '숨긴 후보를 복구하거나 직접 클립을 만들 수 있어요.' : '숨긴 후보를 복구하거나 원본에서 직접 구간을 선택하세요.'}</p><button className="btn secondary" onClick={() => setParams({ tab: 'source' })}>원본 탐색<ArrowRight size={14} /></button></div>)}
        {hidden.length > 0 && <button className="v3-restore-link" onClick={() => updateProject(project.id, { dismissedCandidateIds: [] })}><RotateCcw size={14} />숨긴 후보 {hidden.length}개 복구</button>}
        {!hasCandidates && <div className="priority-candidate-empty"><p>{recommendations.result?.emptyReason || '목적을 입력해 추천을 시작하거나 원본에서 직접 구간을 선택하세요.'}</p><button type="button" className="text-link" onClick={() => setParams({ tab: 'source' })}>원본 탐색<ArrowRight size={14} /></button></div>}
      </>}
      {tab === 'clips' && <>
        <div className="opus-clips-toolbar">
          <h2>내 클립 <span>{clips.length}</span></h2>
          <label className="opus-clip-search"><Search size={15} /><input ref={clipSearchInput} aria-label="클립 제목 검색" placeholder="클립 제목 검색" value={clipQuery} onChange={event => { setClipQuery(event.target.value); setSelectedClipIds([]); }} />{clipQuery && <button className="icon-button" aria-label="클립 검색 지우기" onClick={clearClipSearch}><X size={14} /></button>}</label>
          <button ref={clipSelectionTrigger} className="btn secondary" aria-pressed={selectingClips} onClick={() => { setSelectingClips(value => !value); setSelectedClipIds([]); }}><CheckSquare size={15} />{selectingClips ? '선택 취소' : '선택'}</button>
          <select aria-label="클립 정렬" value={clipSort} onChange={event => setClipSort(event.target.value)}><option value="saved">저장 순서</option><option value="recent">최근 수정순</option><option value="start">원본 시간순</option><option value="name">이름순</option></select>
          <div className="view-toggle" role="group" aria-label="클립 보기 방식"><button aria-label="클립 카드 보기" aria-pressed={clipLayout === 'grid'} onClick={() => setClipLayout('grid')}><Grid2X2 size={16} /></button><button aria-label="클립 목록 보기" aria-pressed={clipLayout === 'list'} onClick={() => setClipLayout('list')}><List size={17} /></button></div>
        </div>
        <div className="opus-saved-clip-status"><span role="status">표시 {visibleClips.length} / 전체 {clips.length}개</span>{orderLocked && <p id="clip-order-help">순서를 바꾸려면 검색을 지우고 저장 순서를 선택하세요.</p>}</div>
        {selectingClips && clips.length > 0 && <div className="opus-clip-selection-bar"><label><input type="checkbox" aria-label="보이는 클립 모두 선택" checked={visibleClips.length > 0 && visibleClips.every(clip => selectedClipIds.includes(clip.id))} onChange={() => setSelectedClipIds(visibleClips.every(clip => selectedClipIds.includes(clip.id)) ? [] : visibleClips.map(clip => clip.id))} />전체 선택</label><span role="status">{selectedClips.length}개 선택</span><button className="btn secondary" disabled={!selectedClips.length} onClick={() => { downloadText('horubak-clips.json', JSON.stringify({ schemaVersion: 3, project: { id: project.id, title: project.title, duration: project.duration }, clips: selectedClips }, null, 2), 'application/json'); notify('선택한 클립의 편집 정보를 받았어요', 'JSON 파일이며 완성된 MP4 영상은 포함하지 않습니다.'); }}><Download size={15} />편집 정보 받기</button>
          <button type="button" className="btn secondary" disabled={!editable || !canAnalyze || !sceneSource || !selectedClipIds.length || selectedClipIds.length > 20}
            title={sceneReason(selectedClipIds.length) || undefined} onClick={prepareSavedScenes}><Layers3 size={15} />선택 장면으로 설정</button>{(sceneReason(selectedClipIds.length) || !selectedClipIds.length) && <DisabledReason>{sceneReason(selectedClipIds.length) || '장면으로 설정할 클립을 먼저 선택해 주세요.'}</DisabledReason>}</div>}
        <div className="priority-scene-disclosure" hidden={!sceneVisible}>
          <div className="priority-scene-bar"><Layers3 size={17} aria-hidden="true" /><span><b>{sceneCount}개 장면 선택</b>{assembly.rendering && <small role="status">합본 MP4 출력 중…</small>}</span>
            <button ref={sceneTrigger} type="button" className="btn secondary" aria-expanded={sceneOpen} aria-controls="scene-preparation-panel" disabled={assembly.rendering} onClick={() => {
              setSceneExpanded(value => !value); if (!sceneExpanded) pendingPanelFocus.current = 'scene';
            }}>{sceneOpen ? '합본 접기' : '합본 만들기'}</button></div>
          {!sceneOpen && sceneIssue && <p className="priority-scene-issue field-error" role="status">{sceneIssue}</p>}
          <div ref={scenePanelContainer} id="scene-preparation-panel" className="priority-disclosure-panel priority-scene-panel" tabIndex={-1} hidden={!sceneOpen}>
            {scenePanel}
            <button type="button" className="text-link priority-scene-close" disabled={assembly.rendering} onClick={() => { setSceneExpanded(false); sceneTrigger.current?.focus(); }}>합본 접기<X size={14} /></button>
          </div>
        </div>
        {visibleClips.length ? <div className={'opus-clips-grid' + (clipLayout === 'list' ? ' is-list' : '')}>{visibleClips.map((clip, index) => <article key={clip.id} className={'opus-clip-card' + (selectedClipIds.includes(clip.id) ? ' is-selected' : '') + (active?.id === clip.id ? ' is-active' : '')}>
          <div className="opus-clip-cover"><button className="opus-clip-preview" aria-label={clip.title + ' 편집'} onClick={() => openClip(clip)}><SourcePoster project={project} candidateId={clip.edit.candidateId} start={clip.edit.start} sourceVersion={clip.recommendationRef?.sourceUploadId ?? posterSourceVersion} blockedReason={recommendationSourceIssue(clip, recommendations.source ?? transcriptState.source) ?? undefined} /><span className="opus-clip-duration">{formatTime(clip.edit.end - clip.edit.start)}</span><span className="opus-clip-play"><Play size={20} fill="currentColor" /></span></button>{selectingClips && <label className="opus-clip-checkbox"><input type="checkbox" aria-label={clip.title + ' 선택'} checked={selectedClipIds.includes(clip.id)} onChange={() => setSelectedClipIds(current => current.includes(clip.id) ? current.filter(id => id !== clip.id) : [...current, clip.id])} /></label>}</div>
          <div className="opus-clip-info"><h3><button onClick={() => openClip(clip)}>{clip.title}</button></h3><p>{formatTime(clip.edit.start)} — {formatTime(clip.edit.end)}<span>·</span>{clip.edit.aspectRatio ?? '9:16'}</p><div className="opus-clip-card-status"><span>{active?.id === clip.id ? '최근 편집' : '편집 저장됨'}</span>{sample && <small>샘플</small>}</div></div>
          <div className="opus-clip-card-actions"><button className="icon-button" data-clip-move="up" aria-label={clip.title + ' 위로 이동'} aria-describedby={orderLocked ? 'clip-order-help' : undefined} disabled={orderLocked || index === 0} onClick={event => moveSavedClip(clip.id, -1, event.currentTarget)}><ArrowUp size={15} /></button><button className="icon-button" data-clip-move="down" aria-label={clip.title + ' 아래로 이동'} aria-describedby={orderLocked ? 'clip-order-help' : undefined} disabled={orderLocked || index === clips.length - 1} onClick={event => moveSavedClip(clip.id, 1, event.currentTarget)}><ArrowDown size={15} /></button><ClipActionsMenu title={clip.title} onRename={() => { setRename(clip); setName(clip.title); }} onDuplicate={() => { if (duplicateClip(project.id, clip.id)) notify('클립을 복제했어요'); }} onDelete={() => setRemove(clip)} /><button className="btn secondary" data-clip-edit onClick={() => openClip(clip)}>편집<ArrowRight size={14} /></button><Link className="text-link hub-clip-export" to={'/projects/' + project.id + '/results?clip=' + encodeURIComponent(clip.id)}><Download size={14} />내보내기</Link></div>
        </article>)}</div> : searchingClips ? <div className="v3-hub-empty"><Search size={30} /><h3>검색 결과가 없어요</h3><button className="btn secondary" onClick={clearClipSearch}>검색 지우기</button></div> : <div className="v3-hub-empty"><Clapperboard size={32} /><h3>첫 클립을 만들어보세요</h3><p>추천 후보를 채택하거나 원본에서 직접 구간을 정할 수 있어요.</p><button className="btn primary" disabled={!editable} title={editReason || undefined} onClick={() => adopt()}>직접 클립 만들기<ArrowRight size={14} /></button><button className="btn secondary" onClick={() => setParams({ tab: 'candidates' })}>추천 후보 보기</button>{editReason && <DisabledReason>{editReason}</DisabledReason>}</div>}
      </>}
      {tab === 'source' && <><SourceEventSearch project={project} enabled={canAnalyze} state={recommendations} onSourceReady={sourceReady}
        onInput={input => updateProject(project.id, { contentProfile: { purpose: input.purpose, focus: input.focus, signals: input.signals } })}
        onResults={() => setParams({ tab: 'candidates' })} /><div className="v3-source-layout">
        <section className="v3-source-player">
          <div className="v3-panel-caption"><Film size={16} /><h2>원본 미리보기</h2><span>{match ? '경기 샘플 영상' : sample ? '샘플 이미지' : project.sourceUploaded ? '서버 원본' : project.source === 'url' ? '등록된 URL' : '로컬 원본'}</span></div>
          <VideoPreview project={project} edit={sourceEdit} time={time} playing={playing} onTime={onTime} onPlaying={onPlaying} sourceVersion={readySource?.key === sourceKey ? readySource.uploadId : undefined} />
          <SourceReconnect project={project} />
        </section>
        <section className="v3-source-evidence"><TranscriptAnalysis project={project} videoUrl={videos[project.id]} enabled={canAnalyze} ownerId={user?.id} transcript={transcriptState} onSourceReady={sourceReady} />
          <div className="v3-panel-caption"><h2>{transcript.length ? '원본 발화' : '장면·이벤트'}</h2><span>{transcript.length || evidence.length}개 근거</span></div>
          {transcript.length ? transcript.map(item => <button key={item.id} className="v3-evidence-row" onClick={() => { setTime(item.start); setPlaying(false); }}><span>{formatTime(item.start)}<b>{item.speaker}</b></span><p>{item.text}</p></button>) : evidence.length ? evidence.map(item => <button key={item.id} className="v3-evidence-row" onClick={() => { setTime(item.start); setPlaying(false); }}><span>{formatTime(item.start)}<b>{item.kind === 'sound' ? '소리' : '장면'}</b></span><h3>{item.title}</h3><p>{item.description}</p></button>) : <div className="v3-evidence-empty"><FileText size={28} /><h3>{transcriptState.loading || transcriptState.windowLoading ? '전사 불러오는 중…' : transcriptState.job ? '다른 전사 구간도 확인할 수 있어요' : '저장된 전사가 없어요'}</h3><p>{transcriptState.job ? '위의 전사 구간 이동에서 확인할 위치를 선택하세요.' : '한국어 전사를 시작하거나 원본에서 직접 구간을 지정하세요.'}</p></div>}
          {sample && !transcript.length && <div className="v3-inline-note"><Info size={14} />{match ? '표시 시간은 샘플 영상 기준입니다.' : '음성 없는 영상의 장면 근거 예시입니다.'}</div>}
        </section>
      </div></>}
      {tab === 'jobs' && <><div className="v3-section-heading"><div><h2>작업·출력</h2><p>편집 저장과 영상 출력은 별도의 단계입니다.</p></div></div><div className="v3-project-job"><div className="v3-job-icon"><Layers3 size={21} /></div><div><h3>클립 편집 정보</h3><p>{clips.length}개 클립 · {saveLabel}</p></div><button className="btn secondary" onClick={() => setParams({ tab: 'clips' })}>클립 보기<ArrowRight size={14} /></button></div><div className="v3-project-job"><div className="v3-job-icon"><ScanLine size={21} /></div><div><h3>{sample ? '샘플 분석 자료' : '한국어 전사'}</h3><p>{sample ? '제작 흐름 확인용 · 실제 AI 분석 결과가 아닙니다.' : transcriptState.analyzing ? '원본을 전사하고 있어요.' : transcript.length ? '저장된 발화 ' + (transcriptState.job?.segmentCount ?? transcriptState.windowItems.length) + '개 · 편집에서 맥락 검토 가능' : '원본 탐색에서 전사를 생성해 주세요.'}</p></div>{!sample ? <button className="btn secondary" onClick={() => setParams({ tab: 'source' })}>전사 보기<ArrowRight size={14} /></button> : <span className="tiny-tag">샘플</span>}</div><div className="v3-project-job"><div className="v3-job-icon"><Film size={21} /></div><div><h3>MP4 영상 출력</h3>{outputStatus.state !== 'ready' && <p role="status">{outputStatus.label}</p>}<RenderJobList projectId={project.id} enabled={canAnalyze && !!renderConfig.config?.renderJobVersion} /></div>{active && <Link className="btn secondary" to={'/projects/' + project.id + '/results?clip=' + encodeURIComponent(active.id)}>내보내기<ArrowRight size={14} /></Link>}</div></>}
    </div>
    {preview && <Modal title="후보 살펴보기" onClose={() => { setPreview(null); setPlaying(false); }}>
      <div className="v3-candidate-modal">
        {previewIssue ? <p className="field-error" role="alert">{previewIssue}</p> : <VideoPreview project={project}
          edit={previewSource ? { ...sourceEdit, candidateId: preview.id } : { ...initialEdit(project.genre), candidateId: preview.id, start: preview.start, end: preview.end, subtitle: preview.title }}
          time={time} playing={playing} onTime={onTime} onPlaying={onPlaying}
          sourceVersion={preview.recommendationRef?.sourceUploadId ?? (readySource?.key === sourceKey ? readySource.uploadId : undefined)} />}
        <h3>{preview.title}</h3><p>{preview.reason}</p>
        <p className="muted">후보 원본 {formatTime(preview.start)} — {formatTime(preview.end)} · 현재 원본 {formatTime(time)}</p>
        {previewSource && <button type="button" className="text-link" disabled={!!previewIssue} onClick={() => {
          setPreviewSource(false); setTime(preview.start); setPlaying(false);
        }}>후보 구간으로 돌아가기</button>}
        <CandidateEvidence candidate={preview} disabled={!!previewIssue} onEvidence={item => {
          setPreviewSource(true); setTime(item.start); setPlaying(false);
        }} />
        {preview.warnings?.map((warning, index) => <p key={index} className="field-error">{warning}</p>)}
        {preview.warning && <div className="v3-inline-note"><Info size={14} />{preview.warning.title}</div>}
        <div className="modal-actions"><button className="btn secondary" onClick={() => { setPreview(null); setPlaying(false); }}>닫기</button>
          <button className="btn primary" disabled={!editable || !!previewIssue} title={editReason || previewIssue || undefined} onClick={() => adopt(preview)}>클립 만들기<ArrowRight size={15} /></button></div>
        {(editReason || previewIssue) && <DisabledReason>{editReason || previewIssue}</DisabledReason>}
      </div>
    </Modal>}
    {rename && <Modal title="클립 이름 변경" onClose={() => setRename(null)} fallbackFocusRef={clipSearchInput}><form onSubmit={event => { event.preventDefault(); if (!name.trim()) return; if (!renameClip(project.id, rename.id, name.trim())) return; setRename(null); notify('클립 이름을 변경했어요'); }}><label className="field-label" htmlFor="clip-name">클립 이름</label><input className="text-input" id="clip-name" maxLength={160} value={name} onChange={event => setName(event.target.value)} autoFocus required /><div className="modal-actions"><button type="button" className="btn secondary" onClick={() => setRename(null)}>취소</button><button className="btn primary" disabled={!name.trim()}>저장</button></div></form></Modal>}
    {remove && <Modal title="클립을 삭제할까요?" onClose={() => setRemove(null)}><p className="muted">“{remove.title}”의 편집 정보를 삭제합니다. 원본과 다른 클립은 유지됩니다.</p><div className="modal-actions"><button className="btn secondary" onClick={() => setRemove(null)}>취소</button><button className="btn danger" onClick={() => { if (!deleteClip(project.id, remove.id)) return; setRemove(null); notify('클립을 삭제했어요'); }}>클립 삭제</button></div></Modal>}
  </div>;
}
