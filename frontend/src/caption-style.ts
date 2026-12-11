import type { CSSProperties } from 'react';
import type { EditState } from './types';

/**
 * 최종 MP4 자막(ai-server media_render_captions.build_ass + force_style)의 기하를 그대로 옮긴 값.
 * 미리보기는 이 값으로 그려 MP4와 같은 크기·위치·외곽선을 보여 준다. 렌더러 값을 바꾸면 여기도 함께 바꾼다.
 */
export const CAPTION_RENDER = {
  /** 일반 출력의 ASS PlayRes. 글자 크기·여백 단위의 기준이다. */
  playResX: 384, playResY: 288,
  /** 자료·분할 레이아웃은 PlayRes를 출력 크기(1080×1920)로 바꿔 쓴다. */
  informationPlayResX: 1080, informationPlayResY: 1920,
  marginV: 40, marginH: 10, outline: 1,
  font: 'Noto Sans CJK KR',
  /**
   * libass는 Fontsize를 글꼴의 usWinAscent+usWinDescent 높이로 맞춘다. Noto Sans CJK KR은 (1160+288)/1000=1.448em.
   * 1080×1920 실측: Fontsize 26 → 'O' 높이 91.6px(예상 89.8px), 줄 간격 183px.
   */
  emPerFontSize: 1 / 1.448,
  lineHeight: 1.53,
} as const;

export const CAPTION_FONT_FAMILY = `"${CAPTION_RENDER.font}", "Noto Sans KR", "Apple SD Gothic Neo", "Malgun Gothic", sans-serif`;

const round = (value: number) => Math.round(value * 10000) / 10000;

/**
 * 미리보기 프레임(container-type: inline-size)의 가로(cqw) 기준으로 MP4와 같은 자막 스타일을 만든다.
 * frame은 출력 해상도(예: 1080×1920)이다.
 */
export function captionPreviewStyle(edit: Pick<EditState, 'subtitleSize' | 'subtitleColor' | 'subtitleBold' | 'subtitlePosition'>,
  frame: { width: number; height: number }, information = false): CSSProperties {
  const render = CAPTION_RENDER;
  // ASS 세로 1단위가 프레임 가로의 몇 cqw인지. 일반 출력은 세로 288단위가 프레임 높이 전체다.
  const unit = information ? 100 / render.informationPlayResX : 100 * (frame.height / frame.width) / render.playResY;
  const style: CSSProperties = {
    fontFamily: CAPTION_FONT_FAMILY,
    fontSize: round(edit.subtitleSize * render.emPerFontSize * unit) + 'cqw',
    lineHeight: render.lineHeight,
    color: edit.subtitleColor,
    fontWeight: edit.subtitleBold ? 700 : 400,
    // libass 외곽선은 글자 바깥으로 1단위. CSS 획은 가운데 기준이라 두 배 굵기로 그리고 글자를 위에 칠한다.
    WebkitTextStroke: round(2 * render.outline * unit) + 'cqw #000',
    paintOrder: 'stroke fill',
  };
  if (information) return style;
  const marginV = round(render.marginV / render.playResY * 100) + '%';
  const marginH = round(render.marginH / render.playResX * 100) + '%';
  return { ...style, left: marginH, right: marginH,
    ...(edit.subtitlePosition === 'top' ? { top: marginV, bottom: 'auto', transform: 'none' }
      : edit.subtitlePosition === 'center' ? { top: '50%', bottom: 'auto', transform: 'translateY(-50%)' }
        : { top: 'auto', bottom: marginV, transform: 'none' }) };
}
