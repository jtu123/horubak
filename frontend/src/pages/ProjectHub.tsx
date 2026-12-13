import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { Link, useNavigate, useParams, useSearchParams } from 'react-router-dom';
import { ArrowLeft, ArrowUpRight, Info, Plus } from 'lucide-react';
import { getProjectCandidates, getProjectLabel, initialEdit } from '../data';
import { downloadText, formatTime } from '../lib';
import { useWorkspace } from '../store';
import { getSportsSample, SPORTS_SAMPLE_CREDITS } from '../sports-samples';
import { getActiveClip, getProjectClips } from '../workspace-model';
import { DEFAULT_CANDIDATE_FILTERS, exploreCandidates, planCandidateAdoption } from '../candidate-explorer';
import type { CandidateFilters } from '../candidate-explorer';
import type { Candidate, Clip, EditState } from '../types';
import { PillTabs } from '../components/lucian/PillTabs';
import { SourcePoster } from '../components/SourcePoster';
import { SceneSelectionPanel } from '../components/SceneSelectionPanel';
import { ProjectProgress } from '../components/ProjectProgress';
import { DisabledReason } from '../components/DisabledReason';
import { CandidateSearch, CandidatesTab } from '../components/hub/CandidatesTab';
import { ClipsTab } from '../components/hub/ClipsTab';
import { SourceTab } from '../components/hub/SourceTab';
import { JobsTab } from '../components/hub/JobsTab';
import { CandidatePreviewModal } from '../components/hub/CandidatePreviewModal';
import { HUB_TABS, matchesCandidate, RECOMMENDATION_OPERATIONS, RECOMMENDATION_STATES } from '../components/hub/hub-model';
import type { HubTab } from '../components/hub/hub-model';
import { useProjectTranscript } from '../services/useProjectTranscript';
import { useRecommendations } from '../services/useRecommendations';
import { useRecommendationComparison } from '../services/useRecommendationComparison';
import type { RecommendationInput } from '../services/recommendations';
import { recommendationSourceIssue } from '../recommendation-model';
import { useMediaConfig } from '../services/useMediaConfig';
import { MP4_RENDER_ENABLED } from '../services/api';
import { outputAvailability } from '../output-availability';
import { useAssemblyRender } from '../services/useAssemblyRender';
import { sceneSelectionIssue } from '../scene-selection';
import '../styles/editor-v3.css';
import '../styles/candidate-explorer.css';
import '../styles/opus-hub-priority.css';
import '../styles/clip-workspace-redesign.css';

/**
 * 프로젝트 화면. 탭 4개(내 클립·추천 후보·원본 탐색·작업·출력)를 조립한다.
 *
 * 이 컴포넌트가 갖는 상태는 "여러 탭이 함께 쓰거나, 탭을 바꿔도 남아야 하는 것"뿐이다.
 * - 전사·추천·비교·출력 설정·합본 훅: 탭을 바꿔도 진행 중인 작업이 이어져야 한다.
 * - 후보 미리보기·재생 위치: 후보 탭·비교 패널·원본 탭이 같은 창을 쓴다.
 * - 후보 필터·선택: 머리글의 후보 검색창이 함께 바꾼다.
 * - 보기 방식·패널 열림: 탭을 바꿨다 돌아와도 그대로다.
 * 클립 탭 전용 상태(검색·정렬·선택·이름 변경·삭제)는 ClipsTab 안에 있다.
 */
