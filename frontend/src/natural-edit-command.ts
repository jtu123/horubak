import type { AspectRatio, EditState, SubtitlePosition } from './types';
import { rangeError } from './lib';

export type EditCommandResult =
  | { patch: Partial<EditState>; summary: string }
  | { ambiguous: true; message: string }
  | { error: string };

/** Validate the response at the application boundary, independent of the API's types. */
export function validateNaturalEditCommand(value: unknown, edit: EditState, duration: number): EditCommandResult {
  const invalid = { error: 'AI가 안전하게 적용할 수 없는 명령을 반환했습니다.' };
  if (!value || typeof value !== 'object' || Array.isArray(value)) return invalid;
  const command = value as Record<string, unknown>;
  if (typeof command.target !== 'string' || typeof command.property !== 'string' || typeof command.value !== 'string'
    || typeof command.needsConfirmation !== 'boolean' || typeof command.summary !== 'string'
    || !command.summary.trim() || command.summary.length > 200) return invalid;
  let patch: Partial<EditState>;
  if (command.target === 'clip' && command.property === 'range' && command.value === 'custom') {
    if (typeof command.startSeconds !== 'number' || typeof command.endSeconds !== 'number') return invalid;
    const issue = rangeError(command.startSeconds, command.endSeconds, duration);
    if (issue) return { error: issue };
    patch = { start: command.startSeconds, end: command.endSeconds, contextApplied: false };
  } else {
    if (command.startSeconds != null || command.endSeconds != null) return invalid;
    if (command.target === 'subtitle' && command.property === 'position' && ['top', 'center', 'bottom'].includes(String(command.value))) {
      patch = { subtitlePosition: command.value as SubtitlePosition };
    } else if (command.target === 'subtitle' && command.property === 'size' && ['increase', 'decrease'].includes(String(command.value))) {
      if (!Number.isFinite(edit.subtitleSize) || edit.subtitleSize < 16 || edit.subtitleSize > 48) return invalid;
      patch = { subtitleSize: Math.max(16, Math.min(48, edit.subtitleSize + (command.value === 'increase' ? 4 : -4))) };
    } else if (['canvas', 'video'].includes(String(command.target)) && command.property === 'aspectRatio' && ['9:16', '1:1', '16:9', '4:5'].includes(String(command.value))) {
      patch = { aspectRatio: command.value as AspectRatio };
    } else return invalid;
  }
  if (command.needsConfirmation) {
    return { ambiguous: true, message: typeof command.clarification === 'string' && command.clarification.trim() && command.clarification.length <= 200
      ? command.clarification : '어떤 대상을 어떻게 바꿀지 조금 더 구체적으로 알려 주세요.' };
  }
  return { patch, summary: command.summary };
}

/** Values returning to an earlier snapshot must never revive an old request. */
export function createNaturalEditRequests() {
  let revision = 0;
  let pending: AbortController | undefined;
  const invalidate = () => { revision++; pending?.abort(); pending = undefined; };
  return {
    invalidate,
    begin() {
      invalidate();
      const requestedRevision = revision;
      const controller = new AbortController();
      pending = controller;
      return { signal: controller.signal, isCurrent: () => requestedRevision === revision && !controller.signal.aborted };
    },
  };
}

