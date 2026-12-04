import { useState } from 'react';
import { Film } from 'lucide-react';
import { Poster } from './Poster';
import { useWorkspace } from '../store';
import { previewMediaUrl } from '../video-metadata';
import type { Project } from '../types';

/** Reuses the source already authorized by the workspace, without a separate thumbnail service. */
export function SourcePoster({ project, candidateId, start = 0, sourceVersion, blockedReason }: { project: Project; candidateId?: string; start?: number; sourceVersion?: string; blockedReason?: string | null }) {
  const { videos, user } = useWorkspace();
  const [readySource, setReadySource] = useState('');
  const url = blockedReason ? undefined : previewMediaUrl({ projectId: project.id, sourceUploaded: project.sourceUploaded, sourceVersion, localUrl: videos[project.id] });
  const identity = `${user?.id ?? ''}:${url ?? ''}:${start}`;
  if (project.source === 'sample' && !blockedReason) return <Poster project={project} candidateId={candidateId} />;
  return <div className="opus-source-poster" aria-hidden="true">
    <span className="opus-source-placeholder" title={blockedReason ?? undefined}><Film size={24} /><small>{blockedReason ? '원본 버전 확인 필요' : url ? '원본 미리보기' : '원본 연결 필요'}</small></span>
    {url && <video key={identity} src={url} muted playsInline preload="metadata" className={readySource === identity ? 'is-ready' : ''}
      onLoadedMetadata={event => { const video = event.currentTarget; video.currentTime = Math.max(0, Math.min(start + .1, Math.max(0, video.duration - .1))); }}
      onLoadedData={() => setReadySource(identity)} onError={() => setReadySource('')} />}
  </div>;
}
