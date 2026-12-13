import { useEffect, useId, useRef, useState } from 'react';
import type { RefObject } from 'react';
import { Link } from 'react-router-dom';
import { ArrowUpRight, ChevronDown, Download, FileJson, FileText } from 'lucide-react';
import type { Clip, Project } from '../types';
import { useClipExports } from '../services/useClipExports';
import type { ProjectTranscriptState } from '../services/useProjectTranscript';
import type { AutoCropState } from '../services/useAutoCrop';
import type { useMediaConfig } from '../services/useMediaConfig';
import { SourcePoster } from './SourcePoster';
import { ExportProgressDialog } from './ExportProgressDialog';
import '../styles/export-menu.css';

function ExportSourcePreview({ project, clip, time, sourceVersion, blocked }: {
  project: Project; clip: Clip; time: number; sourceVersion?: string; blocked?: string | null;
}) {
  return <div className="clip-export-source-preview" role="img" aria-label="원본 미리보기">
    <div style={{ aspectRatio: clip.edit.aspectRatio?.replace(':', '/') || '9/16' }}>
      <SourcePoster project={project} start={Math.min(clip.edit.end, Math.max(clip.edit.start, time))} sourceVersion={sourceVersion} blockedReason={blocked} />
    </div>
  </div>;
}

/** The session stays mounted when the popover closes, preserving active output. */
function ExportSession({ project, clip, time, transcript, renderConfig, automaticCrop, open, titleId, trigger, panelId, onClose, onRenderingChange }: {
  project: Project; clip: Clip; time: number; open: boolean; titleId: string; panelId: string;
  transcript: ProjectTranscriptState;
  renderConfig: Pick<ReturnType<typeof useMediaConfig>, 'config' | 'error'>; automaticCrop: AutoCropState;
  trigger: RefObject<HTMLButtonElement | null>; onClose: (refocus: boolean) => void; onRenderingChange: (value: boolean) => void;
}) {
  const output = useClipExports(project, clip, transcript, renderConfig, automaticCrop);
  const panel = useRef<HTMLDivElement>(null);
  const [showProgress, setShowProgress] = useState(false);
  const progressOpen = showProgress && output.exportStatus.state !== 'idle';
  const resultPath = '/projects/' + project.id + '?tab=clips';
  useEffect(() => { onRenderingChange(output.rendering); }, [output.rendering, onRenderingChange]);
  useEffect(() => { setShowProgress(false); }, [project.id, clip.id]);
  useEffect(() => { if (open) panel.current?.querySelector<HTMLAnchorElement>('a')?.focus(); }, [open]);
  if (!output.info) return null;
  const sourceVersion = clip.recommendationRef?.sourceUploadId ?? output.renderSource?.uploadId;
  const preview = <ExportSourcePreview project={project} clip={clip} time={time} sourceVersion={sourceVersion} blocked={output.previewIssue} />;
  const start = () => {
    if (output.renderIssue || output.rendering) return;
    setShowProgress(true);
    void output.renderMp4();
  };
  const closeProgress = () => { if (output.rendering && output.background) output.detachRender(); setShowProgress(false); onClose(true); };
  return <>
    <div ref={panel} id={panelId} className="editor-export-popover" role="dialog" aria-modal="false" aria-labelledby={titleId} hidden={!open}>
      <div className="editor-export-popover-heading"><h2 id={titleId}><Link to={'/projects/' + project.id + '/results?clip=' + encodeURIComponent(clip.id)} aria-label="내보내기 화면 열기">내보내기<ArrowUpRight size={13} /></Link></h2></div>
      {open && !progressOpen && preview}
      <div className="editor-export-actions">
        <button type="button" onClick={output.srt} disabled={!output.subtitles.available} title={output.subtitles.description}>
          <FileText size={20} /><span><b>{output.subtitles.sample ? '샘플 자막' : '원본 전사 자막'}</b><small>{output.subtitles.description}</small></span>
        </button>
        <button type="button" onClick={output.json} disabled={!output.info.canDownloadJson}>
          <FileJson size={20} /><span><b>편집 정보</b><small>JSON · 구간·자막·구도 설정</small></span>
        </button>
        <button type="button" onClick={output.downloadWordTiming} disabled={!output.wordTimingAvailable}>
          <FileText size={20} /><span><b>어절 시간 자료</b><small>{output.wordTimingAvailable ? 'JSON · 원본·클립 기준 인식 시각' : '저장된 어절 시간 없음'}</small></span>
        </button>
        <button type="button" onClick={start} disabled={!!output.renderIssue || output.rendering} aria-busy={output.rendering} title={output.renderIssue ?? undefined}>
          <Download size={20} /><span><b>{output.rendering ? 'MP4 영상 생성 중…' : 'MP4 영상'}</b><small>{output.renderIssue || `${output.profile.width} × ${output.profile.height}`}</small></span>
        </button>
      </div>
      {output.exportStatus.state !== 'idle' && <div className="editor-export-status" data-state={output.exportStatus.state}>
        <p role={output.exportStatus.state === 'failed' ? 'alert' : 'status'}>{output.exportStatus.message}</p>
        {output.rendering && <button type="button" className="text-link" onClick={output.cancelRender}>영상 만들기 취소</button>}
      </div>}
      {output.subtitleError && <p className="field-error" role="alert">{output.subtitleError}<button type="button" className="text-link" onClick={output.transcript.reload}>자막 다시 불러오기</button></p>}
    </div>
    <ExportProgressDialog open={progressOpen} status={output.exportStatus} preview={preview}
      onClose={closeProgress} onCancel={() => { output.cancelRender(); setShowProgress(false); onClose(true); }} background={output.background}
      returnFocusRef={trigger} resultPath={resultPath} />
  </>;
}

