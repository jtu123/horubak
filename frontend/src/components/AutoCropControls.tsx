import { RefreshCw } from 'lucide-react';
import type { EditState } from '../types';
import type { AutoCropState } from '../services/useAutoCrop';
export function AutoCropControls({ edit, state, onChange }: { edit: EditState; state: AutoCropState; onChange: (patch: Partial<EditState>) => void }) {
  const geometryIssue = (edit.aspectRatio ?? '9:16') !== '9:16' ? '자동 구도는 9:16을 지원해요.'
    : !['speaker', 'full'].includes(edit.layout) ? '피사체 중심 또는 원본 전체 구성을 선택해 주세요.' : null;
  const issue = geometryIssue || state.toggleIssue;
  return <div className="auto-crop-controls">
    <div className="control-title"><h3>사람 따라 화면 맞추기</h3><button type="button" className="btn secondary" role="switch" aria-label="피사체 자동 구도" aria-checked={!!edit.autoCrop}
      disabled={!edit.autoCrop && !!issue} onClick={() => onChange({ autoCrop: edit.autoCrop ? undefined : { version: 1, jobId: state.jobId! } })}>{edit.autoCrop ? '켜짐' : '꺼짐'}</button></div>
    <p className="settings-note">저장한 대상을 따라가며 장면이 바뀌면 구도를 전환해요. 대상을 담기 어려운 구간은 원본 전체를 보여 줍니다.</p>
    {(edit.autoCrop ? state.issue : issue) && <p className="settings-note" role="status">{edit.autoCrop ? state.issue : issue}</p>}
    {edit.autoCrop && <button type="button" className="text-link" disabled={state.loading} onClick={state.refresh}><RefreshCw size={13} />화면 맞추기 다시 확인</button>}
  </div>;
}
export function AutoCropStatus({ state }: { state: AutoCropState }) {
  if (state.issue) return <p className="settings-note" role="status">{state.issue}</p>;
  if (!state.result) return null;
  const full = state.result.plan.frames.filter(frame => frame.mode === 'full').length;
  const reasons = [...new Set(state.result.plan.frames.filter(frame => frame.mode === 'full').map(frame => frame.reason))]
    .map(reason => reason === 'missing_subject' ? '선택 대상 미검출' : reason === 'unfittable' ? '대상 크기 제한' : '관측 공백').join('·');
  return <p className="settings-note" role="status">자동 구도 적용{full > 0 ? ` · ${reasons} 구간 ${(full / 30).toFixed(1)}초는 원본 전체로 표시해요.` : ' · 저장한 대상을 따라갑니다.'}</p>;
}
