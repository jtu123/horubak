import { Check, Info } from 'lucide-react';
import { formatTime } from '../../lib';
import type { ContextReview } from '../../services/useContextReview';
import type { Candidate, EditState } from '../../types';
import { Modal } from '../Modal';

const seconds = (value: number) => value.toLocaleString('ko-KR', { maximumFractionDigits: 1 }) + '초';
/** 구간과 겹치는 발화를 이어 붙여 최대 1000자까지 보여 준다. */
const spokenText = (items: ContextReview['items'], start: number, end: number) =>
  items.filter(item => item.end > start && item.start < end).map(item => item.text).join(' ').slice(0, 1000);

/** AI 맥락 검토 결과: 현재 구간과 제안 구간의 발화를 나란히 보여 주고, 확인 후 적용한다. */
export function ContextReviewModal({ review, edit, onClose, onShowInSource, onApply }: {
  review: ContextReview;
  edit: EditState;
  onClose: () => void;
  onShowInSource: () => void;
  onApply: () => void;
}) {
  const { result, items } = review;
  const suggestion = result.suggestion;
  return <Modal title="맥락 확인 결과" onClose={onClose}>
    <span className="modal-kicker">현재 클립 · {result.status === 'expand' ? '구간 보정 제안' : result.status === 'keep' ? '현재 구간 유지' : '직접 확인 필요'}</span>
    <div className="context-evidence"><Info size={17} /><div><b>검토 근거</b><p>{result.reason}</p></div></div>
    <div className="comparison-grid">
      <div>
        <span>현재 구간</span><b>{formatTime(edit.start)} — {formatTime(edit.end)}</b><small>{seconds(edit.end - edit.start)}</small>
        <p>{spokenText(items, edit.start, edit.end)}</p>
        <button className="text-link" onClick={onShowInSource}>원본에서 확인</button>
      </div>
      {suggestion && <div>
        <span>제안 구간</span><b>{formatTime(suggestion.startSeconds)} — {formatTime(suggestion.endSeconds)}</b><small>{seconds(suggestion.durationSeconds)}</small>
        <p>{spokenText(items, suggestion.startSeconds, suggestion.endSeconds)}</p>
      </div>}
    </div>
    <p className="muted">원본 발화를 확인한 뒤 보정안을 적용해 주세요.</p>
    <div className="modal-actions">
      <button className="btn secondary" onClick={onClose}>닫기</button>
      {result.status === 'expand' && suggestion && <button className="btn primary" onClick={onApply}>확인하고 적용<Check size={15} /></button>}
    </div>
  </Modal>;
}

/** 샘플 프로젝트의 미리 정한 맥락 보정안: 보정 전·후 구간을 비교하고 적용한다. */
export function SampleReviewModal({ candidate, warning, edit, onClose, onApply }: {
  candidate: Candidate;
  warning: NonNullable<Candidate['warning']>;
  edit: EditState;
  onClose: () => void;
  onApply: () => void;
}) {
  return <Modal title="맥락 보정 전후 비교" onClose={onClose}>
    <span className="modal-kicker">샘플 맥락 검토 · 현재 클립에 적용</span>
    <h3>{candidate.title}</h3>
    <div className="context-evidence"><Info size={17} /><div><b>{warning.title}</b><p>{warning.evidence}</p></div></div>
    <div className="comparison-grid">
      <div><span>보정 전</span><b>{formatTime(edit.start)} — {formatTime(edit.end)}</b><small>{seconds(edit.end - edit.start)}</small></div>
      <div><span>제안 구간</span><b>{formatTime(warning.correctedStart)} — {formatTime(warning.correctedEnd)}</b><small>{seconds(warning.correctedEnd - warning.correctedStart)}</small></div>
    </div>
    <p className="muted">누락된 앞뒤 근거를 포함합니다. 다른 클립은 변경되지 않습니다.</p>
    <div className="modal-actions">
      <button className="btn secondary" onClick={onClose}>취소</button>
      <button className="btn primary" onClick={onApply}>확인하고 적용<Check size={15} /></button>
    </div>
  </Modal>;
}
