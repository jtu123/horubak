import { HttpError } from './security.js';
import { validSpan } from './media-render-contract.js';

const POSITIONS = ['top', 'center', 'bottom'];
const RATIOS = ['9:16', '1:1', '16:9', '4:5'];
const CONTEXT_FIELDS = ['subtitlePosition', 'subtitleSize', 'aspectRatio', 'start', 'end', 'sourceDuration'];
const COMMAND_FIELDS = ['target', 'property', 'value', 'summary', 'needsConfirmation', 'clarification', 'startSeconds', 'endSeconds'];
const record = (value: unknown): value is Record<string, unknown> => Boolean(value) && typeof value === 'object' && !Array.isArray(value);
const finite = (value: unknown): value is number => typeof value === 'number' && Number.isFinite(value);
const text = (value: unknown, maximum: number) => typeof value === 'string' && [...value.trim()].length >= 1 && [...value.trim()].length <= maximum;

export function naturalEditRequest(value: unknown) {
  const invalid = () => new HttpError(400, 'INVALID_EDIT_REQUEST', '편집 요청과 현재 편집 상태를 확인해 주세요.');
  if (!record(value) || Object.keys(value).some(key => !['instruction', 'current'].includes(key)) || !text(value.instruction, 2000)) throw invalid();
  const input = value.current === undefined ? {} : value.current;
  if (!record(input) || Object.values(input).some(item => item !== null && typeof item === 'object')) throw invalid();
  const current = Object.fromEntries(Object.entries(input).filter(([key]) => CONTEXT_FIELDS.includes(key)));
  for (const [key, item] of Object.entries(current)) {
    const valid = key === 'subtitlePosition' ? typeof item === 'string' && POSITIONS.includes(item)
      : key === 'aspectRatio' ? typeof item === 'string' && RATIOS.includes(item)
        : finite(item) && (key === 'subtitleSize' ? item >= 16 && item <= 48 : key === 'start' ? item >= 0 : item > 0);
    if (!valid) throw invalid();
  }
  if (finite(current.start) && finite(current.end) && current.start >= current.end) throw invalid();
  const sourceDuration = current.sourceDuration;
  if (finite(sourceDuration) && [current.start, current.end].some(item => finite(item) && item > sourceDuration)) throw invalid();
  return { instruction: (value.instruction as string).trim(), current };
}

export function naturalEditCommand(payload: Record<string, unknown>, sourceDuration?: unknown) {
  const invalid = () => new HttpError(502, 'EDIT_COMMAND_INVALID', '자연어 편집 결과 형식을 확인하지 못했습니다.');
  if (Object.keys(payload).some(key => !COMMAND_FIELDS.includes(key)) || !text(payload.summary, 200) || !text(payload.value, 20) || typeof payload.needsConfirmation !== 'boolean') throw invalid();
  if (payload.clarification !== undefined && payload.clarification !== null && !text(payload.clarification, 200)) throw invalid();
  if (payload.needsConfirmation && !text(payload.clarification, 200)) throw invalid();
  const target = payload.target; const property = payload.property; const value = (payload.value as string).trim();
  let supported = target === 'subtitle' && (property === 'position' && POSITIONS.includes(value) || property === 'size' && ['increase', 'decrease'].includes(value))
    || ['video', 'canvas'].includes(target as string) && property === 'aspectRatio' && RATIOS.includes(value);
  const start = payload.startSeconds; const end = payload.endSeconds;
  if (target === 'clip' && property === 'range' && value === 'custom') {
    supported = finite(start) && finite(end) && start >= 0 && start < end && validSpan(start, end) && (!finite(sourceDuration) || end <= sourceDuration);
  } else if (start !== undefined && start !== null || end !== undefined && end !== null) supported = false;
  if (!supported) throw invalid();
  return { ...payload, value, summary: (payload.summary as string).trim(),
    ...(typeof payload.clarification === 'string' && { clarification: payload.clarification.trim() }) };
}
