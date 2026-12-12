import { HttpError } from './security.js';

export const MEDIA_PROTOCOL = 'mp4-v1';
export const MAX_RENDER_BYTES = 128 * 1024 * 1024;
export const RENDER_TOTAL_MS = 180_000;
export const ASSEMBLY_TOTAL_MS = 960_000;
export const assemblyCapability = { version: 1, maxClips: 20, maxSeconds: 1200, maxOutputBytes: MAX_RENDER_BYTES,
  maxTemporaryBytes: 256 * 1024 * 1024, processingTimeoutSeconds: 900, totalTimeoutSeconds: 960 } as const;
export const mediaConfig = (mode: 'cloud' | 'local', enabled = true) => ({ protocol: MEDIA_PROTOCOL, enabled, mode,
  maxClipSeconds: 60, maxOutputBytes: MAX_RENDER_BYTES, processingTimeoutSeconds: 120, totalTimeoutSeconds: 180, layouts: ['full', 'speaker'] });

export function checkedMediaConfig(input: Record<string, unknown>) {
  const expected = mediaConfig('cloud');
  if (typeof input.enabled !== 'boolean' || Object.entries(expected).some(([key, value]) => key !== 'enabled' && JSON.stringify(input[key]) !== JSON.stringify(value))) {
    throw new HttpError(502, 'MEDIA_CONFIG_INVALID', '출력 서버의 연결 규격이 맞지 않습니다.');
  }
  const assembly = input.assembly;
  if (input.autoCropVersion !== undefined && input.autoCropVersion !== 1
    || input.manualCropVersion !== undefined && input.manualCropVersion !== 1
    || input.renderJobVersion !== undefined && input.renderJobVersion !== 1
    || input.informationLayoutVersion !== undefined && input.informationLayoutVersion !== 1
    || input.wordHighlightVersion !== undefined && input.wordHighlightVersion !== 1
    || assembly !== undefined && (!assembly || typeof assembly !== 'object' || Array.isArray(assembly)
      || Object.keys(assembly).length !== Object.keys(assemblyCapability).length
      || Object.entries(assemblyCapability).some(([key, value]) => (assembly as Record<string, unknown>)[key] !== value))) {
    throw new HttpError(502, 'MEDIA_CONFIG_INVALID', '출력 서버의 연결 규격이 맞지 않습니다.');
  }
  return { ...expected, enabled: input.enabled,
    ...(input.autoCropVersion === 1 ? { autoCropVersion: 1 as const } : {}),
    ...(input.manualCropVersion === 1 ? { manualCropVersion: 1 as const } : {}),
    ...(input.renderJobVersion === 1 ? { renderJobVersion: 1 as const } : {}),
    ...(input.wordHighlightVersion === 1 ? { wordHighlightVersion: 1 as const } : {}),
    ...(input.informationLayoutVersion === 1 ? { informationLayoutVersion: 1 as const } : {}),
    ...(input.assembly !== undefined ? { assembly: assemblyCapability } : {}) };
}

const invalid = () => new HttpError(422, 'MEDIA_RENDER_INVALID', '클립 구간과 자막 설정을 확인해 주세요.');
export function record(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw invalid();
  return value as Record<string, unknown>;
}
function number(value: unknown): number { if (typeof value !== 'number' || !Number.isFinite(value)) throw invalid(); return value; }
function boolean(value: unknown): boolean { if (typeof value !== 'boolean') throw invalid(); return value; }
function text(value: unknown, maximum: number): string {
  if (typeof value !== 'string' || value.length > maximum || /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/.test(value)) throw invalid();
  return value;
}
function choice(value: unknown, values: string[]): string { if (typeof value !== 'string' || !values.includes(value)) throw invalid(); return value; }

