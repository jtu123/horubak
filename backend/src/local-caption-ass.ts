/**
 * 로컬 FFmpeg 자막. 클라우드 출력(ai-server media_render_captions.build_ass)과 같은 기하를 쓴다:
 * 288 높이 기준 크기, 위·아래 여백 40, 좌우 여백 10/384, 외곽선 1, 그림자 없음, Noto Sans CJK KR.
 * 미리보기(frontend caption-style.ts)도 같은 값으로 그린다.
 */
export function localCaptionAss(srt: string, width: number, height: number, size: number, color: string, bold: boolean, position: string) {
  const playY = 288;
  const playX = Math.round(playY * width / height);
  const [alignment, y] = position === 'top' ? [8, 40] : position === 'center' ? [5, 144] : [2, 248];
  const marginH = Math.round(10 * playX / 384);
  const anchor = '{\\an' + alignment + '\\pos(' + Math.round(playX / 2) + ',' + y + ')}';
  const escapes: Record<string, string> = { '\\': '\\\u2060', '{': '\\{{}', '}': '\\}', '\n': '\\N' };
  function time(value: string, start: boolean) {
    const parts = value.split(/[:,]/).map(Number);
    const milliseconds = ((parts[0] * 60 + parts[1]) * 60 + parts[2]) * 1000 + parts[3];
    const centiseconds = start ? Math.ceil(milliseconds / 10) : Math.floor(milliseconds / 10);
    const field = (part: number) => String(part).padStart(2, '0');
    const text = Math.floor(centiseconds / 360000) + ':' + field(Math.floor(centiseconds / 6000) % 60) +
      ':' + field(Math.floor(centiseconds / 100) % 60) + '.' + field(centiseconds % 100);
    return { centiseconds, text };
  }
  // The input passed the shared SRT shape, bounds and byte checks before conversion.
  const events = srt.replace(/\r\n/g, '\n').trim().split(/\n[ \t]*\n/).flatMap(block => {
    const [, range, ...lines] = block.split('\n');
    const [from, to] = range.split(' --> ');
    const start = time(from, true), end = time(to, false);
    if (start.centiseconds >= end.centiseconds) return [];
    const text = lines.join('\n').replace(/\r/g, '\n').replace(/[\\{}\n]/g, character => escapes[character]);
    return ['Dialogue: 0,' + start.text + ',' + end.text + ',Default,,0,0,0,,' + anchor + text];
  });
  return [
    '[Script Info]', 'ScriptType: v4.00+', 'PlayResX: ' + playX, 'PlayResY: ' + playY, 'ScaledBorderAndShadow: yes',
    '[V4+ Styles]',
    'Format: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding',
    ['Style: Default', 'Noto Sans CJK KR', size, color, '&H00FFFFFF', '&H00000000', '&H00000000', bold ? -1 : 0,
      '0,0,0,100,100,0,0,1,1,0', alignment, marginH, marginH, '0,1'].join(','),
    '[Events]', 'Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text',
    ...events, '',
  ].join('\n');
}
