import type { Clip, EditState } from '../types';
import type { useInformationAnalysis } from '../services/information';
import { formatTime } from '../lib';

export function InformationPanel({ clip, state, enabled, saved, canRender, onApply, onTime }: {
  clip: Clip; state: ReturnType<typeof useInformationAnalysis>; enabled: boolean; saved: boolean; canRender: boolean;
  onApply: (patch: Partial<EditState>) => boolean; onTime: (time: number) => void;
}) {
  const result = state.analysis;
  const apply = (layout: 'material' | 'split') => {
    if (result?.regions.length) onApply({ layout, informationAnalysisId: result.id, aspectRatio: '9:16', cropX: 50, cropY: 50, scale: 1, subtitlePosition: 'bottom' });
  };
  return <section className="information-panel" aria-label="핵심 화면 보존" aria-busy={state.loading}>
    <h3>핵심 화면 보존</h3><p className="muted">현재 클립의 자료 영역을 찾아 세로 화면에 배치합니다.</p>
    <button type="button" className="btn secondary full" disabled={!enabled || !saved || state.loading} onClick={() => void state.analyze()}>
      {state.analyzing ? '자료 영역 분석 중…' : '자료 영역 분석'}</button>
    {state.analyzing && <button type="button" className="text-link" onClick={() => void state.cancel()}>자료 분석 중단</button>}
    {!enabled && <p className="muted">로그인과 서버 원본 연결이 필요합니다.</p>}
    {!saved && <p className="muted" role="status">클립 변경 내용을 저장한 뒤 분석해 주세요.</p>}
    {state.loading && !state.analyzing && <p className="muted" role="status">자료 분석 불러오는 중…</p>}
    {state.error && <p className="field-error" role="alert">{state.error}</p>}
    {result && <><p role="status">{result.state === 'partial' ? '일부 구간 미확인' : '선택 구간 분석 완료'} · 자료 {result.regions.length}개</p>
      {!result.regions.length && <p className="muted">현재 구간에서 자료 영역을 찾지 못했습니다.</p>}
      <ul className="information-regions">{result.regions.map(region => <li key={region.id}><button type="button" className="text-link" onClick={() => onTime(region.start)}>
        {formatTime(region.start)}–{formatTime(region.end)} · {region.kind === 'slide' ? '슬라이드' : region.kind === 'board' ? '칠판' : '화면 정보'}
      </button></li>)}</ul>
      <div className="information-modes"><button type="button" className="btn secondary" aria-pressed={clip.edit.layout === 'material' && clip.edit.informationAnalysisId === result.id}
        disabled={!saved || !result.regions.length || !canRender} onClick={() => apply('material')}>자료 중심</button>
        <button type="button" className="btn secondary" aria-pressed={clip.edit.layout === 'split' && clip.edit.informationAnalysisId === result.id}
          disabled={!saved || !result.regions.length || !canRender} onClick={() => apply('split')}>상하 분할</button></div>
      {result.regions.length > 0 && !result.subjectRegions?.length && <p className="muted">선택한 피사체 추적이 없는 시각은 자료 중심으로 표시합니다.</p>}
      {!canRender && <p className="muted">자료 배치를 지원하는 출력 서버 연결이 필요합니다.</p>}
      {result.failedRanges.length > 0 && <p className="muted">미확인 구간 {result.failedRanges.length}개는 원본 전체로 표시합니다.</p>}
    </>}
  </section>;
}
