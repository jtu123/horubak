import { useCallback, useEffect, useRef, useState } from 'react';
import { SkipBack, SkipForward } from 'lucide-react';
import { formatTime } from '../lib';
import type { Clip, Project } from '../types';
import { Modal } from './Modal';
import { VideoPreview } from './VideoPreview';

/** 합본 연속 미리보기에 넣을 수 있는 장면: 구간이 원본 안에 있는 클립만. */
export function playableScenes(clips: Array<Clip | undefined>, duration: number): Clip[] {
  return clips.filter((clip): clip is Clip => !!clip && [clip.edit.start, clip.edit.end, duration].every(Number.isFinite)
    && clip.edit.start >= 0 && clip.edit.end > clip.edit.start && clip.edit.end <= duration);
}

/**
 * VideoPreview는 구간 끝에 닿으면 onPlaying(false)를 부른다. 그 직전 재생 위치가 구간 끝 근처면 "장면이 끝남",
 * 아니면 사용자가 멈춘 것으로 본다. 끝난 장면이 마지막이 아니면 다음 장면으로 넘어간다.
 */
export function sceneStep(index: number, count: number, lastTime: number, end: number): 'next' | 'done' | 'paused' {
  if (lastTime < end - 0.5) return 'paused';
  return index + 1 < count ? 'next' : 'done';
}

/** 합본에 담긴 장면들을 저장된 순서대로 이어서 재생한다. MP4를 만들지 않고 원본에서 바로 재생한다. */
export function SceneSequencePreview({ project, scenes, sourceVersion, onClose }: {
  project: Project; scenes: Clip[]; sourceVersion?: string; onClose: () => void;
}) {
  const [index, setIndex] = useState(0);
  const [time, setTime] = useState(scenes[0]?.edit.start ?? 0);
  const [playing, setPlaying] = useState(false);
  const [finished, setFinished] = useState(false);
  const lastTime = useRef(time);
  // 장면 끝에서 VideoPreview는 멈춘 뒤 이전 장면의 시작 시각을 알린다. 자동으로 넘어간 직후 그 한 번은 무시한다.
  const skipRewind = useRef(false);
  const scene = scenes[Math.min(index, scenes.length - 1)];
  const onTime = useCallback((value: number) => {
    if (skipRewind.current) { skipRewind.current = false; return; }
    lastTime.current = value; setTime(value);
  }, []);
  const go = useCallback((next: number, play: boolean) => {
    const target = scenes[next];
    if (!target) return;
    lastTime.current = target.edit.start;
    setIndex(next); setTime(target.edit.start); setPlaying(play); setFinished(false);
  }, [scenes]);
  const onPlaying = useCallback((value: boolean) => {
    if (value) { setFinished(false); setPlaying(true); return; }
    const step = scene ? sceneStep(index, scenes.length, lastTime.current, scene.edit.end) : 'paused';
    if (step === 'next') { go(index + 1, true); skipRewind.current = true; return; }
    setPlaying(false);
    if (step === 'done') setFinished(true);
  }, [go, index, scene, scenes.length]);
  useEffect(() => { if (!scenes.length) onClose(); }, [scenes.length, onClose]);
  if (!scene) return null;
  const total = scenes.reduce((sum, clip) => sum + clip.edit.end - clip.edit.start, 0);
  const before = scenes.slice(0, index).reduce((sum, clip) => sum + clip.edit.end - clip.edit.start, 0);
  const elapsed = before + Math.min(Math.max(time - scene.edit.start, 0), scene.edit.end - scene.edit.start);
  return <Modal title="합본 이어서 미리보기" onClose={onClose}>
    <VideoPreview project={project} edit={scene.edit} time={time} playing={playing} onTime={onTime} onPlaying={onPlaying} sourceVersion={sourceVersion} />
    <h3 className="scene-selection-preview-title">{index + 1}/{scenes.length} · {scene.title}</h3>
    <p className="muted" role="status">합본 {formatTime(elapsed)} / {formatTime(total)} · 원본 {formatTime(scene.edit.start)} — {formatTime(scene.edit.end)}
      {finished ? ' · 마지막 장면까지 재생했어요.' : ''}</p>
    <p className="muted">각 장면의 구도·자막 설정으로 원본에서 바로 이어 재생합니다. 실제 MP4의 장면 전환과 조금 다를 수 있어요.</p>
    <div className="modal-actions">
      <button type="button" className="btn secondary" disabled={index === 0} title={index === 0 ? '첫 번째 장면입니다.' : undefined}
        onClick={() => go(index - 1, playing)}><SkipBack size={14} />이전 장면</button>
      <button type="button" className="btn secondary" disabled={index + 1 >= scenes.length} title={index + 1 >= scenes.length ? '마지막 장면입니다.' : undefined}
        onClick={() => go(index + 1, playing)}><SkipForward size={14} />다음 장면</button>
      {finished && <button type="button" className="btn secondary" onClick={() => go(0, true)}>처음부터 다시</button>}
      <button type="button" className="btn primary" onClick={onClose}>닫기</button>
    </div>
  </Modal>;
}
