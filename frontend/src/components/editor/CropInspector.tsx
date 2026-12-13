import { ScanLine, Undo2 } from 'lucide-react';
import type { useAutoCrop } from '../../services/useAutoCrop';
import type { EditState } from '../../types';
import { AutoCropControls } from '../AutoCropControls';
import { DisabledReason } from '../DisabledReason';
import { OutputControls } from '../OutputControls';

const MANUAL_CONTROLS = [
  { label: '가로 위치', key: 'cropX', min: 0, max: 100, step: 1 },
  { label: '세로 위치', key: 'cropY', min: 0, max: 100, step: 1 },
  { label: '확대', key: 'scale', min: 1, max: 2, step: .05 },
] as const;

/**
 * 편집 화면 오른쪽 "구도" 패널: 출력 비율, 자동 구도, 화면 구성, 수동 위치·확대.
 * 자료 중심·분할 화면은 화면 자료 분석이 필요해서 AI 패널의 "화면 보존"으로 보낸다.
 */
export function CropInspector({ edit, commit, automaticCrop, onOpenScreenAnalysis }: {
  edit: EditState;
  commit: (patch: Partial<EditState>) => boolean;
  automaticCrop: ReturnType<typeof useAutoCrop>;
  onOpenScreenAnalysis: () => void;
}) {
  const locked = !!edit.autoCrop;
  return <>
    <OutputControls edit={edit} onChange={commit} />
    <AutoCropControls edit={edit} state={automaticCrop} onChange={commit} />
    <div className="control-title"><h3>화면 구성</h3><span className="tiny-tag">수동</span></div>
    <div className="layout-picker">
      <button className={edit.layout === 'speaker' ? 'selected' : ''} onClick={() => commit({ layout: 'speaker', autoCrop: undefined })}>
        <span className="layout-glyph portrait" /><b>사람 중심</b>
      </button>
      <button className={edit.layout === 'full' ? 'selected' : ''} onClick={() => commit({ layout: 'full', autoCrop: undefined })}>
        <span className="layout-glyph landscape" /><b>원본 전체</b>
      </button>
      <button type="button" onClick={onOpenScreenAnalysis} className={edit.layout === 'material' ? 'selected' : ''}>
        <span className="layout-glyph landscape" /><b>자료 중심</b><small>자료 분석</small>
      </button>
      <button type="button" onClick={onOpenScreenAnalysis} className={edit.layout === 'split' ? 'selected' : ''}>
        <span className="layout-glyph landscape" /><b>분할 화면</b><small>자료 분석</small>
      </button>
    </div>
    {MANUAL_CONTROLS.map(control => <div key={control.key}>
      <label className="range-label" htmlFor={control.key}>
        {control.label}<b>{control.key === 'scale' ? edit[control.key].toFixed(2) + '×' : edit[control.key] + '%'}</b>
      </label>
      <input id={control.key} type="range" min={control.min} max={control.max} step={control.step} disabled={locked}
        value={edit[control.key]} onChange={event => commit({ [control.key]: Number(event.target.value) })} />
    </div>)}
    <button className="text-link v3-reset-crop" disabled={locked} onClick={() => commit({ cropX: 50, cropY: 50, scale: 1 })}><Undo2 size={13} />화면 위치 초기화</button>
    {locked && <DisabledReason>자동 구도가 켜져 있어 위치와 확대를 직접 바꿀 수 없습니다. 자동 구도를 끄면 직접 조정할 수 있습니다.</DisabledReason>}
    <div className="settings-note"><ScanLine size={15} />피사체 탭에서 대상을 선택하고 자동 구도를 켤 수 있어요. 자동 구도를 끄면 기존 수동 위치와 확대를 다시 사용합니다.</div>
  </>;
}
