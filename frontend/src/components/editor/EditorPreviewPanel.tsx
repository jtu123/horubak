import type { RefObject } from 'react';
import { Link } from 'react-router-dom';
import { ArrowRight, ChevronRight, Crosshair, FileText, Info, ScanLine, ShieldCheck, SlidersHorizontal } from 'lucide-react';
import { formatTime } from '../../lib';
import type { savedClipCandidate } from '../../recommendation-model';
import type { useInformationAnalysis } from '../../services/information';
import type { useAutoCrop } from '../../services/useAutoCrop';
import type { transcriptPreview } from '../../transcript-words';
import type { Candidate, Clip, EditState, Project } from '../../types';
import { AutoCropStatus } from '../AutoCropControls';
import { SourceReconnect, VideoPreview } from '../VideoPreview';

export const LAYOUT_LABELS = { speaker: '사람 중심', full: '원본 전체', material: '자료 중심', split: '분할 화면' };

/** 편집 화면 가운데 위: 화면 비율·구도 바로가기, 클립 미리보기, 선정 근거. */
export function EditorPreviewPanel({ project, clip, edit, ratio, caption, time, playing, onTime, onPlaying, controlsTarget, sourceVersion,
  automaticCrop, information, playbackError, mediaIssue, selected, trackingTrigger, onOpenCrop, onOpenTracking, onShowEvidence, onReview }: {
  project: Project;
  clip: Clip;
  edit: EditState;
  ratio: string;
  caption: ReturnType<typeof transcriptPreview>;
  time: number;
  playing: boolean;
  onTime: (value: number) => void;
  onPlaying: (value: boolean) => void;
  controlsTarget: HTMLDivElement | null;
  sourceVersion?: string;
  automaticCrop: ReturnType<typeof useAutoCrop>;
  information: ReturnType<typeof useInformationAnalysis>;
  playbackError: string;
  /** 추천 결과의 원본이 지금 원본과 달라 미리보기를 보여 줄 수 없는 이유 */
  mediaIssue: string | null;
  selected: ReturnType<typeof savedClipCandidate>;
  trackingTrigger: RefObject<HTMLButtonElement | null>;
  onOpenCrop: (trigger: HTMLButtonElement) => void;
  onOpenTracking: () => void;
  onShowEvidence: (start: number) => void;
  onReview: (candidate: Candidate) => void;
}) {
  return <section className="preview-panel">
    <div className="preview-toolbar">
      <span className="sr-only">미리보기</span>
      <div className="reference-canvas-tools">
        <button type="button" aria-label={'화면 비율 ' + ratio} onClick={event => onOpenCrop(event.currentTarget)}>{ratio}</button>
        <button type="button" onClick={event => onOpenCrop(event.currentTarget)}><SlidersHorizontal size={14} />{LAYOUT_LABELS[edit.layout]}</button>
        <button ref={trackingTrigger} type="button" aria-label="피사체 추적 열기" onClick={onOpenTracking}><Crosshair size={14} />인물 따라가기</button>
      </div>
    </div>
    {mediaIssue
      ? <div className="v3-hub-empty" role="status">
        <Info size={24} /><p>{mediaIssue}</p>
        <Link className="text-link" to={'/projects/' + project.id + '?tab=candidates'}>프로젝트에서 다시 추천<ArrowRight size={14} /></Link>
      </div>
      : <>
        <VideoPreview informationAnalysis={information.analysis} project={project} edit={caption.edit} words={caption.words} time={time} playing={playing}
          onTime={onTime} onPlaying={onPlaying} controlsTarget={controlsTarget} sourceVersion={sourceVersion}
          cropPlan={automaticCrop.result?.plan} cropIssue={automaticCrop.issue} />
        <AutoCropStatus state={automaticCrop} />
        {playbackError && <p className="field-error" role="alert">{playbackError}</p>}
        <SourceReconnect project={project} />
      </>}
    {selected && <details className="v3-reason opus-clip-reason">
      <summary><span>{selected.evidenceKind === 'scene' ? <ScanLine size={14} /> : <FileText size={14} />}AI가 고른 이유</span><ChevronRight size={14} /></summary>
      <div className="opus-reason-content">
        <p>{selected.reason}</p>
        {selected.evidence?.map(item => <p key={item.id} className="muted">{formatTime(item.start)} · {item.description}</p>)}
        {selected.warnings?.map((warning, index) => <p key={index} className="field-error">{warning}</p>)}
        <button className="text-link" onClick={() => onShowEvidence(selected.start)}>원본 근거<ArrowRight size={13} /></button>
        {selected.warning && <button className="v3-context-open" onClick={() => onReview(selected)}>
          <ShieldCheck size={15} /><span>{clip.edit.contextApplied ? '맥락 보정 적용됨' : selected.warning.title}</span><ChevronRight size={14} />
        </button>}
      </div>
    </details>}
  </section>;
}
