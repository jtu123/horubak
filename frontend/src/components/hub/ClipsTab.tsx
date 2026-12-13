import { useLayoutEffect, useRef, useState } from 'react';
import type { Dispatch, ReactNode, RefObject, SetStateAction } from 'react';
import { Link } from 'react-router-dom';
import { ArrowDown, ArrowRight, ArrowUp, CheckSquare, Clapperboard, Download, Grid2X2, Layers3, List, Play, Search, X } from 'lucide-react';
import { searchClips } from '../../clip-search';
import { downloadText, formatTime } from '../../lib';
import { searchText } from '../../project-search';
import { recommendationSourceIssue } from '../../recommendation-model';
import type { useRecommendations } from '../../services/useRecommendations';
import { useWorkspace } from '../../store';
import type { Clip, Project } from '../../types';
import { ClipActionsMenu } from '../ClipActionsMenu';
import { DisabledReason } from '../DisabledReason';
import { Modal } from '../Modal';
import { SourcePoster } from '../SourcePoster';

type SourceRef = ReturnType<typeof useRecommendations>['source'];

export type ClipStatus = 'all' | 'recommended' | 'manual' | 'edited' | 'context';
export const CLIP_STATUSES: ReadonlyArray<readonly [ClipStatus, string]> = [
  ['all', '모든 상태'], ['recommended', '추천에서 만든 클립'], ['manual', '직접 만든 클립'], ['edited', '편집한 클립'], ['context', '맥락 보정한 클립'],
];
/** 클립 상태 필터. 편집 여부는 만든 뒤 1초 넘게 지나 저장된 적이 있는지로 판단한다. */
export function matchesClipStatus(clip: Clip, status: ClipStatus) {
  switch (status) {
    case 'recommended': return !!clip.recommendationRef || !!clip.recommendationCandidate;
    case 'manual': return !clip.recommendationRef && !clip.recommendationCandidate;
    case 'edited': return Date.parse(clip.updatedAt) - Date.parse(clip.createdAt) > 1000;
    case 'context': return !!clip.edit.contextApplied;
    default: return true;
  }
}

export interface ClipsTabProps {
  project: Project;
  clips: Clip[];
  active?: Clip;
  sample: boolean;
  editable: boolean;
  canAnalyze: boolean;
  editReason: string;
  sceneSource: SourceRef;
  sceneReason: (count: number) => string;
  posterSourceVersion?: string;
  layout: 'grid' | 'list';
  setLayout: (value: 'grid' | 'list') => void;
  scene: {
    visible: boolean;
    open: boolean;
    count: number;
    issue: string | null;
    rendering: boolean;
    expanded: boolean;
    setExpanded: Dispatch<SetStateAction<boolean>>;
    panel: ReactNode;
    trigger: RefObject<HTMLButtonElement | null>;
    container: RefObject<HTMLDivElement | null>;
  };
  /** "선택" 버튼. 합본 목록을 비운 뒤 ProjectHub가 이 버튼으로 초점을 돌려보낸다. */
  selectionTrigger: RefObject<HTMLButtonElement | null>;
  /** 선택한 클립을 합본 장면으로 담은 뒤: 합본 패널을 열고 초점을 옮긴다. */
  onScenesPrepared: () => void;
  /** 합본 패널을 연 뒤 그 패널로 초점을 옮기도록 ProjectHub에 알린다. */
  focusScenePanel: () => void;
  onOpenClip: (clip: Clip) => void;
  onCreateClip: () => void;
  onShowCandidates: () => void;
}

/**
 * "내 클립" 탭. 검색·정렬·선택·이름 변경·삭제 상태는 이 탭 안에만 있다.
 * 탭을 바꾸면 이 컴포넌트가 사라지면서 상태가 초기화된다(분리 전과 같은 동작).
 * 다른 프로젝트로 바뀔 때도 초기화되도록 ProjectHub가 key={project.id}로 렌더링한다.
 */
