import type { CSSProperties } from 'react';
import type { EditState } from './types';
import { validClipSpan } from './lib';

/** Displayed-source normalized coordinates, sampled once for each 30 fps output frame. */
export interface CropFrame { x: number; y: number; width: number; height: number; mode: 'crop' | 'full'; reason?: string }
export interface CropPlan { version: 1; sourceWidth: number; sourceHeight: number; startSeconds: number; endSeconds: number; fps: 30; frames: CropFrame[] }
export interface CropPlanResult { plan: CropPlan; fingerprint: string }
const invalid = () => new Error('자동 구도 응답을 확인하지 못했어요. 다시 불러와 주세요.');
const record = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);
/** Frame count uses serialized decimal endpoints exactly, independently of timestamp sampling tolerance. */
export function cropFrameCount(start: number, end: number): number {
  if (start < 0 || !validClipSpan(start, end)) throw invalid();
  const decimal = (value: number) => {
    const [coefficient, exponent = '0'] = String(value).split(/e/i);
    const [whole, fraction = ''] = coefficient.split('.');
    return { integer: BigInt(whole + fraction), exponent: Number(exponent) - fraction.length };
  };
  const a = decimal(start), b = decimal(end), exponent = Math.min(a.exponent, b.exponent, 0);
  const units = 10n ** BigInt(-exponent);
  const span = b.integer * 10n ** BigInt(b.exponent - exponent) - a.integer * 10n ** BigInt(a.exponent - exponent);
  return Number((span * 30n + units - 1n) / units);
}
export function parseCropPlan(value: unknown, edit: Pick<EditState, 'start' | 'end'>): CropPlanResult {
  if (!record(value) || !record(value.plan) || typeof value.fingerprint !== 'string' || !/^[a-f0-9]{64}$/.test(value.fingerprint)) throw invalid();
  const p = value.plan;
  if (p.version !== 1 || p.fps !== 30 || !Number.isSafeInteger(p.sourceWidth) || !Number.isSafeInteger(p.sourceHeight)
    || Number(p.sourceWidth) < 2 || Number(p.sourceHeight) < 2 || Number(p.sourceWidth) > 4096 || Number(p.sourceHeight) > 4096
    || p.startSeconds !== edit.start || p.endSeconds !== edit.end || !Number.isFinite(edit.start) || !Number.isFinite(edit.end)
    || edit.start < 0 || !validClipSpan(edit.start, edit.end) || !Array.isArray(p.frames)
    || p.frames.length !== cropFrameCount(edit.start, edit.end) || p.frames.length > 1800) throw invalid();
  for (const frame of p.frames) {
    if (!record(frame) || !['crop', 'full'].includes(String(frame.mode))
      || ![frame.x, frame.y, frame.width, frame.height].every(v => typeof v === 'number' && Number.isFinite(v))
      || Number(frame.x) < 0 || Number(frame.y) < 0 || Number(frame.width) <= 0 || Number(frame.height) <= 0
      || Number(frame.x) + Number(frame.width) > 1 + 1e-8 || Number(frame.y) + Number(frame.height) > 1 + 1e-8
      || frame.reason !== undefined && (typeof frame.reason !== 'string' || frame.reason.length > 120)) throw invalid();
    if (frame.mode === 'full' && (frame.x !== 0 || frame.y !== 0 || frame.width !== 1 || frame.height !== 1)) throw invalid();
  }
  return value as unknown as CropPlanResult;
}
export function cropFrameIndex(plan: CropPlan, mediaTime: number): number {
  // Native source frames use the next plan sample; 1e-4 frame units covers microsecond PTS rounding.
  return Math.max(0, Math.min(plan.frames.length - 1, Math.ceil((mediaTime - plan.startSeconds) * plan.fps - 1e-4)));
}
export function cropFrameAt(plan: CropPlan, mediaTime: number): CropFrame {
  return plan.frames[cropFrameIndex(plan, Number.isFinite(mediaTime) ? mediaTime : plan.startSeconds)];
}
export function cropVideoStyle(frame: CropFrame): CSSProperties {
  return frame.mode === 'full' ? { position: 'absolute', left: 0, top: 0, width: '100%', height: '100%', objectFit: 'contain', objectPosition: '50% 50%' }
    : { position: 'absolute', left: `${-frame.x / frame.width * 100}%`, top: `${-frame.y / frame.height * 100}%`,
      width: `${100 / frame.width}%`, height: `${100 / frame.height}%`, maxWidth: 'none', objectFit: 'fill', objectPosition: '50% 50%' };
}
export function autoCropEditIssue(edit: EditState): string | null {
  if (!edit.autoCrop) return null;
  return (edit.aspectRatio ?? '9:16') !== '9:16' || !['speaker', 'full'].includes(edit.layout)
    ? '자동 구도는 피사체 중심·원본 전체의 9:16 단일 클립을 지원해요.' : null;
}