export function EditorExportMenu({ project, clip, time, transcript, renderConfig, automaticCrop, onOpen }: {
  project: Project; clip: Clip; time: number; transcript: ProjectTranscriptState; renderConfig: Pick<ReturnType<typeof useMediaConfig>, 'config' | 'error'>;
  automaticCrop: AutoCropState; onOpen: () => void;
}) {
  const root = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const [open, setOpen] = useState(false);
  const [initialized, setInitialized] = useState(false);
  const [rendering, setRendering] = useState(false);
  const [previewTime, setPreviewTime] = useState(time);
  const id = useId();
  const close = (refocus: boolean) => { setOpen(false); if (refocus) trigger.current?.focus(); };
  useEffect(() => { setOpen(false); }, [project.id, clip.id]);
  useEffect(() => {
    if (!open) return;
    const outside = (event: Event) => {
      if (event.target instanceof Node && !root.current?.contains(event.target)) close(false);
    };
    const escape = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || event.defaultPrevented || root.current?.querySelector('dialog[open]')) return;
      event.preventDefault(); close(true);
    };
    document.addEventListener('pointerdown', outside);
    document.addEventListener('focusin', outside);
    document.addEventListener('keydown', escape);
    return () => { document.removeEventListener('pointerdown', outside); document.removeEventListener('focusin', outside); document.removeEventListener('keydown', escape); };
  }, [open]);
  return <div ref={root} className="editor-export-menu">
    <button ref={trigger} type="button" className="btn primary editor-export-trigger" aria-haspopup="dialog" aria-expanded={open} aria-controls={initialized ? id + '-panel' : undefined} aria-busy={rendering}
      onClick={() => { if (!open) { onOpen(); setPreviewTime(time); setInitialized(true); } setOpen(value => !value); }}>
      {rendering ? 'MP4 영상 생성 중…' : '내보내기'}<ChevronDown size={14} />
    </button>
    {initialized && <ExportSession project={project} clip={clip} time={previewTime} transcript={transcript} renderConfig={renderConfig} automaticCrop={automaticCrop} open={open} titleId={id + '-title'} panelId={id + '-panel'} trigger={trigger} onClose={close} onRenderingChange={setRendering} />}
  </div>;
}
