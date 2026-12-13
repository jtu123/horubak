import { formatTime } from '../lib';
import type { Candidate, RecommendationEvidence } from '../types';

const evidenceNames = { speech: '말소리', scene: '화면', sound: '효과음', track: '인물' };

export function CandidateEvidence({ candidate, disabled, onEvidence }: {
  candidate: Candidate; disabled: boolean; onEvidence: (evidence: RecommendationEvidence) => void;
}) {
  return <div className="candidate-evidence" aria-label="후보의 원본 근거">
    {candidate.assessment && <div className="v3-inline-note candidate-assessment">
      <strong>{candidate.assessment.status === 'evaluated' ? `목적 적합도 ${candidate.assessment.score}점 · 추천 ${candidate.assessment.rank}위` : '목적 적합도 미평가'}</strong>
      <p>{candidate.assessment.reason}</p>
    </div>}
    {candidate.evidence?.map(item => <button type="button" key={item.id} className="v3-evidence-row" disabled={disabled}
      aria-label={`${evidenceNames[item.kind]} 근거 ${formatTime(item.start)}부터 ${formatTime(item.end)}까지 원본에서 확인`}
      onClick={() => onEvidence(item)}>
      <span>{formatTime(item.start)} — {formatTime(item.end)}<b>{evidenceNames[item.kind]}</b></span>
      <p>{item.description}</p>
    </button>)}
  </div>;
}
