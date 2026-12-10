import type { EditState } from './types';
import type { FullSource } from './full-tracking-model';
import { validClipSpan } from './lib';

export interface InformationBox { x: number; y: number; width: number; height: number }
export interface InformationInterval { start: number; end: number }
export interface InformationAnalysis {
  version: 1; id: string; sourceUploadId: string; sourceGeneration: string;
  startSeconds: number; endSeconds: number; state: 'completed' | 'partial';
  coverage: InformationInterval[];
  regions: Array<InformationInterval & { id: string; kind: 'slide' | 'board' | 'screen'; box: InformationBox; confidence: number }>;
  failedRanges: Array<InformationInterval & { code: string }>;
  subjectRegions?: Array<InformationInterval & { box: InformationBox }>;
}
const object = (value: unknown): Record<string, unknown> => {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('자료 분석 응답을 확인하지 못했어요.');
  return value as Record<string, unknown>;
};
const number = (value: unknown): number => {
  if (typeof value !== 'number' || !Number.isFinite(value)) throw new Error('자료 좌표를 확인하지 못했어요.');
  return value;
};
function box(value: unknown): InformationBox {
  const row = object(value), x = number(row.x), y = number(row.y), width = number(row.width), height = number(row.height);
  if (x < 0 || y < 0 || width <= 0 || height <= 0 || x + width > 1 || y + height > 1) throw new Error('자료 영역이 원본을 벗어났어요.');
  return { x, y, width, height };
}
export function parseInformationAnalysis(value: unknown, span: 'clip' | 'window' = 'clip'): InformationAnalysis {
  const row = object(value), start = number(row.startSeconds), end = number(row.endSeconds);
  if (row.version !== 1 || typeof row.id !== 'string' || !row.id || typeof row.sourceUploadId !== 'string' || !row.sourceUploadId
    || typeof row.sourceGeneration !== 'string' || !row.sourceGeneration || !['completed', 'partial'].includes(String(row.state))
    || start < 0 || (span === 'clip' ? !validClipSpan(start, end) : end <= start || end - start > 60)) throw new Error('자료 분석 버전과 구간을 확인해 주세요.');
  const rows = (value: unknown, maximum: number): Array<Record<string, unknown> & InformationInterval> => {
    if (!Array.isArray(value) || value.length > maximum) throw new Error('자료 분석 구간을 확인하지 못했어요.');
    return value.map(raw => {
      const item = object(raw), a = number(item.start), b = number(item.end);
      if (a < start || b > end || a >= b) throw new Error('자료 근거가 분석 구간을 벗어났어요.');
      return { ...item, start: a, end: b };
    });
  };
  const coverage = rows(row.coverage, 120).map(({ start, end }) => ({ start, end }));
  const regions = rows(row.regions, 120).map(item => {
    const confidence = number(item.confidence);
    if (typeof item.id !== 'string' || !item.id || !['slide', 'board', 'screen'].includes(String(item.kind)) || confidence < 0 || confidence > 1) throw new Error('자료 검출 근거를 확인하지 못했어요.');
    return { id: item.id, kind: item.kind as 'slide' | 'board' | 'screen', start: item.start, end: item.end, box: box(item.box), confidence };
  });
  const failedRanges = rows(row.failedRanges, 120).map(item => {
    if (typeof item.code !== 'string' || !item.code) throw new Error('자료 분석 오류를 확인하지 못했어요.');
    return { start: item.start, end: item.end, code: item.code };
  });
  const subjectRegions = row.subjectRegions === undefined ? undefined : rows(row.subjectRegions, 240).map(item => ({ start: item.start, end: item.end, box: box(item.box) }));
  return { version: 1, id: row.id, sourceUploadId: row.sourceUploadId, sourceGeneration: row.sourceGeneration,
    startSeconds: start, endSeconds: end, state: row.state as InformationAnalysis['state'], coverage, regions, failedRanges, ...(subjectRegions ? { subjectRegions } : {}) };
}
export function informationMatches(analysis: InformationAnalysis | null, source: FullSource | null, edit: Pick<EditState, 'start' | 'end'>) {
  return !!analysis && !!source && analysis.sourceUploadId === source.uploadId && analysis.sourceGeneration === source.generation
    && analysis.startSeconds === edit.start && analysis.endSeconds === edit.end;
}
export function informationFrame(analysis: InformationAnalysis, layout: 'material' | 'split', time: number) {
  const contains = (item: InformationInterval) => item.start <= time && time < item.end;
  const covered = analysis.coverage.some(contains) && !analysis.failedRanges.some(contains);
  const material = covered ? analysis.regions.find(contains)?.box : undefined;
  const subject = analysis.subjectRegions?.find(contains)?.box;
  if (!material) return { mode: 'full' as const, material: null, subject: null, reason: '이 시각의 자료 영역이 확인되지 않아 원본 전체를 표시합니다.' };
  if (layout === 'split' && subject) return { mode: 'split' as const, material, subject, reason: '' };
  return { mode: 'material' as const, material, subject: null, reason: layout === 'split' ? '이 시각의 피사체 위치가 없어 자료 중심으로 표시합니다.' : '' };
}
export function informationSlots(subtitles: boolean) {
  const height = 1920, available = Math.floor(height * (subtitles ? .88 : 1) / 2) * 2, top = Math.floor(height * .6 / 2) * 2;
  return { width: 1080, height, available, top, bottom: available - top };
}
export function drawInformationFrame(context: CanvasRenderingContext2D, video: HTMLVideoElement, analysis: InformationAnalysis,
  layout: 'material' | 'split', subtitles: boolean, time: number) {
  const slots = informationSlots(subtitles), current = informationFrame(analysis, layout, time);
  context.fillStyle = '#000'; context.fillRect(0, 0, slots.width, slots.height);
  if (!video.videoWidth || !video.videoHeight || video.readyState < 2) return;
  const draw = (box: InformationBox | null, y: number, height: number, contain: boolean) => {
    const source = box ?? { x: 0, y: 0, width: 1, height: 1 };
    const sx = Math.floor(video.videoWidth * source.x / 2) * 2, sy = Math.floor(video.videoHeight * source.y / 2) * 2;
    const sw = Math.max(2, Math.floor(video.videoWidth * source.width / 2) * 2), sh = Math.max(2, Math.floor(video.videoHeight * source.height / 2) * 2);
    const factor = contain ? Math.min(slots.width / sw, height / sh) : Math.max(slots.width / sw, height / sh);
    const width = sw * factor, scaledHeight = sh * factor;
    context.save(); context.beginPath(); context.rect(0, y, slots.width, height); context.clip();
    context.drawImage(video, sx, sy, sw, sh, (slots.width - width) / 2, y + (height - scaledHeight) / 2, width, scaledHeight);
    context.restore();
  };
  if (current.mode === 'split') { draw(current.material, 0, slots.top, true); draw(current.subject, slots.top, slots.bottom, false); }
  else draw(current.material, 0, slots.available, true);
}
