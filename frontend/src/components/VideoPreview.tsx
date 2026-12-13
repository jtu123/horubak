import { useEffect, useLayoutEffect, useRef, useState, type CSSProperties } from 'react';
import { createPortal, flushSync } from 'react-dom';
import { FileVideo, Link2, Maximize2, Pause, Play, RotateCcw, Volume2, VolumeX } from 'lucide-react';
import { Poster } from './Poster';
import { SubtitleText } from './SubtitleText';
import { formatTime, validateVideo } from '../lib';
import { useWorkspace } from '../store';
import type { EditState, Project, TranscriptWord } from '../types';
import { getOutputProfile } from '../output-profile';
import { getSportsSample } from '../sports-samples';
import { clipPlaybackStart, previewMediaUrl, readVideoDuration, useVideoProbe } from '../video-metadata';
import { cropFrameAt, cropFrameIndex, cropVideoStyle } from '../auto-crop';
import type { CropPlan } from '../auto-crop';
import { observePresentedFrames } from '../presented-video-frames';
import '../styles/output-profile.css';
import '../styles/information.css';
import { informationFrame } from '../information-layout';
import type { InformationAnalysis } from '../information-layout';
import { InformationCanvas } from './InformationCanvas';

const sampleVideos = new Map<string, Promise<Blob>>();
const SEEK_TOLERANCE_SECONDS = .35;

function loadSampleVideo(source: string): Promise<Blob> {
  const existing = sampleVideos.get(source);
  if (existing) return existing;

  // The hosted site serves whole files. A local media URL allows seeking
  // throughout the sample without depending on HTTP byte ranges.
  const request = fetch(source).then(response => {
    if (!response.ok) throw new Error('Sample video could not be loaded.');
    return response.blob();
  }).catch(error => {
    sampleVideos.delete(source);
    throw error;
  });
  sampleVideos.set(source, request);
  return request;
}

export function SourceReconnect({ project }: { project: Project }) {
  const input = useRef<HTMLInputElement>(null);
  const probe = useVideoProbe(project.id);
  const { replaceVideoSource, videos, notify } = useWorkspace();
  if (project.source === 'sample' || project.sourceUploaded) return null;
  const reconnect = async (file: File) => {
    const signal = probe.start();
    const invalid = validateVideo(file);
    if (invalid) { notify('영상을 확인해 주세요', invalid, 'error'); return; }
    try {
      const duration = await readVideoDuration(file, signal);
      if (!signal.aborted && replaceVideoSource(project.id, file, duration)) {
        notify('원본을 연결했어요', '기존 편집 구간이 새 길이에 맞는지 확인해 주세요.');
      }
    } catch (error) {
      if (!signal.aborted) notify('원본을 연결하지 못했어요', error instanceof Error ? error.message : '다시 시도해 주세요.', 'error');
    }
  };
  return <div className="v3-source-reconnect"><button className="btn secondary" onClick={() => input.current?.click()}><Link2 size={15} />{videos[project.id] ? '원본 교체' : '원본 다시 연결'}</button><span>편집 구간과 스타일은 유지됩니다.</span><input ref={input} type="file" className="sr-only" accept="video/mp4,video/quicktime,.mp4,.mov" aria-label="원본 다시 연결" onChange={event => {
    const file = event.target.files?.[0];
    event.target.value = '';
    if (file) void reconnect(file);
  }} /></div>;
}

