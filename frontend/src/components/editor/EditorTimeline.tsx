import { Check, ChevronDown, ChevronUp, Info } from 'lucide-react';
import { formatTime } from '../../lib';
import type { Clip, EditState, Project } from '../../types';
import { ClipTimeline } from '../ClipTimeline';

/**
 * 편집 화면 가운데 아래: 재생 도구가 들어갈 자리, 끌어서 바꾸는 타임라인, 시작·종료 초 입력.
 * 구간을 바꾸면 이전 맥락 보정은 더 이상 맞지 않으므로 contextApplied를 false로 되돌린다.
 */
export function EditorTimeline({ project, clip, edit, historyKey, collapsed, onCollapsed, controlsRef, sourceVersion, blockedReason, time, rangeIssue, onSeek, commit }: {
  project: Project;
  clip: Clip;
  edit: EditState;
  /** 클립이 바뀌면 타임라인을 새로 만든다(끌기 중이던 상태를 버림). */
  historyKey: string;
  collapsed: boolean;
  onCollapsed: (update: (value: boolean) => boolean) => void;
  /** 미리보기의 재생 도구를 이 자리에 그린다. */
  controlsRef: (element: HTMLDivElement | null) => void;
  sourceVersion?: string;
  blockedReason: string | null;
  time: number;
  rangeIssue?: string | null;
  onSeek: (value: number) => void;
  commit: (patch: Partial<EditState>) => boolean;
}) {
  return <section className="timeline editor-panel v3-timeline" data-collapsed={collapsed} aria-label="클립 구간 편집">
    <div className="timeline-heading">
      <button type="button" className="icon-button reference-timeline-collapse" aria-label={collapsed ? '타임라인 펼치기' : '타임라인 접기'}
        aria-expanded={!collapsed} aria-controls="editor-timeline-track" onClick={() => onCollapsed(value => !value)}>
        {collapsed ? <ChevronUp size={16} /> : <ChevronDown size={16} />}
      </button>
      <h2 className="sr-only">타임라인 <small>원본 기준</small></h2>
      <div className="reference-playback-controls" ref={controlsRef} />
      <span className="reference-timeline-range">
        {formatTime(edit.start)} — {formatTime(edit.end)}
        <b>{Math.max(0, edit.end - edit.start).toLocaleString('ko-KR', { maximumFractionDigits: 1 })}초</b>
      </span>
    </div>
    <div id="editor-timeline-track" className="reference-timeline-track">
      <ClipTimeline key={historyKey} project={project} sourceVersion={sourceVersion} blockedReason={blockedReason}
        subtitle={edit.subtitleVisible ? edit.subtitle : undefined} range={edit} duration={project.duration} title={clip.title} time={time}
        onSeek={onSeek} onCommit={next => { if (commit({ ...next, contextApplied: false })) onSeek(next.start); }} />
    </div>
    <div className="range-inputs" hidden={collapsed}>
      <label>시작
        <input aria-label="클립 시작 초" type="number" min={0} max={Math.max(0, edit.end - 30)} value={edit.start} step={1}
          onChange={event => { const start = Number(event.target.value); commit({ start, contextApplied: false }); onSeek(start); }} />
        <span>초</span>
      </label>
      <span>—</span>
      <label>종료
        <input aria-label="클립 종료 초" type="number" min={edit.start + 30} max={project.duration} value={edit.end} step={1}
          onChange={event => commit({ end: Number(event.target.value), contextApplied: false })} />
        <span>초</span>
      </label>
      <span className={'range-validation' + (rangeIssue ? ' invalid' : '')}>
        {rangeIssue ? <><Info size={13} />{rangeIssue}</> : <><Check size={13} />30~60초 구간</>}
      </span>
    </div>
  </section>;
}
