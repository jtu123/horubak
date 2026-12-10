import { useEffect, useId, useRef, useState } from 'react';
import type { KeyboardEvent, PointerEvent } from 'react';
import { formatTime } from '../lib';
import { keyboardTrim, trimBounds, trimRange } from '../trim-range';
import type { TrimEdge, TrimRange } from '../trim-range';
import type { Project } from '../types';
import { useWorkspace } from '../store';
import { previewMediaUrl } from '../video-metadata';
import { getSportsSample } from '../sports-samples';
import '../styles/editor-timeline-reference.css';

interface DragSession {
  pointerId: number;
  edge: TrimEdge;
  original: TrimRange;
  duration: number;
  initialX: number;
  width: number;
  span: number;
}

/** These are source frames, not rendered clips or inferred scene boundaries. */
function TimelineFrame({ url, seconds }: { url: string; seconds: number }) {
  const [ready, setReady] = useState(false);
  return <video key={url + ':' + seconds} src={url} muted playsInline preload="metadata" className={ready ? 'is-ready' : ''}
    onLoadedMetadata={event => {
      const video = event.currentTarget;
      video.currentTime = Math.max(0, Math.min(seconds, Math.max(0, video.duration - .1)));
    }}
    onSeeked={() => setReady(true)} onError={() => setReady(false)} />;
}

function TimelineFrames({ project, start, end, sourceVersion, blockedReason }: {
  project: Project; start: number; end: number; sourceVersion?: string; blockedReason?: string | null;
}) {
  const { videos, user } = useWorkspace();
  const url = blockedReason ? undefined : previewMediaUrl({ projectId: project.id, sourceUploaded: project.sourceUploaded,
    sourceVersion, localUrl: videos[project.id], sampleUrl: getSportsSample(project)?.videoUrl });
  return <div className="reference-source-filmstrip" aria-hidden="true">
    {Array.from({ length: 8 }, (_, index) => {
      const seconds = start + (end - start) * (index + .5) / 8;
      return <span key={index}>{url && <TimelineFrame key={`${user?.id ?? ''}:${url}:${seconds}`} url={url} seconds={seconds} />}</span>;
    })}
  </div>;
}

