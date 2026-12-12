import { ArrowRight, Info } from 'lucide-react';
import { initialEdit } from '../../data';
import { formatTime } from '../../lib';
import type { Candidate, EditState, Project } from '../../types';
import { CandidateEvidence } from '../CandidateEvidence';
import { DisabledReason } from '../DisabledReason';
import { Modal } from '../Modal';
import { VideoPreview } from '../VideoPreview';

/**
 * 후보 살펴보기 창. 후보 구간을 재생하거나(showingSource=false),
 * 근거를 눌러 원본 전체의 그 시점을 재생한다(showingSource=true).
 */
export function CandidatePreviewModal({ project, candidate, issue, showingSource, sourceEdit, time, playing, onTime, onPlaying,
  sourceVersion, editable, editReason, onClose, onBackToCandidate, onEvidence, onAdopt }: {
  project: Project;
  candidate: Candidate;
  issue: string | null;
  showingSource: boolean;
  sourceEdit: EditState;
  time: number;
  playing: boolean;
  onTime: (value: number) => void;
  onPlaying: (value: boolean) => void;
  sourceVersion?: string;
  editable: boolean;
  editReason: string;
  onClose: () => void;
  onBackToCandidate: () => void;
  onEvidence: (start: number) => void;
  onAdopt: () => void;
}) {
  const edit: EditState = showingSource
    ? { ...sourceEdit, candidateId: candidate.id }
    : { ...initialEdit(project.genre), candidateId: candidate.id, start: candidate.start, end: candidate.end, subtitle: candidate.title };
  const blocked = editReason || issue;

  return <Modal title="후보 살펴보기" onClose={onClose}>
    <div className="v3-candidate-modal">
      {issue
        ? <p className="field-error" role="alert">{issue}</p>
        : <VideoPreview project={project} edit={edit} time={time} playing={playing} onTime={onTime} onPlaying={onPlaying}
          sourceVersion={candidate.recommendationRef?.sourceUploadId ?? sourceVersion} />}
      <h3>{candidate.title}</h3><p>{candidate.reason}</p>
      <p className="muted">후보 원본 {formatTime(candidate.start)} — {formatTime(candidate.end)} · 현재 원본 {formatTime(time)}</p>
      {showingSource && <button type="button" className="text-link" disabled={!!issue} onClick={onBackToCandidate}>후보 구간으로 돌아가기</button>}
      <CandidateEvidence candidate={candidate} disabled={!!issue} onEvidence={item => onEvidence(item.start)} />
      {candidate.warnings?.map((warning, index) => <p key={index} className="field-error">{warning}</p>)}
      {candidate.warning && <div className="v3-inline-note"><Info size={14} />{candidate.warning.title}</div>}
      <div className="modal-actions">
        <button className="btn secondary" onClick={onClose}>닫기</button>
        <button className="btn primary" disabled={!editable || !!issue} title={blocked || undefined} onClick={onAdopt}>클립 만들기<ArrowRight size={15} /></button>
      </div>
      {blocked && <DisabledReason>{blocked}</DisabledReason>}
    </div>
  </Modal>;
}
