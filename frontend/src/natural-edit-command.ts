import type { AspectRatio, EditState, SubtitlePosition } from './types';

export type EditCommandResult =
  | { patch: Partial<EditState>; summary: string }
  | { ambiguous: true; message: string }
  | { error: string };

/** Converts common Korean editing requests into safe, deterministic edits. */
export function parseNaturalEditCommand(input: string, edit: EditState): EditCommandResult {
  const text = input.trim().toLocaleLowerCase('ko-KR');
  if (!text) return { error: '편집 요청을 입력해 주세요.' };

  const positions: Array<[SubtitlePosition, RegExp, string]> = [
    ['top', /자막.*(위|상단|위쪽)/, '자막 위치를 상단으로 변경했어요.'],
    ['center', /자막.*(가운데|중앙)/, '자막 위치를 중앙으로 변경했어요.'],
    ['bottom', /자막.*(아래|하단|아래쪽|밑|밑쪽)/, '자막 위치를 하단으로 변경했어요.'],
  ];
  for (const [value, pattern, summary] of positions) {
    if (pattern.test(text)) return { patch: { subtitlePosition: value }, summary };
  }

  if (/자막.*(크게|키워|확대)/.test(text)) {
    return { patch: { subtitleSize: Math.min(48, edit.subtitleSize + 4) }, summary: '자막 크기를 키웠어요.' };
  }
  if (/자막.*(작게|줄여|축소)/.test(text)) {
    return { patch: { subtitleSize: Math.max(16, edit.subtitleSize - 4) }, summary: '자막 크기를 줄였어요.' };
  }

  const ratios: Array<[AspectRatio, RegExp, string]> = [
    ['9:16', /(세로|숏폼|틱톡|릴스)/, '화면 비율을 9:16 세로 숏폼으로 변경했어요.'],
    ['1:1', /(정사각형|1:1)/, '화면 비율을 1:1로 변경했어요.'],
    ['16:9', /(가로|와이드|16:9)/, '화면 비율을 16:9로 변경했어요.'],
    ['4:5', /(피드|4:5)/, '화면 비율을 4:5로 변경했어요.'],
  ];
  if (/(화면|영상|비율|숏폼)/.test(text)) {
    for (const [value, pattern, summary] of ratios) {
      if (pattern.test(text)) return { patch: { aspectRatio: value }, summary };
    }
  }

  if (/자막/.test(text) && /(옮|이동|위치|배치)/.test(text)) {
    return { ambiguous: true, message: '자막을 어느 위치로 옮길지 알려 주세요. 예: 상단, 중앙, 하단' };
  }
  if (/(크게|작게|확대|축소)/.test(text) && !/자막/.test(text)) {
    return { ambiguous: true, message: '크기를 바꿀 대상을 알려 주세요. 자막 크기 또는 영상 확대 중 무엇인가요?' };
  }
  return { error: '해석할 수 없는 요청이에요. 예: “자막을 위로 옮겨줘”, “세로 숏폼으로 바꿔줘”' };
}
