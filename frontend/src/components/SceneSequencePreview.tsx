import { useEffect, useState } from 'react';
import { SkipBack, SkipForward } from 'lucide-react';
import { formatTime } from '../lib';
import { sameStoredSource, type FullSource } from '../full-tracking-model';
import { usePlaybackTranscript, type PlaybackTranscriptSource } from '../services/usePlaybackTranscript';
import { transcriptPreview } from '../transcript-words';
import type { Clip, Project } from '../types';
import { Modal } from './Modal';
import { VideoPreview } from './VideoPreview';

/** 합본 연속 미리보기에 넣을 수 있는 장면: 구간이 원본 안에 있는 클립만. */
export function playableScenes(clips: Array<Clip | undefined>, duration: number): Clip[] {
  return clips.filter((clip): clip is Clip => !!clip && [clip.edit.start, clip.edit.end, duration].every(Number.isFinite)
    && clip.edit.start >= 0 && clip.edit.end > clip.edit.start && clip.edit.end <= duration);
}

/** 합본에 담긴 장면들을 저장된 순서대로 이어서 재생한다. MP4를 만들지 않고 원본에서 바로 재생한다. */
export function SceneSequencePreview({ project, scenes, source, transcript, onClose }: {
  project: Project; scenes: Clip[]; source: FullSource; transcript: PlaybackTranscriptSource; onClose: () => void;
}) {
  const [index, setIndex] = useState(0);
  const [time, setTime] = useState(scenes[0]?.edit.start ?? 0);
  const [playing, setPlaying] = useState(false);
  const scene = scenes[Math.min(index, scenes.length - 1)];
  const sameSource = !transcript.job || sameStoredSource(transcript.job.source, source);
  const captionRange = (clip?: Clip) => sameSource && clip?.edit.subtitleVisible ? clip.edit : undefined;
  const playback = usePlaybackTranscript(captionRange(scene), transcript, {
    clipId: scene?.id ?? '', next: captionRange(scenes[index + 1]),
  });
  const go = (next: number, play: boolean) => {
    const target = scenes[next];
    if (!target) return;
    setIndex(next); setTime(target.edit.start); setPlaying(play);
  };
  const onClipEnd = () => {
    if (index + 1 < scenes.length) go(index + 1, true);
    else if (scene) { setPlaying(false); setTime(scene.edit.end); }
  };
  useEffect(() => { if (!scenes.length) onClose(); }, [scenes.length, onClose]);
  if (!scene) return null;
  const inRange = time >= scene.edit.start && time < scene.edit.end;
  const caption = inRange && !playback.pending
    ? transcriptPreview(scene.edit, sameSource ? playback.items : [], time, !!transcript.job || playback.items.length > 0)
    : { edit: { ...scene.edit, subtitle: '' }, words: undefined };
  const finished = !playing && index === scenes.length - 1 && time >= scene.edit.end;
  const total = scenes.reduce((sum, clip) => sum + clip.edit.end - clip.edit.start, 0);
  const before = scenes.slice(0, index).reduce((sum, clip) => sum + clip.edit.end - clip.edit.start, 0);
  const elapsed = before + Math.min(Math.max(time - scene.edit.start, 0), scene.edit.end - scene.edit.start);
  return <Modal title="이어서 미리보기" onClose={onClose}>
    <VideoPreview project={project} edit={caption.edit} words={caption.words} time={time} playing={playing} onTime={setTime} onPlaying={setPlaying}
      sequence={{ clipId: scene.id, onEnd: onClipEnd, waitingForCaptions: playback.pending, nextCaptionChange: caption.nextChange }}
      sourceVersion={source.uploadId} />
    {scene.edit.subtitleVisible && (!sameSource || playback.error) && <p role="alert" className="field-error">
      {sameSource ? playback.error : '원본이 바뀌어 이 장면의 자막을 표시할 수 없어요.'}</p>}
    {playback.retry && <button type="button" className="btn secondary" onClick={playback.retry}>자막 다시 불러오기</button>}
    <h3 className="scene-selection-preview-title">{index + 1}/{scenes.length} · {scene.title}</h3>
    <p className="muted" role="status">합본 {formatTime(elapsed)} / {formatTime(total)} · 원본 {formatTime(scene.edit.start)} — {formatTime(scene.edit.end)}
      {playback.pending && ' · 자막을 불러오는 중이에요.'}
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
