import { Check, Clapperboard, MoreHorizontal, Play } from 'lucide-react';
import { formatTime } from '../../lib';
import type { Candidate, Project } from '../../types';
import { CandidateEvidence } from '../CandidateEvidence';
import { SourcePoster } from '../SourcePoster';
import { candidateReason } from './hub-model';

/** 추천 후보 카드 한 장. 상태는 갖지 않고, 동작은 모두 상위(ProjectHub)로 올려 보낸다. */
export function CandidateCard({ project, candidate, layout, saved, selected, sourceIssue, editable, posterSourceVersion,
  onToggle, onPreview, onEvidence, onAdopt, onHide }: {
  project: Project;
  candidate: Candidate;
  layout: 'grid' | 'list';
  saved: boolean;
  selected: boolean;
  sourceIssue: string | null;
  editable: boolean;
  posterSourceVersion?: string;
  onToggle: () => void;
  onPreview: () => void;
  onEvidence: (start: number) => void;
  onAdopt: () => void;
  onHide: () => void;
}) {
  const list = layout === 'list';
  return <article className={'v3-hub-candidate' + (selected ? ' is-selected' : '')}>
    <button className="v3-candidate-cover" aria-label={candidate.title + ' 원본 미리보기'} onClick={onPreview}>
      <SourcePoster project={project} candidateId={candidate.id} start={candidate.start}
        sourceVersion={candidate.recommendationRef?.sourceUploadId ?? posterSourceVersion} blockedReason={sourceIssue ?? undefined} />
      <span className="v3-cover-play"><Play size={25} fill="currentColor" /></span>
      <span className="v3-cover-duration">{formatTime(candidate.end - candidate.start)}</span>
      {saved && <span className="v3-cover-index">편집됨</span>}
    </button>
    <div className="v3-hub-candidate-body">
      <label className="candidate-card-selection">
        <input type="checkbox" aria-label={candidate.title + ' 선택'} checked={selected} onChange={onToggle} />
        <span className="sr-only">선택</span>
      </label>
      <div className="v3-candidate-meta">{saved && <span className="v3-saved-label"><Check size={12} />클립에 저장됨</span>}</div>
      <h3><button type="button" onClick={onPreview}>{candidate.title}</button></h3>
      {candidate.assessment?.status === 'evaluated' && <p className="hub-assessment" aria-label={'목적 적합도 ' + candidate.assessment.score + '점'}>
        <b>{candidate.assessment.score}</b><small>/100</small>
      </p>}
      {list && <>
        <p>{candidate.summary}</p>
        <CandidateEvidence candidate={{ ...candidate, assessment: undefined }} disabled={!!sourceIssue} onEvidence={item => onEvidence(item.start)} />
      </>}
      {!list && <p className="hub-candidate-reason" title={candidateReason(candidate)}>{candidateReason(candidate)}</p>}
      {sourceIssue && <p className="field-error" role="alert">{sourceIssue}</p>}
      {list
        ? candidate.warnings?.map((warning, warningIndex) => <p key={warningIndex} className="field-error">{warning}</p>)
        : !!candidate.warnings?.length && <p className="hub-candidate-caution" title={candidate.warnings.join('\n')}>
          원본 확인 필요{candidate.warnings.length > 1 ? ` · ${candidate.warnings.length}건` : ''}
        </p>}
      {candidate.warning && <p className="field-error">{candidate.warning.title}</p>}
    </div>
    <div className="v3-candidate-actions">
      <button data-candidate-adopt type="button" className="btn primary" aria-label={saved ? '클립 열기' : '클립 만들기'}
        title={saved ? '클립 열기' : '클립 만들기'} disabled={!editable || !!sourceIssue} onClick={onAdopt}>
        {layout === 'grid' ? <Clapperboard size={17} /> : saved ? '클립 열기' : '클립 만들기'}
      </button>
      <details className="hub-candidate-menu">
        <summary aria-label={candidate.title + ' 더보기'}><MoreHorizontal size={18} /></summary>
        <div><button type="button" aria-label={candidate.title + ' 후보 숨기기'} onClick={onHide}>숨기기</button></div>
      </details>
    </div>
  </article>;
}
