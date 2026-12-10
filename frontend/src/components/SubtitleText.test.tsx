import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { manualEdit } from '../workspace-model';
import { SubtitleText } from './SubtitleText';

const edit = { ...manualEdit(600), subtitle: '질문에 답합니다', subtitleWordHighlight: true };
const words = [{ startSeconds: 300.125, endSeconds: 301, text: '질문에' }, { startSeconds: 301.25, endSeconds: 302.5, text: ' 답합니다' }];

describe('timed subtitle display', () => {
  it('keeps legacy and explicitly disabled captions free of active underlines while preserving keywords', () => {
    for (const subtitleWordHighlight of [undefined, false]) {
      const html = renderToStaticMarkup(<SubtitleText edit={{ ...edit, subtitleWordHighlight, subtitleHighlightKeywords: ['답합니다'] }} words={words} time={301.5} />);
      expect(html).not.toContain('data-current-word');
      expect(html).toContain('<mark');
    }
  });
  it('marks only the source-clock word and leaves gaps or legacy text unmarked', () => {
    const html = renderToStaticMarkup(<SubtitleText edit={edit} words={words} time={301.25} />);
    expect(html).toContain('data-current-word="true">답합니다');
    expect(html.match(/data-current-word/g)).toHaveLength(1);
    expect(renderToStaticMarkup(<SubtitleText edit={edit} words={words} time={301} />)).not.toContain('data-current-word');
    expect(renderToStaticMarkup(<SubtitleText edit={edit} time={301.5} />)).not.toContain('data-current-word');
  });
  it('preserves multi-word keyword styling and literal regular-expression characters', () => {
    const keyword = renderToStaticMarkup(<SubtitleText edit={{ ...edit, subtitleHighlightKeywords: ['질문에 답합니다'] }} words={words} time={301.5} />);
    expect(keyword.match(/<mark/g)).toHaveLength(1);
    expect(keyword).toContain('data-current-word="true">답합니다');
    const literal = renderToStaticMarkup(<SubtitleText edit={{ ...edit, subtitle: '피벗+ 설명', subtitleHighlightKeywords: ['피벗+'] }} time={0} />);
    expect(literal.match(/<mark/g)).toHaveLength(1);
    expect(literal).toContain('피벗+');
  });
  it('does not assign recognized timing to a mismatched manual caption', () => {
    expect(renderToStaticMarkup(<SubtitleText edit={{ ...edit, subtitle: '직접 쓴 문구' }} words={words} time={301.5} />)).not.toContain('data-current-word');
  });
});