export function ProjectHub() {
  const { id } = useParams();
  const [params, setParams] = useSearchParams();
  const navigate = useNavigate();
  const { projects, createClip, createClips, selectClip, updateProject, notify, storageError: localStorageError, user, serverAuth, syncStatus, syncError, hasUnsavedChanges,
    prepareSceneSelection, setSceneSelection, clearSceneSelection, exportScenePlan, videos, getRenderSnapshot } = useWorkspace();
  const storageError = localStorageError || ['error', 'conflict'].includes(syncStatus);
  const saveLabel = storageError ? '저장 실패' : serverAuth && !user?.guest ? syncStatus === 'saving' ? '서버 저장 중…' : '서버에 저장됨' : '브라우저에 저장됨';
  const project = projects.find(p => p.id === id);
  const canAnalyze = serverAuth && !!user && !user.guest;
  const requested = params.get('tab');
  const tab: HubTab = HUB_TABS.some(t => t.value === requested) ? requested as HubTab
    : project && getProjectClips(project).length ? 'clips' : project?.source === 'sample' ? 'candidates' : 'source';

  // ── 서버 작업 훅 (탭과 무관하게 계속 동작) ──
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

  // ── 원본 업로드가 확인되면 표지 이미지를 새 원본으로 다시 그린다 ──
  const [readySource, setReadySource] = useState<{ key: string; uploadId: string } | null>(null);
  const sourceKey = project ? JSON.stringify([user?.id, project.id, project.sourceName, project.duration, project.fileSize]) : '';
  const sourceReady = (uploadId: string) => {
    setReadySource(current => current?.key === sourceKey && current.uploadId === uploadId ? current : { key: sourceKey, uploadId });
    if (project && !project.sourceUploaded) updateProject(project.id, { sourceUploaded: true });
  };

  // ── 후보 미리보기·재생 (후보 탭, 비교 패널, 원본 탭이 함께 씀) ──
  const [preview, setPreview] = useState<Candidate | null>(null);
  const [previewSource, setPreviewSource] = useState(false);
  const [playing, setPlaying] = useState(false);
  const onTime = useCallback((value: number) => setTime(value), []);
  const onPlaying = useCallback((value: boolean) => setPlaying(value), []);

  // ── 후보 찾기·선택 (머리글 검색창과 후보 탭이 함께 씀) ──
  const [filters, setFilters] = useState<CandidateFilters>(DEFAULT_CANDIDATE_FILTERS);
  const [selectedIds, setSelectedIds] = useState<string[]>([]);
  const [selectionNotice, setSelectionNotice] = useState('');

  // ── 보기 방식·패널 열림 (탭을 바꿔도 유지) ──
  const [clipLayout, setClipLayout] = useState<'grid' | 'list'>('grid');
  const [candidateLayout, setCandidateLayout] = useState<'grid' | 'list'>('grid');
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
  /** 패널을 연 뒤(렌더링이 끝난 뒤) 키보드 초점을 옮길 대상 */
  const pendingPanelFocus = useRef<'settings' | 'comparison' | 'scene' | 'clips' | null>(null);

  useEffect(() => { setPreview(null); setPreviewSource(false); setPlaying(false); setTime(0); }, [id, tab]);
  useEffect(() => { setFilters(DEFAULT_CANDIDATE_FILTERS); setSelectedIds([]); setSelectionNotice(''); }, [id]);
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

  // ── 화면에 쓰는 계산값 ──
  const clips = getProjectClips(project);
  const active = getActiveClip(project);
  const sample = project.source === 'sample';
  const match = getSportsSample(project);
  const candidates = sample ? getProjectCandidates(project) : recommendations.candidates;
  const selectedCandidates = selectedIds.map(id => candidates.find(candidate => candidate.id === id)).filter((candidate): candidate is Candidate => !!candidate);
  const hidden = project.dismissedCandidateIds ?? [];
  const available = candidates.filter(c => !hidden.includes(c.id));
  const visible = exploreCandidates(available, filters);
  const batch = planCandidateAdoption(visible, selectedIds, candidates.filter(candidate => clips.some(clip => matchesCandidate(clip, candidate))).map(candidate => candidate.id));
  const selectionSourceIssue = selectedCandidates.map(candidate => recommendationSourceIssue(candidate, sceneSource)).find(Boolean);
  const filtered = !!filters.query.trim() || filters.kind !== 'all' || filters.length !== 'all';
  const hasCandidates = candidates.length > 0;
  const displayedInput = recommendations.result && recommendations.job?.id === recommendations.result.jobId
    && recommendations.job.resultVersion === recommendations.result.resultVersion ? recommendations.job.input : undefined;
  const displayedRequest = sample ? project.contentProfile?.focus || project.contentProfile?.purpose : displayedInput?.purpose;
  const hasSceneSelection = !!project.sceneSelection;
  const sceneCount = Array.isArray(project.sceneSelection?.clipIds) ? project.sceneSelection.clipIds.length : 0;
  const sceneOpen = sceneExpanded || assembly.rendering;
  const sceneIssue = hasSceneSelection ? (storageError ? syncError || '저장 상태를 확인해 주세요.' : sceneSelectionIssue(project, sceneSource) || assembly.issue) : null;
  const comparisonIssue = comparison.error || comparison.groups.find(group => group.error)?.error
    || (comparison.sourceChanged ? '비교 결과의 원본이 바뀌었어요.' : '');
  const recommendationStatus = recommendations.operation ? RECOMMENDATION_OPERATIONS[recommendations.operation]
    : recommendations.loading || recommendations.resultLoading ? '추천 결과 확인 중…'
      : recommendations.job ? RECOMMENDATION_STATES[recommendations.job.state] : null;
  const editable = ['ready', 'completed'].includes(project.status) && project.duration >= 30;
  // 비활성 버튼 옆에 보여 줄 이유. 빈 문자열이면 사용할 수 있다.
  const editReason = editable ? '' : project.duration < 30 ? '30초 이상의 원본에서 클립을 만들 수 있습니다.' : '프로젝트 준비가 끝난 뒤 사용할 수 있습니다.';
  const sceneReason = (count: number) => editReason || (!canAnalyze ? '로그인 후 사용할 수 있습니다.'
    : !sceneSource ? '영상이 서버에 올라가지 않았습니다. [전체 영상] 탭에서 영상을 다시 연결해 주세요.'
      : count > 20 ? '한 번에 20개 장면까지 담을 수 있습니다.' : '');
  const outputStatus = outputAvailability({ enabled: MP4_RENDER_ENABLED, authenticated: canAnalyze, config: renderConfig.config, error: renderConfig.error });
  const sourceEdit: EditState = { ...initialEdit(project.genre), start: 0, end: project.duration, subtitleVisible: false, layout: 'full', cropX: 50, cropY: 50, scale: 1, aspectRatio: match ? '16:9' : undefined };
  const posterSourceVersion = readySource?.key === sourceKey ? readySource.uploadId : undefined;
  const previewIssue = preview ? recommendationSourceIssue(preview, sceneSource) : null;

  // ── 동작 ──
  const goTab = (value: HubTab) => setParams({ tab: value });
  const saveInput = (input: RecommendationInput) => updateProject(project.id, { contentProfile: { purpose: input.purpose, focus: input.focus, signals: input.signals } });
  const openPreview = (candidate: Candidate) => { setPreview(candidate); setPreviewSource(false); setTime(candidate.start); setPlaying(false); };
  const openEvidence = (candidate: Candidate, start: number) => { openPreview(candidate); setPreviewSource(true); setTime(start); };
  const closePreview = () => { setPreview(null); setPlaying(false); };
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
  const toggleCandidate = (candidateId: string) => {
    setSelectionNotice('');
    setSelectedIds(current => current.includes(candidateId) ? current.filter(value => value !== candidateId) : [...current, candidateId]);
  };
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
    goTab('clips');
  };
  const prepareSelectedScenes = () => {
    if (!editable || !canAnalyze || !sceneSource || !selectedCandidates.length || selectedCandidates.length > 20) return;
    if (!prepareSceneSelection(project.id, selectedCandidates, sceneSource)) return;
    setSelectedIds([]); goTab('clips'); setSceneExpanded(true); pendingPanelFocus.current = 'scene';
    notify('합본 준비 목록을 바꿨어요', '저장이 끝나면 순서를 확인하고 계획을 받을 수 있어요.');
  };

  const scenePanel = <SceneSelectionPanel project={project} source={sceneSource} assembly={assembly} pendingSave={syncStatus === 'saving' || hasUnsavedChanges}
    saveError={storageError ? syncError || '저장 상태를 확인한 뒤 합본 계획을 받아 주세요.' : ''}
    onChange={ids => !!sceneSource && setSceneSelection(project.id, ids, sceneSource)}
    onClear={() => {
      const cleared = clearSceneSelection(project.id); if (cleared) pendingPanelFocus.current = 'clips'; return cleared;
    }}
    onEdit={openClip}
    onExport={() => {
      if (!sceneSource) return;
      const plan = exportScenePlan(project.id, sceneSource);
      if (!plan) return;
      downloadText('horubak-scene-plan.json', JSON.stringify(plan, null, 2), 'application/json;charset=utf-8');
      notify('합본 계획을 받았어요', 'JSON 파일이며 완성된 MP4 영상은 포함하지 않습니다.');
    }} />;

  return <div className="v3-project-hub priority-project-hub collection-project-hub">
    <div className="v3-hub-heading">
      <button className="opus-hub-source-mini" aria-label="전체 영상 보기" onClick={() => goTab('source')}><SourcePoster project={project} sourceVersion={posterSourceVersion} /></button>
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
      {tab === 'candidates' && hasCandidates && <CandidateSearch query={filters.query} onChange={changeFilters} />}
      <div className="v3-hub-heading-actions">
        <span className={'v3-save-status' + (storageError ? ' is-error' : '')}>{saveLabel}</span>
        <button className="btn primary" disabled={!editable} onClick={() => adopt()} title={editReason || undefined} aria-describedby={editReason ? 'hub-edit-reason' : undefined}><Plus size={16} />직접 클립 만들기</button>
        {editReason && <DisabledReason id="hub-edit-reason">{editReason}</DisabledReason>}
      </div>
    </div>

    {sample && <p className="hub-sample-note"><Info size={13} aria-hidden="true" />{match ? '실제 경기 영상 · 미리 정한 후보 구간' : '후보·근거는 제작 흐름을 위한 샘플입니다.'}</p>}
    {!sample && <ProjectProgress signedIn={canAnalyze}
      sourceStored={transcriptState.configured === true ? !!(transcriptState.source || recommendations.source) : !!project.sourceUploaded}
      transcript={transcriptState} recommendation={{ state: recommendations.job?.state ?? null, configured: recommendations.configured, reason: recommendations.reason, createdAt: recommendations.job?.createdAt, updatedAt: recommendations.job?.updatedAt }}
      candidateCount={candidates.length} clipCount={clips.length} editable={editable}
      output={{ ready: outputStatus.state === 'ready', label: outputStatus.label, href: active ? '/projects/' + project.id + '/results?clip=' + encodeURIComponent(active.id) : null }}
      onGo={value => { const next = new URLSearchParams(params); next.set('tab', value); setParams(next); }}
      onStartTranscript={() => void transcriptState.analyze()} />}

    <PillTabs label="프로젝트 탐색" value={tab} options={HUB_TABS} onChange={value => { const next = new URLSearchParams(params); next.set('tab', value); setParams(next); }} panelId="project-hub-panel" />
    <div id="project-hub-panel" role="tabpanel" className="v3-hub-panel">
      {tab === 'candidates' && <CandidatesTab project={project} transcriptJob={transcriptState.job} sample={sample} editable={editable} canAnalyze={canAnalyze}
        clips={clips} candidates={candidates} available={available} visible={visible} hiddenCount={hidden.length}
        filters={filters} filtered={filtered} changeFilters={changeFilters}
        selectedIds={selectedIds} setSelectedIds={setSelectedIds} selectionNotice={selectionNotice} setSelectionNotice={setSelectionNotice}
        selectedCandidates={selectedCandidates} selectionSourceIssue={selectionSourceIssue} batch={batch}
        layout={candidateLayout} setLayout={setCandidateLayout} displayedRequest={displayedRequest}
        recommendations={recommendations} recommendationStatus={recommendationStatus} comparison={comparison} comparisonIssue={comparisonIssue}
        settingsExpanded={settingsExpanded} setSettingsExpanded={setSettingsExpanded}
        comparisonExpanded={comparisonExpanded} setComparisonExpanded={setComparisonExpanded}
        panels={{ settingsPanel, comparisonPanel, settingsTrigger, comparisonTrigger }}
        focusPanel={panel => { pendingPanelFocus.current = panel; }}
        sceneSource={sceneSource} sceneReason={sceneReason} posterSourceVersion={posterSourceVersion}
        onPreview={openPreview} onEvidence={openEvidence} onAdopt={adopt} onAdoptSelected={adoptSelected} onPrepareScenes={prepareSelectedScenes}
        onToggle={toggleCandidate} onHide={hideCandidate} onRestoreHidden={() => updateProject(project.id, { dismissedCandidateIds: [] })}
        onSourceReady={sourceReady} onInput={saveInput} onOpenSource={() => goTab('source')} />}

      {tab === 'clips' && <ClipsTab key={project.id} project={project} clips={clips} active={active} sample={sample}
        editable={editable} canAnalyze={canAnalyze} editReason={editReason} sceneSource={sceneSource} sceneReason={sceneReason}
        posterSourceVersion={posterSourceVersion} layout={clipLayout} setLayout={setClipLayout}
        scene={{ visible: hasSceneSelection || assembly.rendering, open: sceneOpen, count: sceneCount, issue: sceneIssue, rendering: assembly.rendering,
          expanded: sceneExpanded, setExpanded: setSceneExpanded, panel: scenePanel, trigger: sceneTrigger, container: scenePanelContainer }}
        selectionTrigger={clipSelectionTrigger}
        onScenesPrepared={() => { setSceneExpanded(true); pendingPanelFocus.current = 'scene'; }}
        focusScenePanel={() => { pendingPanelFocus.current = 'scene'; }}
        onOpenClip={openClip} onCreateClip={() => adopt()} onShowCandidates={() => goTab('candidates')} />}

      {tab === 'source' && <SourceTab project={project} sample={sample} match={match} canAnalyze={canAnalyze} ownerId={user?.id} videoUrl={videos[project.id]}
        recommendations={recommendations} transcriptState={transcriptState} sourceEdit={sourceEdit}
        time={time} playing={playing} onTime={onTime} onPlaying={onPlaying} sourceVersion={posterSourceVersion}
        onSeek={start => { setTime(start); setPlaying(false); }}
        onSourceReady={sourceReady} onInput={saveInput} onResults={() => goTab('candidates')} />}

      {tab === 'jobs' && <JobsTab project={project} sample={sample} clipCount={clips.length} active={active} saveLabel={saveLabel}
        transcriptState={transcriptState} outputReady={outputStatus.state === 'ready'} outputLabel={outputStatus.label}
        renderJobsEnabled={canAnalyze && !!renderConfig.config?.renderJobVersion}
        onShowClips={() => goTab('clips')} onShowSource={() => goTab('source')} />}
    </div>

    {preview && <CandidatePreviewModal project={project} candidate={preview} issue={previewIssue} showingSource={previewSource}
      sourceEdit={sourceEdit} time={time} playing={playing} onTime={onTime} onPlaying={onPlaying} sourceVersion={posterSourceVersion}
      editable={editable} editReason={editReason} onClose={closePreview}
      onBackToCandidate={() => { setPreviewSource(false); setTime(preview.start); setPlaying(false); }}
      onEvidence={start => { setPreviewSource(true); setTime(start); setPlaying(false); }}
      onAdopt={() => adopt(preview)} />}
  </div>;
}
