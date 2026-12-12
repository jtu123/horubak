import { Check, Info } from 'lucide-react';
import type { EditState } from '../../types';

const SUBTITLE_POSITIONS = [
  { value: 'top', label: '상단' },
  { value: 'center', label: '중앙' },
  { value: 'bottom', label: '하단' },
] as const;
const SUBTITLE_COLORS = ['#ffffff', '#ffe18b', '#a7edcf', '#b8caff', '#ffb3a5'];
const HIGHLIGHT_COLORS = ['#ffe18b', '#ff8f8f', '#8fd3ff', '#a7edcf'];

/** 편집 화면 오른쪽 "자막" 패널. 값을 바꾸면 commit 하나로 편집 이력에 남긴다. */
export function SubtitleInspector({ edit, commit, wordHighlightIssue }: {
  edit: EditState;
  commit: (patch: Partial<EditState>) => boolean;
  /** 말하는 어절 강조를 켤 수 없는 이유. null이면 켤 수 있다. */
  wordHighlightIssue: string | null;
}) {
  const wordHighlight = edit.subtitleWordHighlight === true;
  return <>
    <div className="control-title">
      <h3>자막 표시</h3>
      <button className={'toggle' + (edit.subtitleVisible ? ' on' : '')} role="switch" aria-checked={edit.subtitleVisible} aria-label="자막 표시"
        onClick={() => commit({ subtitleVisible: !edit.subtitleVisible })}><span /></button>
    </div>

    <label className="field-label" htmlFor="subtitle">자막 문구</label>
    <textarea id="subtitle" className="text-input subtitle-text" maxLength={120} value={edit.subtitle}
      onChange={event => commit({ subtitle: event.target.value })} placeholder="자막 내용을 입력하세요." />

    <label className="range-label" htmlFor="subtitle-size">
      글자 크기
      <b title="출력 영상 기준 크기예요. 미리보기는 최종 MP4와 같은 비율로 보여요.">{edit.subtitleSize}</b>
    </label>
    <input id="subtitle-size" type="range" min={16} max={48} value={edit.subtitleSize}
      onChange={event => commit({ subtitleSize: Number(event.target.value) })} />

    <span className="field-label v3-control-label">자막 위치</span>
    <div className="subtitle-position-picker">
      {SUBTITLE_POSITIONS.map(position => <button key={position.value} className={edit.subtitlePosition === position.value ? 'selected' : ''}
        onClick={() => commit({ subtitlePosition: position.value })}>{position.label}</button>)}
    </div>

    <div className="control-title">
      <h3>강조 효과</h3>
      <button className={'toggle' + (edit.subtitleBold ? ' on' : '')} role="switch" aria-checked={edit.subtitleBold} aria-label="자막 굵게"
        onClick={() => commit({ subtitleBold: !edit.subtitleBold })}><span /></button>
    </div>

    <div className="control-title">
      <h3>말하는 어절 강조</h3>
      <button type="button" className={'toggle' + (wordHighlight ? ' on' : '')} role="switch"
        aria-checked={wordHighlight} aria-label="말하는 어절 강조" aria-describedby="word-highlight-status"
        disabled={!wordHighlight && !!wordHighlightIssue}
        onClick={() => { if (wordHighlight || !wordHighlightIssue) commit({ subtitleWordHighlight: !wordHighlight }); }}><span /></button>
    </div>
    <p id="word-highlight-status" className="v3-tool-footnote" role="status">{wordHighlightIssue || '실제 어절이 말해지는 동안 밑줄을 표시합니다.'}</p>

    <label className="field-label" htmlFor="subtitle-keywords">강조할 핵심어</label>
    <input id="subtitle-keywords" className="text-input" placeholder="예: AI, 데이터, 핵심" value={edit.subtitleHighlightKeywords.join(', ')}
      onChange={event => commit({ subtitleHighlightKeywords: event.target.value.split(',').map(keyword => keyword.trim()).filter(Boolean) })} />

    <span className="field-label v3-control-label">자막 색상</span>
    <div className="color-swatches">
      {SUBTITLE_COLORS.map(color => <button key={color} aria-label={'자막 색상 ' + color} aria-pressed={color === edit.subtitleColor}
        style={{ background: color }} onClick={() => commit({ subtitleColor: color })}>
        {color === edit.subtitleColor && <Check size={15} />}
      </button>)}
    </div>

    <span className="field-label v3-control-label">강조 색상</span>
    <div className="color-swatches">
      {HIGHLIGHT_COLORS.map(color => <button key={color} aria-label={'강조 색상 ' + color} aria-pressed={color === edit.subtitleHighlightColor}
        style={{ background: color }} onClick={() => commit({ subtitleHighlightColor: color })}>
        {color === edit.subtitleHighlightColor && <Check size={15} />}
      </button>)}
    </div>

    <div className="settings-note">
      <Info size={14} />
      핵심어를 쉼표로 구분하면 미리보기에서 강조됩니다.
    </div>
  </>;
}
