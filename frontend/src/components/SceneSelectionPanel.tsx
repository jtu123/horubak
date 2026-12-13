import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { ArrowDown, ArrowUp, Download, Eye, Film, Layers3, Pencil, PlayCircle, X } from 'lucide-react';
import { sceneSelectionIssue } from '../scene-selection';
import { formatTime } from '../lib';
import { getProjectClips } from '../workspace-model';
import type { FullSource } from '../full-tracking-model';
import type { AspectRatio, Candidate, Clip, Project } from '../types';
import { Modal } from './Modal';
import { VideoPreview } from './VideoPreview';
import { CandidateEvidence } from './CandidateEvidence';
import { SceneSequencePreview, playableScenes } from './SceneSequencePreview';
import './scene-workflow.css';
import type { useAssemblyRender } from '../services/useAssemblyRender';

export function SceneSelectionPanel({ project, source, pendingSave, saveError, onChange, onClear, onEdit, onExport, assembly }: {
  project: Project; source: FullSource | null; pendingSave: boolean; saveError: string;
  onChange: (clipIds: string[]) => boolean; onClear: () => boolean; onEdit: (clip: Clip) => void; onExport: () => void;
  assembly?: ReturnType<typeof useAssemblyRender>;
}) {
  const root = useRef<HTMLElement>(null);
  const pendingFocus = useRef<string | null | undefined>(undefined);
  const [previewId, setPreviewId] = useState<string | null>(null);
  const [evidenceMode, setEvidenceMode] = useState(false);
  const [time, setTime] = useState(0);
  const [playing, setPlaying] = useState(false);
  const [sequenceOpen, setSequenceOpen] = useState(false);
  const onTime = useCallback((value: number) => setTime(value), []);
  const onPlaying = useCallback((value: boolean) => setPlaying(value), []);
  const selection = project.sceneSelection;
  const order = Array.isArray(selection?.clipIds) ? selection.clipIds.filter(id => typeof id === 'string').slice(0, 20) : [];
  const orderKey = JSON.stringify(order);
  const clips = getProjectClips(project);
  const rows = order.map(id => ({ id, clip: clips.find(clip => clip.id === id) }));
  const issue = selection ? sceneSelectionIssue(project, source) : null;
  const blocked = !!issue || !source;
  const preview = previewId ? clips.find(clip => clip.id === previewId) : undefined;
  const candidate: Candidate | null = preview?.recommendationCandidate && preview.recommendationRef
    ? { ...preview.recommendationCandidate, recommendationRef: preview.recommendationRef } : null;
  const invalidEvidence = candidate?.evidence?.some(item => !Number.isFinite(item.start) || !Number.isFinite(item.end)
    || item.start < 0 || item.end > project.duration || item.end <= item.start) ?? false;
  const total = rows.reduce((sum, row) => sum + (row.clip ? row.clip.edit.end - row.clip.edit.start : 0), 0);
  const sequence = playableScenes(rows.map(row => row.clip), project.duration);
  const sequenceBlocked = blocked ? (issue ?? '서버 원본을 확인한 뒤 미리 볼 수 있어요.') : !sequence.length ? '재생할 수 있는 장면이 없어요.' : '';
  const closeSequence = useCallback(() => setSequenceOpen(false), []);
  useEffect(() => { setPreviewId(null); setPlaying(false); setEvidenceMode(false); setSequenceOpen(false); },
    [project.id, source?.uploadId, source?.generation, source?.checksum]);
  useLayoutEffect(() => {
    const id = pendingFocus.current;
    if (id === undefined) return;
    pendingFocus.current = undefined;
    const buttons = Array.from(root.current?.querySelectorAll<HTMLButtonElement>('button[data-scene-id]') ?? []);
    const targets = buttons.filter(button => button.dataset.sceneId === id && !button.disabled);
    (targets.find(button => button.dataset.sceneMove) ?? targets[0] ?? root.current)?.focus();
  }, [orderKey]);
  const saveOrder = (next: string[], focusId: string | null) => {
    pendingFocus.current = focusId;
    if (!(next.length ? onChange(next) : onClear())) pendingFocus.current = undefined;
  };
  const move = (index: number, direction: -1 | 1) => {
    const target = index + direction;
    if (blocked || target < 0 || target >= order.length) return;
    const next = [...order];
    [next[index], next[target]] = [next[target], next[index]];
    saveOrder(next, order[index]);
  };
  const remove = (index: number) => {
    if (blocked) return;
    const next = order.filter((_, item) => item !== index);
    saveOrder(next, next[index] ?? next[index - 1] ?? null);
  };
  const inspect = (clip: Clip) => { setPreviewId(clip.id); setTime(clip.edit.start); setPlaying(false); setEvidenceMode(false); };
  return <section ref={root} tabIndex={-1} className="scene-selection-panel" aria-label="여러 장면 이어 붙이기">
    <div className="scene-workflow-heading"><div><h2><Layers3 size={17} />여러 장면 이어 붙이기 <span className="muted">{order.length}/20개</span></h2>
      <p className="muted">선택한 장면의 재생 순서를 정하세요.</p></div>
      <button type="button" className="text-link" disabled={!selection} onClick={() => saveOrder([], null)}>목록 비우기</button></div>
    {rows.length ? <ol className="scene-selection-list">{rows.map(({ id, clip }, index) => <li key={id} data-scene-clip-id={id}>
      <span className="scene-selection-index" aria-label={`${index + 1}번째 장면`}>{String(index + 1).padStart(2, '0')}</span>
      <div className="scene-selection-title"><h3>{clip?.title ?? '삭제된 클립'}</h3><p className="muted">{clip && Number.isFinite(clip.edit.start) && Number.isFinite(clip.edit.end)
        ? `${formatTime(clip.edit.start)} — ${formatTime(clip.edit.end)}` : '클립 구간을 확인해 주세요.'}</p></div>
      <div className="scene-selection-actions">
        <button type="button" className="icon-button" data-scene-id={id} data-scene-move="up" aria-label={(clip?.title ?? id) + ' 위로 이동'}
          disabled={blocked || index === 0} onClick={() => move(index, -1)}><ArrowUp size={15} /></button>
        <button type="button" className="icon-button" data-scene-id={id} data-scene-move="down" aria-label={(clip?.title ?? id) + ' 아래로 이동'}
          disabled={blocked || index === order.length - 1} onClick={() => move(index, 1)}><ArrowDown size={15} /></button>
        <button type="button" className="btn secondary" data-scene-id={id} aria-label={(clip?.title ?? id) + ' 원본 보기'} disabled={blocked || !clip} onClick={() => clip && inspect(clip)}><Eye size={14} />원본 보기</button>
        <button type="button" className="btn secondary" data-scene-id={id} aria-label={(clip?.title ?? id) + ' 편집'} disabled={!clip} onClick={() => clip && onEdit(clip)}><Pencil size={14} />편집</button>
        <button type="button" className="icon-button" data-scene-id={id} disabled={blocked} aria-label={(clip?.title ?? id) + ' 선택에서 제거'} onClick={() => remove(index)}><X size={15} /></button>
      </div>
    </li>)}</ol> : <p className="muted scene-selection-empty">선택한 장면이 없어요. 후보나 내 클립에서 장면을 선택해 주세요.</p>}
    {issue && <p className="field-error" role="alert">{issue}</p>}
    {!source && !issue && <p className="muted">서버 원본을 확인한 후 선택 순서를 저장할 수 있어요.</p>}
    {pendingSave && <p className="muted" role="status">변경 내용 저장 중…</p>}
    {saveError && <p className="field-error" role="alert">{saveError}</p>}
    <div className="scene-selection-footer">{rows.length > 0 && !issue && <span>총 {formatTime(total)}</span>}
      <button type="button" className="btn secondary" data-scene-export="sequence" disabled={!!sequenceBlocked} title={sequenceBlocked || undefined}
        onClick={() => setSequenceOpen(true)}><PlayCircle size={15} />이어서 미리보기</button>
      <details className="advanced-actions"><summary>고급</summary>
        <button type="button" className="btn secondary" data-scene-export="plan" disabled={!selection || blocked || pendingSave || !!saveError} onClick={onExport}><Download size={15} />합본 계획 받기</button>
        <p className="muted scene-selection-note">계획 받기는 JSON 파일입니다. 영상은 아래 [이어 붙인 영상 저장하기]로 받을 수 있어요.</p></details></div>
    <div className="scene-selection-footer">
      <label>화면 비율 <select aria-label="이어 붙인 영상 화면 비율" value={assembly?.aspectRatio ?? '9:16'} disabled={!assembly || assembly.rendering}
        onChange={event => assembly?.setAspectRatio(event.target.value as AspectRatio)}>
        <option value="9:16">9:16 · 세로</option><option value="16:9">16:9 · 가로</option><option value="1:1">1:1 · 정사각형</option><option value="4:5">4:5 · 세로 피드</option>
      </select></label>
      <button type="button" className="btn primary" data-scene-export="mp4" disabled={!assembly || !!assembly.issue || assembly.rendering || !selection || blocked || pendingSave || !!saveError}
        onClick={() => void assembly?.render()}><Film size={15} />{assembly?.rendering ? '이어 붙인 영상 만드는 중…' : '이어 붙인 영상 저장하기'}</button>
      {assembly?.rendering && <button type="button" className="btn secondary" onClick={assembly.cancel}>영상 만들기 취소</button>}
    </div>
    <p className="muted scene-selection-note" role="status">{assembly?.rendering ? assembly.progress || '영상 생성과 전송이 끝나면 MP4를 내려받아요.' : assembly?.issue ?? (!assembly ? '합본 출력 서버 연결 준비 중' : '모든 장면에 적용 · 개별 편집값은 유지')}</p>
    {assembly?.rendering && <p className="muted scene-selection-note">{assembly.background
      ? '이 화면을 떠나도 출력은 계속되며, 결과 화면의 출력 기록에서 받을 수 있어요.'
      : '다른 프로젝트를 포함해 저장 내용이 바뀌면 출력을 중단합니다. 저장 후 다시 시도해 주세요.'}</p>}
    {sequenceOpen && !sequenceBlocked && <SceneSequencePreview project={project} scenes={sequence} sourceVersion={source?.uploadId} onClose={closeSequence} />}
    {preview && <Modal title="선택 장면 살펴보기" onClose={() => { setPreviewId(null); setPlaying(false); }}>
      {issue ? <p className="field-error" role="alert">{issue}</p> : <VideoPreview project={project}
        edit={evidenceMode ? { ...preview.edit, start: 0, end: project.duration, subtitleVisible: false, layout: 'full',
          cropX: 50, cropY: 50, scale: 1, aspectRatio: source && source.width < source.height ? '9:16' : '16:9' } : preview.edit}
        time={time} playing={playing} onTime={onTime} onPlaying={onPlaying} sourceVersion={source?.uploadId} />}
      <h3 className="scene-selection-preview-title">{preview.title}</h3>
      <p className="muted">클립 원본 {formatTime(preview.edit.start)} — {formatTime(preview.edit.end)} · 현재 원본 {formatTime(time)}</p>
      {evidenceMode && <button type="button" className="text-link" disabled={blocked} onClick={() => {
        setEvidenceMode(false); setTime(preview.edit.start); setPlaying(false);
      }}>클립 구간으로 돌아가기</button>}
      {candidate && <><p className="muted">{candidate.reason}</p><CandidateEvidence candidate={candidate} disabled={blocked || invalidEvidence} onEvidence={item => {
        setEvidenceMode(true); setTime(item.start); setPlaying(false);
      }} />{invalidEvidence && <p className="field-error">저장한 근거의 원본 시각을 확인해 주세요.</p>}</>}
      <div className="modal-actions"><button type="button" className="btn secondary" onClick={() => { setPreviewId(null); setPlaying(false); }}>닫기</button>
        <button type="button" className="btn primary" onClick={() => onEdit(preview)}>편집 열기</button></div>
    </Modal>}
  </section>;
}