/** Local fallback accepts a whole single command, never keywords inside a larger request. */
export function parseNaturalEditCommand(input: string, edit: EditState, duration?: number): EditCommandResult {
  const text = input.trim().toLocaleLowerCase('ko-KR').replace(/\s+/g, '').replace(/[.!?。！？]+$/, '');
  if (!text) return { error: '편집 요청을 입력해 주세요.' };
  const polite = '(?:줘요?|주세요|요)?';
  const move = `(?:(?:옮겨|이동해|이동시켜|배치해|바꿔|변경해)${polite}|이동|배치|변경)?`;
  const positionSubject = '자막(?:을|은|의)?(?:위치(?:를|는|은)?)?';
  const positions: Array<[SubtitlePosition, string, string]> = [
    ['top', '(?:위|위쪽|상단)', '자막 위치를 상단으로 변경했어요.'],
    ['center', '(?:가운데|중앙)', '자막 위치를 중앙으로 변경했어요.'],
    ['bottom', '(?:아래|아래쪽|하단|밑|밑쪽)', '자막 위치를 하단으로 변경했어요.'],
  ];
  for (const [value, pattern, summary] of positions) {
    if (new RegExp(`^${positionSubject}${pattern}(?:으?로|에)?${move}$`).test(text)) return { patch: { subtitlePosition: value }, summary };
  }

  const sizeSubject = '자막(?:을|은|의)?(?:크기(?:를|는|은)?)?';
  const make = `(?:(?:해|만들어|바꿔)${polite})?`;
  const sizes: Array<[string, number, string]> = [
    [`(?:크게${make}|키워${polite}|확대(?:해${polite})?)`, 4, '자막 크기를 키웠어요.'],
    [`(?:작게${make}|줄여${polite}|축소(?:해${polite})?)`, -4, '자막 크기를 줄였어요.'],
  ];
  for (const [pattern, delta, summary] of sizes) {
    if (new RegExp(`^${sizeSubject}${pattern}$`).test(text)) {
      if (!Number.isFinite(edit.subtitleSize) || edit.subtitleSize < 16 || edit.subtitleSize > 48) return { error: '현재 자막 크기를 확인한 뒤 다시 요청해 주세요.' };
      return { patch: { subtitleSize: Math.max(16, Math.min(48, edit.subtitleSize + delta)) }, summary };
    }
  }

  const ratioSubject = '(?:(?:화면|영상)(?:을|은|의)?(?:비율(?:을|은|로)?)?|비율(?:을|은)?)?';
  const change = `(?:(?:바꿔|변경해|만들어|해)${polite}|변경)?`;
  const ratios: Array<[AspectRatio, string, string]> = [
    ['9:16', '(?:세로(?:숏폼)?|숏폼|틱톡|릴스|9:16)', '화면 비율을 9:16 세로 숏폼으로 변경했어요.'],
    ['1:1', '(?:정사각형|1:1)', '화면 비율을 1:1로 변경했어요.'],
    ['16:9', '(?:가로|와이드|16:9)', '화면 비율을 16:9로 변경했어요.'],
    ['4:5', '(?:피드|4:5)', '화면 비율을 4:5로 변경했어요.'],
  ];
  for (const [value, pattern, summary] of ratios) {
    if (new RegExp(`^${ratioSubject}${pattern}(?:으?로)?${change}$`).test(text)) return { patch: { aspectRatio: value }, summary };
  }
  const sec = '(\\d+(?:\\.\\d+)?)초';
  const apply = `(?:으?로)?(?:(?:잘라|바꿔|변경해|설정해|맞춰|해)${polite}|변경|설정)?`;
  const rangeSubject = '(?:(?:클립|구간|영상)(?:을|를|은|의)?(?:구간(?:을|를|은)?)?)?';
  const edge = (word: string) => `${word}(?:구간|시간|점|지점)?(?:을|를|은|는)?`;
  const ranges = [
    new RegExp(`^${rangeSubject}${sec}(?:부터|에서|~|-)${sec}(?:까지)?${apply}$`),
    new RegExp(`^${rangeSubject}${edge('시작')}${sec}(?:으?로)?(?:하고|,)?${edge('(?:끝|종료)')}${sec}${apply}$`),
  ];
  for (const pattern of ranges) {
    const match = pattern.exec(text);
    if (!match) continue;
    const start = Number(match[1]), end = Number(match[2]);
    const issue = rangeError(start, end, duration ?? Number.NaN);
    if (issue) return { error: duration === undefined ? '원본 길이를 확인한 뒤 다시 요청해 주세요.' : issue };
    return { patch: { start, end, contextApplied: false }, summary: `클립 구간을 ${start}초부터 ${end}초까지로 변경했어요.` };
  }
  return { ambiguous: true, message: '요청 전체를 한 가지 편집으로 해석하지 못해 적용하지 않았어요. 예: “자막을 위로 옮겨줘”, “세로 숏폼으로 바꿔줘”, “10초부터 40초까지”' };
}