export function ClipTimeline({ range, duration, title, time, onSeek, onCommit, project, sourceVersion, blockedReason, subtitle }: {
  range: TrimRange;
  duration: number;
  title: string;
  time: number;
  onSeek: (seconds: number) => void;
  onCommit: (range: TrimRange) => void;
  project?: Project;
  sourceVersion?: string;
  blockedReason?: string | null;
  subtitle?: string;
}) {
  const track = useRef<HTMLDivElement>(null);
  const session = useRef<DragSession | null>(null);
  const [draft, setDraft] = useState<TrimRange | null>(null);
  const help = useId();
  const shown = draft ?? range;
  const bounds = { start: trimBounds(range, 'start', duration), end: trimBounds(range, 'end', duration) };
  const windowStart = Math.max(0, range.start - 20);
  const windowEnd = Math.max(windowStart + 1, Math.min(duration || range.end + 20, range.end + 20));
  const span = windowEnd - windowStart;
  const position = (seconds: number) => Math.max(0, Math.min(100, (seconds - windowStart) / span * 100));
  useEffect(() => {
    session.current = null;
    setDraft(null);
  }, [range.start, range.end, duration]);

  const cancel = () => { session.current = null; setDraft(null); };
  const begin = (event: PointerEvent<HTMLDivElement>, edge: TrimEdge) => {
    if (!bounds[edge] || !event.isPrimary || event.button !== 0 || session.current) return;
    const trackBounds = track.current?.getBoundingClientRect();
    if (!trackBounds?.width) return;
    event.preventDefault(); event.stopPropagation();
    event.currentTarget.focus({ preventScroll: true });
    event.currentTarget.setPointerCapture(event.pointerId);
    session.current = { pointerId: event.pointerId, edge, original: { ...range }, duration, initialX: event.clientX, width: trackBounds.width, span };
    setDraft({ ...range });
    onSeek(range[edge]);
  };
  const draggedRange = (event: PointerEvent<HTMLDivElement>) => {
    const drag = session.current;
    if (!drag || event.pointerId !== drag.pointerId) return;
    return trimRange(drag.original, drag.edge, drag.original[drag.edge] + (event.clientX - drag.initialX) / drag.width * drag.span, drag.duration);
  };
  const move = (event: PointerEvent<HTMLDivElement>) => {
    const next = draggedRange(event);
    if (next) setDraft(next);
  };
  const finish = (event: PointerEvent<HTMLDivElement>) => {
    const drag = session.current;
    if (!drag || event.pointerId !== drag.pointerId) return;
    const next = draggedRange(event);
    const unchangedSource = drag.original.start === range.start && drag.original.end === range.end && drag.duration === duration;
    cancel();
    if (event.currentTarget.hasPointerCapture(event.pointerId)) event.currentTarget.releasePointerCapture(event.pointerId);
    // Persist once after release. Pointer moves only update the local visual draft.
    if (next && unchangedSource && (next.start !== range.start || next.end !== range.end)) onCommit(next);
  };
  const key = (event: KeyboardEvent<HTMLDivElement>, edge: TrimEdge) => {
    if (event.key === 'Escape' && session.current) { event.preventDefault(); const pointerId = session.current.pointerId; cancel(); if (event.currentTarget.hasPointerCapture(pointerId)) event.currentTarget.releasePointerCapture(pointerId); return; }
    if (!bounds[edge] || event.altKey || event.ctrlKey || event.metaKey || session.current) return;
    const next = keyboardTrim(range, edge, event.key, duration, event.shiftKey);
    if (!next) return;
    event.preventDefault();
    if (next.start !== range.start || next.end !== range.end) onCommit(next);
  };
  return <div className="reference-timeline-content">
    <div className="timeline-ruler">{Array.from({ length: 5 }, (_, index) => <span key={index}>{formatTime(windowStart + span * index / 4)}</span>)}</div>
    {subtitle?.trim() && <div className="reference-timeline-text-lane" aria-label="클립 자막 레이어"><div style={{ left: position(shown.start) + '%', width: Math.max(0, position(shown.end) - position(shown.start)) + '%' }}><span aria-hidden="true">T</span><span>{subtitle}</span></div></div>}
    <div ref={track} className={'v3-interval-track opus-trim-track' + (draft ? ' is-trimming' : '')}>
      {project && <TimelineFrames project={project} start={windowStart} end={windowEnd} sourceVersion={sourceVersion} blockedReason={blockedReason} />}
      <div className="v3-interval-selection" style={{ left: position(shown.start) + '%', width: Math.max(0, position(shown.end) - position(shown.start)) + '%' }}><span>{title}</span></div>
      <div className="v3-playhead" style={{ left: position(time) + '%' }} />
      <input type="range" aria-label="원본 영상 탐색" min={windowStart} max={windowEnd} step={.1} value={Math.min(windowEnd, Math.max(windowStart, time))} onChange={event => onSeek(Number(event.target.value))} />
      {(['start', 'end'] as const).map(edge => <div key={edge} role="slider" tabIndex={bounds[edge] ? 0 : -1} aria-label={edge === 'start' ? '클립 시작 구간 조절' : '클립 종료 구간 조절'} aria-orientation="horizontal" aria-disabled={!bounds[edge]} aria-valuemin={bounds[edge]?.min ?? shown[edge]} aria-valuemax={bounds[edge]?.max ?? shown[edge]} aria-invalid={!!bounds[edge] && (shown[edge] < bounds[edge]!.min || shown[edge] > bounds[edge]!.max)} aria-valuenow={shown[edge]} aria-valuetext={formatTime(shown[edge]) + ' (' + shown[edge] + '초)'} aria-describedby={help} className={'opus-trim-handle trim-' + edge} style={{ left: position(shown[edge]) + '%' }} onPointerDown={event => begin(event, edge)} onPointerMove={move} onPointerUp={finish} onPointerCancel={cancel} onLostPointerCapture={cancel} onKeyDown={event => key(event, edge)}><span aria-hidden="true" /></div>)}
    </div>
    <span id={help} className="sr-only">원본 범위 안에서 30~60초 길이로 구간을 조절합니다. 방향키는 1초, Shift와 방향키는 10초, Home과 End는 조절 가능한 양 끝으로 이동합니다. Escape는 드래그를 취소합니다.</span>
  </div>;
}
