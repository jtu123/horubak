import captionSource from '../../ai-server/media_render_captions.py?raw';
import renderSource from '../../ai-server/media_render.py?raw';
import { describe, expect, it } from 'vitest';
import { CAPTION_RENDER, captionPreviewStyle } from './caption-style';

const base = { subtitleSize: 26, subtitleColor: '#ffe18b', subtitleBold: true, subtitlePosition: 'bottom' as const };
/** cqw 값을 프레임 가로 px로 바꾼다. */
const px = (value: unknown, width: number) => parseFloat(String(value)) * width / 100;

describe('caption preview follows the MP4 renderer', () => {
  it('uses the same PlayRes, margins, caption box and font as the ASS the AI server writes', () => {
    const captions = captionSource;
    const render = renderSource;
    expect(captions).toContain(`PlayResX: ${CAPTION_RENDER.playResX}\\nPlayResY: ${CAPTION_RENDER.playResY}`);
    expect(captions).toContain(`Style: Default,${CAPTION_RENDER.font},{edit.subtitleSize}`);
    expect(captions).toContain('CAPTION_BOX_PADDING = ' + CAPTION_RENDER.boxPadding);
    expect(captions).toContain('CAPTION_BOX_COLOUR = "&H40000000"');
    expect(render).toContain('MarginV=40,{CAPTION_BOX_STYLE}');
    expect(captions).toContain(`0,0,3,{CAPTION_BOX_PADDING},0,{alignment},${CAPTION_RENDER.marginH},${CAPTION_RENDER.marginH},${CAPTION_RENDER.marginV},1`);
    expect(render).toContain(`FONT_NAME = "${CAPTION_RENDER.font}"`);
    expect(render).toContain(`MarginV=${CAPTION_RENDER.marginV},`);
    expect(render).toContain(`"PlayResX: ${CAPTION_RENDER.informationPlayResX}"`);
    expect(render).toContain(`"PlayResY: ${CAPTION_RENDER.informationPlayResY}"`);
  });

  it('sizes text by output height like libass, independent of the preview frame size', () => {
    // 1080×1920 실측: Fontsize 26 → em 약 119.7px (26 × 1920/288 ÷ 1.448).
    const vertical = captionPreviewStyle(base, { width: 1080, height: 1920 });
    expect(px(vertical.fontSize, 1080)).toBeCloseTo(119.7, 0);
    expect(px((vertical as Record<string, unknown>)['--caption-box-padding'], 1080)).toBeCloseTo(3 * 1920 / 288, 1);
    expect(vertical).not.toHaveProperty('WebkitTextStroke');
    // 가로 영상은 높이 1080 기준이므로 같은 크기 설정이 더 작다.
    expect(px(captionPreviewStyle(base, { width: 1920, height: 1080 }).fontSize, 1920)).toBeCloseTo(119.7 * 1080 / 1920, 0);
  });

  it('places text with the renderer margins for each position', () => {
    const frame = { width: 1080, height: 1920 };
    expect(captionPreviewStyle(base, frame)).toMatchObject({ bottom: '13.8889%', top: 'auto', left: '2.6042%', right: '2.6042%' });
    expect(captionPreviewStyle({ ...base, subtitlePosition: 'top' }, frame)).toMatchObject({ top: '13.8889%', bottom: 'auto' });
    expect(captionPreviewStyle({ ...base, subtitlePosition: 'center' }, frame)).toMatchObject({ top: '50%', transform: 'translateY(-50%)' });
    expect(captionPreviewStyle({ ...base, subtitleBold: false }, frame).fontWeight).toBe(400);
  });

  it('uses the 1080-wide PlayRes for material and split layouts', () => {
    const style = captionPreviewStyle(base, { width: 1080, height: 1920 }, true);
    expect(px(style.fontSize, 1080)).toBeCloseTo(26 / 1.448, 1);
    expect(style.bottom).toBeUndefined();
  });
});