export function ClipsTab(props: ClipsTabProps) {
  const { project, clips, active, sample, editable, canAnalyze, editReason, sceneSource, sceneReason, layout, setLayout, scene } = props;
  const { moveClip, duplicateClip, renameClip, deleteClip, setSceneSelection, notify } = useWorkspace();
  const [clipQuery, setClipQuery] = useState('');
  const [clipStatus, setClipStatus] = useState<ClipStatus>('all');
  const [clipSort, setClipSort] = useState('saved');
  const [selecting, setSelecting] = useState(false);
  const [selectedClipIds, setSelectedClipIds] = useState<string[]>([]);
  const [rename, setRename] = useState<Clip | null>(null);
  const [name, setName] = useState('');
  const [remove, setRemove] = useState<Clip | null>(null);
  const clipSearchInput = useRef<HTMLInputElement>(null);
  const pendingMoveFocus = useRef<HTMLButtonElement | null>(null);

  // 순서를 옮긴 뒤 같은 버튼(끝에 닿아 비활성화되면 반대쪽 버튼, 그것도 없으면 "편집")에 초점을 둔다.
  useLayoutEffect(() => {
    const button = pendingMoveFocus.current;
    pendingMoveFocus.current = null;
    if (!button?.isConnected) return;
    const actions = button.parentElement;
    const next = button.disabled ? actions?.querySelector<HTMLButtonElement>('button[data-clip-move]:not(:disabled)') : button;
    (next ?? actions?.querySelector<HTMLButtonElement>('button[data-clip-edit]'))?.focus();
  }, [project.clips]);

  const searching = !!searchText(clipQuery) || clipStatus !== 'all';
  const orderLocked = searching || clipSort !== 'saved';
  const visibleClips = searchClips(clips, clipQuery).filter(clip => matchesClipStatus(clip, clipStatus)).sort((a, b) => clipSort === 'start' ? a.edit.start - b.edit.start
    : clipSort === 'name' ? a.title.localeCompare(b.title, 'ko')
      : clipSort === 'recent' ? b.updatedAt.localeCompare(a.updatedAt) : 0);
  const selectedClips = clips.filter(clip => selectedClipIds.includes(clip.id));
  const allVisibleSelected = visibleClips.length > 0 && visibleClips.every(clip => selectedClipIds.includes(clip.id));
  const sceneIssue = sceneReason(selectedClipIds.length);

  const clearClipSearch = () => { setClipQuery(''); setClipStatus('all'); setSelectedClipIds([]); clipSearchInput.current?.focus(); };
  const moveSavedClip = (clipId: string, direction: -1 | 1, button: HTMLButtonElement) => {
    if (!orderLocked && moveClip(project.id, clipId, direction)) pendingMoveFocus.current = button;
  };
  const toggleClip = (clipId: string) => setSelectedClipIds(current => current.includes(clipId) ? current.filter(id => id !== clipId) : [...current, clipId]);
  const exportSelected = () => {
    downloadText('horubak-clips.json', JSON.stringify({ schemaVersion: 3, project: { id: project.id, title: project.title, duration: project.duration }, clips: selectedClips }, null, 2), 'application/json');
    notify('선택한 클립의 편집 정보를 받았어요', 'JSON 파일이며 완성된 MP4 영상은 포함하지 않습니다.');
  };
  const prepareSavedScenes = () => {
    if (!editable || !canAnalyze || !sceneSource || !selectedClipIds.length || selectedClipIds.length > 20) return;
    if (!setSceneSelection(project.id, selectedClipIds, sceneSource)) return;
    setSelectedClipIds([]); setSelecting(false); props.onScenesPrepared();
    notify('합본 준비 목록을 바꿨어요', '선택한 순서대로 장면을 담았어요.');
  };

  return <>
    <div className="opus-clips-toolbar">
      <h2>내 클립 <span>{clips.length}</span></h2>
      <label className="opus-clip-search">
        <Search size={15} />
        <input ref={clipSearchInput} aria-label="클립 제목 검색" placeholder="클립 제목 검색" value={clipQuery}
          onChange={event => { setClipQuery(event.target.value); setSelectedClipIds([]); }} />
        {clipQuery && <button className="icon-button" aria-label="클립 검색 지우기" onClick={clearClipSearch}><X size={14} /></button>}
      </label>
      <select aria-label="클립 상태" value={clipStatus} onChange={event => { setClipStatus(event.target.value as ClipStatus); setSelectedClipIds([]); }}>
        {CLIP_STATUSES.map(([value, label]) => <option key={value} value={value}>{label}</option>)}
      </select>
      <button ref={props.selectionTrigger} className="btn secondary" aria-pressed={selecting} onClick={() => { setSelecting(value => !value); setSelectedClipIds([]); }}>
        <CheckSquare size={15} />{selecting ? '선택 취소' : '선택'}
      </button>
      <select aria-label="클립 정렬" value={clipSort} onChange={event => setClipSort(event.target.value)}>
        <option value="saved">저장 순서</option><option value="recent">최근 수정순</option><option value="start">원본 시간순</option><option value="name">이름순</option>
      </select>
      <div className="view-toggle" role="group" aria-label="클립 보기 방식">
        <button aria-label="클립 카드 보기" aria-pressed={layout === 'grid'} onClick={() => setLayout('grid')}><Grid2X2 size={16} /></button>
        <button aria-label="클립 목록 보기" aria-pressed={layout === 'list'} onClick={() => setLayout('list')}><List size={17} /></button>
      </div>
    </div>

    <div className="opus-saved-clip-status">
      <span role="status">표시 {visibleClips.length} / 전체 {clips.length}개</span>
      {orderLocked && <p id="clip-order-help">순서를 바꾸려면 검색을 지우고 저장 순서를 선택하세요.</p>}
    </div>

    {selecting && clips.length > 0 && <div className="opus-clip-selection-bar">
      <label>
        <input type="checkbox" aria-label="보이는 클립 모두 선택" checked={allVisibleSelected}
          onChange={() => setSelectedClipIds(allVisibleSelected ? [] : visibleClips.map(clip => clip.id))} />전체 선택
      </label>
      <span role="status">{selectedClips.length}개 선택</span>
      <button type="button" className="btn secondary" disabled={!editable || !canAnalyze || !sceneSource || !selectedClipIds.length || selectedClipIds.length > 20}
        title={sceneIssue || undefined} onClick={prepareSavedScenes}><Layers3 size={15} />선택한 클립 이어 붙이기</button>
      {(sceneIssue || !selectedClipIds.length) && <DisabledReason>{sceneIssue || '이어 붙일 클립을 먼저 선택해 주세요.'}</DisabledReason>}
      <details className="advanced-actions"><summary>고급</summary>
        <button className="btn secondary" disabled={!selectedClips.length} title={!selectedClips.length ? '클립을 먼저 선택해 주세요.' : '구간·자막·화면 설정을 JSON 파일로 받아요.'}
          onClick={exportSelected}><Download size={15} />편집 정보 파일 받기 (JSON)</button></details>
    </div>}

    <div className="priority-scene-disclosure" hidden={!scene.visible}>
      <div className="priority-scene-bar">
        <Layers3 size={17} aria-hidden="true" />
        <span><b>{scene.count}개 장면 선택</b>{scene.rendering && <small role="status">이어 붙인 영상 만드는 중…</small>}</span>
        <button ref={scene.trigger} type="button" className="btn secondary" aria-expanded={scene.open} aria-controls="scene-preparation-panel"
          disabled={scene.rendering} onClick={() => { scene.setExpanded(value => !value); if (!scene.expanded) props.focusScenePanel(); }}>
          {scene.open ? '이어 붙이기 접기' : '장면 이어 붙이기'}
        </button>
      </div>
      {!scene.open && scene.issue && <p className="priority-scene-issue field-error" role="status">{scene.issue}</p>}
      <div ref={scene.container} id="scene-preparation-panel" className="priority-disclosure-panel priority-scene-panel" tabIndex={-1} hidden={!scene.open}>
        {scene.panel}
        <button type="button" className="text-link priority-scene-close" disabled={scene.rendering}
          onClick={() => { scene.setExpanded(false); scene.trigger.current?.focus(); }}>이어 붙이기 접기<X size={14} /></button>
      </div>
    </div>

    {visibleClips.length
      ? <div className={'opus-clips-grid' + (layout === 'list' ? ' is-list' : '')}>
        {visibleClips.map((clip, index) => <article key={clip.id}
          className={'opus-clip-card' + (selectedClipIds.includes(clip.id) ? ' is-selected' : '') + (active?.id === clip.id ? ' is-active' : '')}>
          <div className="opus-clip-cover">
            <button className="opus-clip-preview" aria-label={clip.title + ' 편집'} onClick={() => props.onOpenClip(clip)}>
              <SourcePoster project={project} candidateId={clip.edit.candidateId} start={clip.edit.start}
                sourceVersion={clip.recommendationRef?.sourceUploadId ?? props.posterSourceVersion}
                blockedReason={recommendationSourceIssue(clip, sceneSource) ?? undefined} />
              <span className="opus-clip-duration">{formatTime(clip.edit.end - clip.edit.start)}</span>
              <span className="opus-clip-play"><Play size={20} fill="currentColor" /></span>
            </button>
            {selecting && <label className="opus-clip-checkbox">
              <input type="checkbox" aria-label={clip.title + ' 선택'} checked={selectedClipIds.includes(clip.id)} onChange={() => toggleClip(clip.id)} />
            </label>}
          </div>
          <div className="opus-clip-info">
            <h3><button onClick={() => props.onOpenClip(clip)}>{clip.title}</button></h3>
            <p>{formatTime(clip.edit.start)} — {formatTime(clip.edit.end)}<span>·</span>{clip.edit.aspectRatio ?? '9:16'}</p>
            <div className="opus-clip-card-status"><span>{active?.id === clip.id ? '최근 편집' : '편집 저장됨'}</span>{sample && <small>샘플</small>}</div>
          </div>
          <div className="opus-clip-card-actions">
            <button className="icon-button" data-clip-move="up" aria-label={clip.title + ' 위로 이동'} aria-describedby={orderLocked ? 'clip-order-help' : undefined}
              disabled={orderLocked || index === 0} onClick={event => moveSavedClip(clip.id, -1, event.currentTarget)}><ArrowUp size={15} /></button>
            <button className="icon-button" data-clip-move="down" aria-label={clip.title + ' 아래로 이동'} aria-describedby={orderLocked ? 'clip-order-help' : undefined}
              disabled={orderLocked || index === clips.length - 1} onClick={event => moveSavedClip(clip.id, 1, event.currentTarget)}><ArrowDown size={15} /></button>
            <ClipActionsMenu title={clip.title} onRename={() => { setRename(clip); setName(clip.title); }}
              onDuplicate={() => { if (duplicateClip(project.id, clip.id)) notify('클립을 복제했어요'); }} onDelete={() => setRemove(clip)} />
            <button className="btn secondary" data-clip-edit onClick={() => props.onOpenClip(clip)}>편집<ArrowRight size={14} /></button>
            <Link className="text-link hub-clip-export" to={'/projects/' + project.id + '/results?clip=' + encodeURIComponent(clip.id)}><Download size={14} />내보내기</Link>
          </div>
        </article>)}
      </div>
      : searching
        ? <div className="v3-hub-empty"><Search size={30} /><h3>검색 결과가 없어요</h3><button className="btn secondary" onClick={clearClipSearch}>검색 지우기</button></div>
        : <div className="v3-hub-empty">
          <Clapperboard size={32} /><h3>첫 클립을 만들어보세요</h3><p>추천 장면을 고르거나 전체 영상에서 직접 구간을 정할 수 있어요.</p>
          <button className="btn primary" disabled={!editable} title={editReason || undefined} onClick={props.onCreateClip}>직접 클립 만들기<ArrowRight size={14} /></button>
          <button className="btn secondary" onClick={props.onShowCandidates}>추천 장면 보기</button>
          {editReason && <DisabledReason>{editReason}</DisabledReason>}
        </div>}

    {rename && <Modal title="클립 이름 변경" onClose={() => setRename(null)} fallbackFocusRef={clipSearchInput}>
      <form onSubmit={event => {
        event.preventDefault();
        if (!name.trim()) return;
        if (!renameClip(project.id, rename.id, name.trim())) return;
        setRename(null); notify('클립 이름을 변경했어요');
      }}>
        <label className="field-label" htmlFor="clip-name">클립 이름</label>
        <input className="text-input" id="clip-name" maxLength={160} value={name} onChange={event => setName(event.target.value)} autoFocus required />
        <div className="modal-actions">
          <button type="button" className="btn secondary" onClick={() => setRename(null)}>취소</button>
          <button className="btn primary" disabled={!name.trim()}>저장</button>
        </div>
      </form>
    </Modal>}

    {remove && <Modal title="클립을 삭제할까요?" onClose={() => setRemove(null)}>
      <p className="muted">“{remove.title}”의 편집 정보를 삭제합니다. 원본과 다른 클립은 유지됩니다.</p>
      <div className="modal-actions">
        <button className="btn secondary" onClick={() => setRemove(null)}>취소</button>
        <button className="btn danger" onClick={() => { if (!deleteClip(project.id, remove.id)) return; setRemove(null); notify('클립을 삭제했어요'); }}>클립 삭제</button>
      </div>
    </Modal>}
  </>;
}