// Compare JSON decimal endpoints without introducing binary subtraction error.
// Source bounds are separately strict; this does not admit out-of-source times.
export function validSpan(start: number, end: number, minimum = 30, maximum = 60) {
  const decimal = (value: number) => {
    const [coefficient, exponent = '0'] = String(value).split(/e/i);
    const [whole, fraction = ''] = coefficient!.split('.');
    return { integer: BigInt(whole! + fraction), exponent: Number(exponent) - fraction.length };
  };
  const a = decimal(start), b = decimal(end), exponent = Math.min(a.exponent, b.exponent, 0);
  const span = b.integer * 10n ** BigInt(b.exponent - exponent) - a.integer * 10n ** BigInt(a.exponent - exponent);
  const unit = 10n ** BigInt(-exponent);
  return span >= BigInt(minimum) * unit && span <= BigInt(maximum) * unit;
}

export function autoCropEdit(value: unknown): {version:1; jobId:string}|undefined {
  if(value === undefined) return undefined;
  const auto=record(value);
  if(Object.keys(auto).length!==2||auto.version!==1||typeof auto.jobId!=='string'||!/^[a-f0-9]{8}-[a-f0-9]{4}-[1-5][a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/i.test(auto.jobId)) throw invalid();
  return {version:1,jobId:auto.jobId};
}
export function renderEdit(input: unknown, sourceDuration: number, extended = false) {
  const edit = record(input), startSeconds = number(edit.start), endSeconds = number(edit.end);
  if (!Number.isFinite(sourceDuration) || sourceDuration <= 0 || startSeconds < 0 || endSeconds > sourceDuration || !validSpan(startSeconds, endSeconds)) throw invalid();
  const autoCrop=autoCropEdit(edit.autoCrop);
  if(autoCrop&&(edit.aspectRatio??'9:16')!=='9:16') throw new HttpError(422,'UNSUPPORTED_RENDER_EDIT','자동 구도는 단일 9:16 클립에서 지원합니다.');
  const subtitleVisible = boolean(edit.subtitleVisible ?? true);
  const subtitleHighlightKeywords = edit.subtitleHighlightKeywords ?? [];
  if (!Array.isArray(subtitleHighlightKeywords) || subtitleHighlightKeywords.length > 100 || subtitleHighlightKeywords.some(item => typeof item !== 'string' || item.length > 200)) throw invalid();
  const result = {
    startSeconds, endSeconds, ...(autoCrop?{autoCrop}:{}), subtitle: text(edit.subtitle ?? '', 10_000), subtitleVisible,
    subtitleSize: number(edit.subtitleSize ?? 26), subtitleColor: text(edit.subtitleColor ?? '#ffffff', 7),
    subtitleBold: boolean(edit.subtitleBold ?? true), subtitlePosition: choice(edit.subtitlePosition ?? 'bottom', ['top', 'center', 'bottom']),
    subtitleHighlightKeywords, subtitleHighlightColor: text(edit.subtitleHighlightColor ?? '#ffe18b', 7),
    subtitleWordHighlight: boolean(edit.subtitleWordHighlight ?? false),
    cropX: number(edit.cropX ?? 50), cropY: number(edit.cropY ?? 50), scale: number(edit.scale ?? 1),
    ...(edit.informationAnalysisId !== undefined ? { informationAnalysisId: text(edit.informationAnalysisId, 100) } : {}),
    layout: choice(edit.layout ?? 'speaker', ['speaker', 'full', 'material', 'split']), aspectRatio: choice(edit.aspectRatio ?? '9:16', ['9:16', '16:9', '1:1', '4:5']),
  };
  if (!Number.isInteger(result.subtitleSize) || result.subtitleSize < 8 || result.subtitleSize > 96 || !/^#[0-9a-f]{6}$/i.test(result.subtitleColor) || !/^#[0-9a-f]{6}$/i.test(result.subtitleHighlightColor)) throw invalid();
  const information = ['material','split'].includes(result.layout);
  if (autoCrop && information) throw new HttpError(422, 'UNSUPPORTED_RENDER_EDIT', '자료·분할 화면에서는 자동 구도를 끈 뒤 출력해 주세요.');
  if (information && result.subtitleVisible && result.subtitlePosition !== 'bottom') throw new HttpError(422, 'UNSUPPORTED_RENDER_EDIT', '자료 화면의 자막은 아래쪽에 배치해 주세요.');
  if (information && (typeof result.informationAnalysisId !== 'string' || !/^[a-f0-9-]{36}$/.test(result.informationAnalysisId) || result.aspectRatio !== '9:16')) throw invalid();
  if (!autoCrop && manualCrop(result) && (information || !(result.cropX >= 0 && result.cropX <= 100 && result.cropY >= 0 && result.cropY <= 100 && result.scale >= 1 && result.scale <= 2))) {
    throw new HttpError(422, 'UNSUPPORTED_RENDER_EDIT', '위치는 0~100%, 확대는 1~2배 안에서 원본 전체·피사체 중심 화면에만 적용할 수 있습니다.');
  }
  if (!information && !['full', 'speaker'].includes(result.layout) || !extended && subtitleVisible && (subtitleHighlightKeywords.length || result.subtitleWordHighlight)) {
    throw new HttpError(422, 'UNSUPPORTED_RENDER_EDIT', '현재 출력은 원본 전체·피사체 중심 화면과 기본 자막을 지원합니다. 단어 강조를 끈 뒤 다시 시도해 주세요.');
  }
  return result;
}
export type RenderEdit = ReturnType<typeof renderEdit>;
/** 미리보기의 수동 위치·확대가 기본값(가운데, 1배)과 다른지. */
export const manualCrop = (edit: { cropX: number; cropY: number; scale: number; autoCrop?: unknown }) =>
  !edit.autoCrop && (edit.cropX !== 50 || edit.cropY !== 50 || edit.scale !== 1);

const timestamp = (seconds: number) => {
  const ms = Math.floor(seconds * 1000);
  return `${String(Math.floor(ms / 3600000)).padStart(2, '0')}:${String(Math.floor(ms / 60000) % 60).padStart(2, '0')}:${String(Math.floor(ms / 1000) % 60).padStart(2, '0')},${String(ms % 1000).padStart(3, '0')}`;
};
function srtTime(value: string) {
  const match = /^(\d{2}):([0-5]\d):([0-5]\d),(\d{3})$/.exec(value);
  if (!match) throw invalid();
  return Number(match[1]) * 3600 + Number(match[2]) * 60 + Number(match[3]) + Number(match[4]) / 1000;
}
export function renderCaptions(input: unknown, edit: Pick<RenderEdit, 'subtitleVisible' | 'startSeconds' | 'endSeconds' | 'subtitle'>): string {
  if (!edit.subtitleVisible) return '';
  const duration = edit.endSeconds - edit.startSeconds;
  const source = input === undefined ? edit.subtitle.trim() ? `1\n00:00:00,000 --> ${timestamp(duration)}\n${edit.subtitle}\n` : '' : text(input, 200_000);
  if (!source.trim()) return '';
  if (source.includes('{\\')) throw new HttpError(422, 'UNSUPPORTED_RENDER_EDIT', '자막의 직접 스타일 명령은 지원하지 않습니다.');
  const blocks = source.replace(/\r\n/g, '\n').trim().split(/\n[ \t]*\n/);
  if (blocks.length > 1000) throw invalid();
  let previous = -1;
  for (const block of blocks) {
    const lines = block.split('\n'), match = /^(\d{2}:\d{2}:\d{2},\d{3}) --> (\d{2}:\d{2}:\d{2},\d{3})$/.exec(lines[1] ?? '');
    if (!/^\d{1,4}$/.test(lines[0] ?? '') || !match || lines.length < 3) throw invalid();
    const start = srtTime(match[1]!), end = srtTime(match[2]!);
    if (start < previous || start < 0 || end <= start || end > duration) throw invalid();
    previous = start;
  }
  return source;
}