export function VideoPreview({ project, edit, time, playing, onTime, onPlaying, sequence, sourceVersion, words, cropPlan, cropIssue, informationAnalysis, controlsTarget }: {
  project: Project; edit: EditState; time: number; playing: boolean;
  onTime: (time: number) => void; onPlaying: (playing: boolean) => void; sourceVersion?: string; words?: TranscriptWord[];
  /** A sequence owns the next seek. Single previews rewind the current clip. */
  sequence?: { clipId: string; onEnd: () => void; waitingForCaptions: boolean; nextCaptionChange?: number };
  cropPlan?: CropPlan | null; cropIssue?: string | null; informationAnalysis?: InformationAnalysis | null;
  controlsTarget?: HTMLElement | null;
}) {
  const { videos } = useWorkspace();
  const video = useRef<HTMLVideoElement>(null);
  const frame = useRef<HTMLDivElement>(null);
  const [error, setError] = useState(false);
  const [muted, setMuted] = useState(false);
  const [sampleMedia, setSampleMedia] = useState<{ source: string; url: string | null }>();
  const previousEditKey = useRef<string | undefined>(undefined);
  const match = getSportsSample(project);
  const sampleSource = match?.videoUrl;
  const loadedSample = sampleMedia?.source === sampleSource ? sampleMedia : undefined;
  const uploadedSource = !!(project.sourceUploaded || sourceVersion);
  const url = previewMediaUrl({ projectId: project.id, sourceUploaded: project.sourceUploaded, sourceVersion, localUrl: videos[project.id], sampleUrl: loadedSample?.url });
  const stillSample = project.source === 'sample' && !match && !url;
  const canMute = !!url && !match;
  const mediaError = error || loadedSample?.url === null;
  const profile = getOutputProfile(edit.aspectRatio);
  const informationMode = edit.layout === 'material' || edit.layout === 'split';
  const usableInformation = informationMode && edit.aspectRatio === '9:16' && informationAnalysis
    && informationAnalysis.id === edit.informationAnalysisId && informationAnalysis.sourceUploadId === sourceVersion
    && informationAnalysis.startSeconds === edit.start && informationAnalysis.endSeconds === edit.end ? informationAnalysis : null;
  const pendingLayout = informationMode && !usableInformation;
  const informationReason = usableInformation && informationMode ? informationFrame(usableInformation, edit.layout as 'material' | 'split', time).reason : '';
  const previewLayout = edit.autoCrop ? 'full' : edit.layout === 'speaker' ? 'speaker' : 'full';
  const automatic = !!edit.autoCrop && !informationMode;
  const finishClip = (node: HTMLVideoElement) => {
    node.pause();
    if (sequence) { sequence.onEnd(); return; }
    onPlaying(false);
    node.currentTime = edit.start;
    onTime(edit.start);
  };
  // Keep the pause control active while waiting so a late response cannot undo a user pause.
  const playMedia = playing && !sequence?.waitingForCaptions;
  const playback = { onTime, finishClip, playing: playMedia, start: edit.start, end: edit.end, automatic, cropPlan, sequence };
  const callbacks = useRef(playback);
  callbacks.current = playback;
  const presented = useRef<{ url: string; time: number; clipId?: string } | null>(null);
  useEffect(() => {
    const node = video.current;
    if (!node || !url) return;
    return observePresentedFrames(node, mediaTime => {
      const state = callbacks.current;
      if (state.sequence) {
        if (!state.playing || node.seeking) return;
        if (mediaTime >= state.end && node.currentTime >= state.end) { state.finishClip(node); return; }
        if (mediaTime < state.start || mediaTime >= state.end || Math.abs(mediaTime - node.currentTime) > SEEK_TOLERANCE_SECONDS) return;
        presented.current = { url, time: mediaTime, clipId: state.sequence.clipId };
        // Commit only cue/word changes before this frame is painted. Short cues may fit between timeupdates.
        if (state.sequence.nextCaptionChange !== undefined && mediaTime >= state.sequence.nextCaptionChange) {
          flushSync(() => state.onTime(mediaTime));
        }
        return;
      }
      presented.current = { url, time: mediaTime };
      if (!state.automatic || !state.cropPlan) return;
      Object.assign(node.style, cropVideoStyle(cropFrameAt(state.cropPlan, mediaTime)));
      node.dataset.cropFrame = String(cropFrameIndex(state.cropPlan, mediaTime));
      if (mediaTime >= state.end && state.playing) state.finishClip(node);
      else state.onTime(mediaTime);
    }) ?? undefined;
  }, [url]);
  const currentPresented = presented.current;
  const frameTime = currentPresented && currentPresented.url === url ? currentPresented.time : time;
  let previewVideoStyle: CSSProperties = { objectPosition: edit.cropX + '% ' + edit.cropY + '%' };
  if (automatic) {
    previewVideoStyle = { objectFit: 'contain' };
    if (cropPlan) previewVideoStyle = cropVideoStyle(cropFrameAt(cropPlan, frameTime));
  }
  const invalidBounds = ![edit.start, edit.end, project.duration].every(Number.isFinite) || edit.start < 0 || edit.end <= edit.start || edit.end > project.duration;
  const editKey = JSON.stringify([edit.start, edit.end, edit.aspectRatio, edit.cropX, edit.cropY, edit.scale, edit.layout, edit.subtitleVisible, edit.subtitleSize, edit.subtitleColor, edit.subtitlePosition, edit.subtitleBold, edit.autoCrop]);
  useEffect(() => {
    const startedAt = performance.now();
    const changed = previousEditKey.current ? 'edit-change' : 'initial';
    previousEditKey.current = editKey;
    const frame = window.requestAnimationFrame(() => {
      console.info('preview.performance', JSON.stringify({ projectId: project.id, phase: changed, responseMs: Math.round(performance.now() - startedAt), cachedMedia: !!loadedSample?.url }));
    });
    return () => window.cancelAnimationFrame(frame);
  }, [editKey, project.id, loadedSample?.url]);
  const togglePlayback = () => {
    if (playing) { onPlaying(false); return; }
    const node = video.current;
    const position = clipPlaybackStart(time, edit);
    const mediaTime = node ? clipPlaybackStart(node.currentTime, edit) : position;
    if (node && (mediaTime !== node.currentTime || position !== time)) node.currentTime = position;
    if (position !== time) onTime(position);
    onPlaying(true);
  };
  useEffect(() => {
    if (!sampleSource) return;
    let active = true;
    let objectUrl: string | undefined;
    void loadSampleVideo(sampleSource).then(blob => {
      if (!active) return;
      objectUrl = URL.createObjectURL(blob);
      setSampleMedia({ source: sampleSource, url: objectUrl });
    }, () => {
      if (active) setSampleMedia({ source: sampleSource, url: null });
    });
    return () => {
      active = false;
      if (objectUrl) URL.revokeObjectURL(objectUrl);
    };
  }, [sampleSource]);
  const sequenceBoundary = !!sequence && (time === edit.start || time === edit.end);
  useLayoutEffect(() => {
    const node = video.current;
    // Commit the new scene position before queued media events can publish the old one.
    if (sequenceBoundary) presented.current = null;
    if (node && Math.abs(node.currentTime - time) > (sequenceBoundary ? .001 : SEEK_TOLERANCE_SECONDS)) node.currentTime = time;
  }, [time, url, sequenceBoundary, sequence?.clipId]);
  useEffect(() => {
    const node = video.current;
    if (!node) return;
    if (!playMedia) { node.pause(); return; }
    let active = true;
    void node.play().catch(() => { if (active) { onPlaying(false); setError(true); } });
    return () => { active = false; };
  }, [playMedia, url, onPlaying, sequence?.clipId]);
  useEffect(() => {
    if (!stillSample || !playing) return;
    const timer = window.setInterval(() => onTime(time + .2 >= edit.end ? edit.start : time + .2), 200);
    return () => window.clearInterval(timer);
  }, [stillSample, playing, time, edit.start, edit.end, onTime]);
  useEffect(() => { setError(false); }, [url]);
  useEffect(() => { if (invalidBounds) onPlaying(false); }, [invalidBounds, onPlaying]);
  const playbackControls = <div className="player-controls"><button className="icon-button" aria-label="구간 처음으로" onClick={() => { onTime(edit.start); if (video.current) video.current.currentTime = edit.start; }}><RotateCcw size={16} /></button><button className="play-button" aria-label={playing ? '일시 정지' : '미리보기 재생'} disabled={(!url && !stillSample) || mediaError || invalidBounds} onClick={togglePlayback}>{playing ? <Pause size={17} fill="currentColor" /> : <Play size={17} fill="currentColor" />}</button><span className="player-time">{formatTime(Math.max(0, time - edit.start))}<span> / {formatTime(Math.max(0, edit.end - edit.start))}</span></span><button className="icon-button" disabled={!canMute} aria-label={match ? '무음 경기 영상' : muted ? '음소거 해제' : '음소거'} aria-pressed={!!match || muted} onClick={() => setMuted(value => !value)}>{match || muted ? <VolumeX size={16} /> : <Volume2 size={16} />}</button><button className="icon-button" aria-label="미리보기 전체 화면" onClick={() => { if (document.fullscreenElement) void document.exitFullscreen(); else void frame.current?.requestFullscreen().catch(() => {}); }}><Maximize2 size={16} /></button></div>;
  return <div className="preview-player">
    <div className="preview-stage"><div className={'portrait-frame output-frame layout-' + previewLayout + (previewLayout === 'full' ? ' full-frame' : '') + (usableInformation ? ' layout-information' : '')} data-aspect-ratio={profile.ratio} style={{ width: 'min(100%, calc(var(--output-frame-height) * ' + profile.width / profile.height + '))', height: 'auto', maxHeight: 'none', aspectRatio: profile.cssRatio }} ref={frame}>
      <div className={'preview-source' + (usableInformation ? ' information-source' : '')} style={automatic ? undefined : { transform: 'scale(' + edit.scale + ')', transformOrigin: edit.cropX + '% ' + edit.cropY + '%' }}>
        {url ? <video key={url} ref={video} src={url} poster={match && (match.candidateThumbnails?.[edit.candidateId] ?? match.thumbnail)} muted={!!match || muted} playsInline preload="metadata" style={previewVideoStyle} onLoadedMetadata={event => {
          const duration = event.currentTarget.duration;
          const start = Math.min(Math.max(0, edit.start), Math.max(0, duration));
          event.currentTarget.currentTime = Math.min(Math.max(start, time), Math.max(start, duration - .05));
        }} onSeeking={() => { if (sequence) presented.current = null; }} onTimeUpdate={event => {
          const value = event.currentTarget.currentTime;
          if (sequence?.waitingForCaptions || (sequence && !playing && time === edit.end)) return;
          if (value >= edit.end && playMedia) finishClip(event.currentTarget);
          else if (!automatic || !cropPlan) {
            const last = presented.current;
            const useFrame = sequence && playMedia && !event.currentTarget.seeking && last?.url === url
              && last?.clipId === sequence.clipId && Math.abs(last.time - value) < SEEK_TOLERANCE_SECONDS;
            onTime(useFrame ? last.time : value);
          }
        }} onEnded={event => {
          if (playMedia && event.currentTarget.ended) finishClip(event.currentTarget);
        }} onError={() => { setError(true); onPlaying(false); }} /> : match || stillSample ? <div className="sample-visual" style={stillSample ? { transform: 'translate(' + (50 - edit.cropX) * .5 + '%, ' + (50 - edit.cropY) * .5 + '%)' } : undefined}><Poster project={project} candidateId={edit.candidateId} vertical /></div> : <div className="no-video"><FileVideo size={32} /><b>원본을 연결해 주세요</b><p>이 브라우저에서 영상을 재생합니다.</p></div>}
      </div>
      {usableInformation && informationMode && <InformationCanvas video={video} analysis={usableInformation} layout={edit.layout as 'material' | 'split'} subtitles={edit.subtitleVisible} time={time} />}
      <span className="preview-watermark">{automatic && cropPlan ? '자동 구도 미리보기' : match ? '경기 샘플' : stillSample ? '샘플 이미지' : '원본 미리보기'}</span>
     {edit.subtitleVisible && edit.subtitle && (
  <div
    className={
      'subtitle-overlay subtitle-' +
      edit.subtitlePosition
    }
    style={{
      fontSize: usableInformation ? edit.subtitleSize / 10.8 + 'cqw' : edit.subtitleSize + 'px',
      color: edit.subtitleColor,
      fontWeight: edit.subtitleBold
        ? 700
        : 400,
    }}
  >
    <span>
      <SubtitleText edit={edit} words={words} time={time} />
    </span>
  </div>
)}
      {edit.showSafeArea && <div className="preview-safe-area" aria-label="일반 안전영역 가이드"><span>일반 안전영역</span></div>}
      {stillSample && <span className="sample-frame-tag">이미지·구간 조작 예시</span>}
      {match && !url && !mediaError && <span className="sample-frame-tag" role="status">경기 영상 불러오는 중…</span>}
      {mediaError && <div className="video-error" role="alert">영상을 재생할 수 없어요.<br />{match ? '페이지를 새로고침해 주세요.' : uploadedSource ? '로그인 상태와 영상 형식을 확인해 주세요.' : 'H.264/AAC MP4로 다시 연결해 주세요.'}</div>}
    </div><span className="aspect-label">{profile.ratio} · 자막·구도 미리보기</span></div>
    {automatic && cropIssue && <p className="settings-note" role="status">{cropIssue} 원본 전체를 표시하고 있습니다.</p>}
    {informationReason && <p className="settings-note" role="status">{informationReason}</p>}
    {pendingLayout && <p className="settings-note" role="status">저장된 자료·분할 화면 설정은 유지됩니다. 구성 준비 중으로 원본 전체로 미리보기합니다.</p>}
    {controlsTarget ? createPortal(playbackControls, controlsTarget) : playbackControls}
  </div>;
}
