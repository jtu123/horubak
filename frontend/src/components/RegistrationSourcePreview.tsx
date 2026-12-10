import { useEffect, useRef, useState } from 'react';
import { FileVideo, RefreshCw, Trash2 } from 'lucide-react';
import { formatSize, formatTime } from '../lib';

interface RegistrationSourcePreviewProps {
  file: File;
  disabled: boolean;
  onRemove: () => void;
  onReplace: () => void;
  onDurationChange: (duration: number | undefined) => void;
}

export function RegistrationSourcePreview({ file, disabled, onRemove, onReplace, onDurationChange }: RegistrationSourcePreviewProps) {
  const videoRef = useRef<HTMLVideoElement>(null);
  const durationCallback = useRef(onDurationChange);
  durationCallback.current = onDurationChange;
  const [duration, setDuration] = useState<number>();
  const [status, setStatus] = useState<'loading' | 'ready' | 'error'>('loading');

  useEffect(() => {
    if (disabled) videoRef.current?.pause();
  }, [disabled]);

  useEffect(() => {
    const video = videoRef.current;
    if (!video) return;
    const objectUrl = URL.createObjectURL(file);
    let active = true;
    setDuration(undefined);
    setStatus('loading');
    durationCallback.current(undefined);

    const fail = () => {
      if (!active) return;
      setDuration(undefined);
      setStatus('error');
      durationCallback.current(undefined);
    };
    const loaded = () => {
      if (!active) return;
      if (!Number.isFinite(video.duration) || video.duration <= 0) {
        fail();
        return;
      }
      setDuration(video.duration);
      setStatus('ready');
      durationCallback.current(video.duration);
    };
    video.addEventListener('loadedmetadata', loaded);
    video.addEventListener('error', fail);
    video.src = objectUrl;

    return () => {
      active = false;
      video.removeEventListener('loadedmetadata', loaded);
      video.removeEventListener('error', fail);
      video.pause();
      video.removeAttribute('src');
      video.load();
      URL.revokeObjectURL(objectUrl);
    };
  }, [file]);

  return <div className="reg-source-preview">
    <div className="reg-source-player" inert={disabled}>
      <video ref={videoRef} controls preload="metadata" playsInline aria-label="선택한 원본 영상 미리보기" />
    </div>
    <div className="reg-source-file">
      <FileVideo size={18} aria-hidden="true" />
      <div><b title={file.name}>{file.name}</b><small>{formatSize(file.size)}{duration !== undefined && <> · {formatTime(duration)}</>}</small></div>
      <div className="reg-source-actions">
        <button type="button" className="icon-button" disabled={disabled} onClick={onReplace} aria-label="원본 영상 교체"><RefreshCw size={16} aria-hidden="true" /></button>
        <button type="button" className="icon-button" disabled={disabled} onClick={onRemove} aria-label="선택한 파일 제거"><Trash2 size={16} aria-hidden="true" /></button>
      </div>
    </div>
    {status !== 'ready' && <p className="reg-source-status" role="status">{status === 'loading' ? '영상 길이 확인 중…' : '미리보기를 읽지 못했어요. 다른 MP4 또는 MOV 파일을 선택해 주세요.'}</p>}
  </div>;
}
