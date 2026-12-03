import { useId } from 'react';
import type { CSSProperties } from 'react';
import { formatTime } from '../lib';
import { formatAnalysisTimecode, parseAnalysisTimecode, readAnalysisRange } from '../recommendation-range';
import type { AnalysisRangeDraft } from '../recommendation-range';

export function RecommendationRange({ value, duration, supported, disabled, onChange }: {
  value: AnalysisRangeDraft; duration: number; supported: boolean; disabled: boolean; onChange: (value: AnalysisRangeDraft) => void;
}) {
  const id = useId();
  const selected = readAnalysisRange(value, duration);
  const start = parseAnalysisTimecode(value.start), end = parseAnalysisTimecode(value.end);
  const usable = start !== null && end !== null && start >= 0 && end <= duration && start < end;
  const error = value.mode === 'custom' && !supported ? '구간 지정은 분석 서버가 준비된 뒤 사용할 수 있어요.' : selected.error;
  const style = { '--range-start': `${duration > 0 ? ((start ?? 0) / duration) * 100 : 0}%`, '--range-end': `${duration > 0 ? ((end ?? duration) / duration) * 100 : 100}%` } as CSSProperties;
  const changeTime = (side: 'start' | 'end', seconds: number) => onChange({ ...value, [side]: formatAnalysisTimecode(seconds) });
  return <fieldset className="recommendation-range" disabled={disabled} aria-describedby={`${id}-summary${error ? ` ${id}-error` : ''}`}>
    <legend>분석 범위</legend>
    <div className="recommendation-range-heading">
      <div className="recommendation-range-modes">
        <label><input type="radio" name={id} value="all" checked={value.mode === 'all'} onChange={() => onChange({ ...value, mode: 'all' })} />전체 원본</label>
        <label><input type="radio" name={id} value="custom" checked={value.mode === 'custom'} disabled={!supported} onChange={() => onChange({ ...value, mode: 'custom' })} />구간 지정</label>
      </div>
      <span id={`${id}-summary`} className="muted">{value.mode === 'all' ? `전체 원본 · ${formatTime(duration)}`
        : selected.range ? `${formatAnalysisTimecode(selected.range.startSeconds)}–${formatAnalysisTimecode(selected.range.endSeconds)} · ${Number((selected.range.endSeconds - selected.range.startSeconds).toFixed(3))}초 분석`
          : '분석할 시작·종료 시각을 입력해 주세요.'}</span>
    </div>
    {value.mode === 'custom' && <div className="recommendation-range-custom">
      <div className="recommendation-range-timeline" style={style}>
        <div className="recommendation-range-track" aria-hidden="true" />
        <input type="range" min={0} max={duration} step="0.001" value={usable ? start : 0} disabled={!supported || !usable}
          aria-label="분석 시작 위치" aria-valuetext={formatAnalysisTimecode(usable ? start : 0)}
          onChange={event => changeTime('start', Math.max(0, Math.min(Number(event.target.value), end! - 30)))} />
        <input type="range" min={0} max={duration} step="0.001" value={usable ? end : duration} disabled={!supported || !usable}
          aria-label="분석 종료 위치" aria-valuetext={formatAnalysisTimecode(usable ? end : duration)}
          onChange={event => changeTime('end', Math.min(duration, Math.max(Number(event.target.value), start! + 30)))} />
      </div>
      <div className="recommendation-range-times">
        <label>시작<input aria-label="분석 시작 시각" value={value.start} placeholder="00:00" maxLength={12} disabled={!supported}
          aria-invalid={!!error} aria-describedby={error ? `${id}-error` : undefined} autoComplete="off" spellCheck={false}
          onChange={event => onChange({ ...value, start: event.target.value })} /></label>
        <span aria-hidden="true">—</span>
        <label>종료<input aria-label="분석 종료 시각" value={value.end} placeholder="00:00" maxLength={12} disabled={!supported}
          aria-invalid={!!error} aria-describedby={error ? `${id}-error` : undefined} autoComplete="off" spellCheck={false}
          onChange={event => onChange({ ...value, end: event.target.value })} /></label>
        <span className="muted">원본 시각 · 최소 30초</span>
      </div>
    </div>}
    {error && <p id={`${id}-error`} className="field-error" role="alert">{error}</p>}
    {!supported && value.mode === 'all' && <p className="muted">구간 지정은 분석 서버가 준비된 뒤 사용할 수 있어요.</p>}
  </fieldset>;
}
