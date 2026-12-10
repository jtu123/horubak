import { describe, expect, it } from 'vitest';
import { manualEdit, normalizeProject } from '../workspace-model';
import { rememberEdit, stepEditHistory } from '../edit-history';
import { parseMediaConfig, renderEditIssue, renderPayload } from './media-render';
import type { Clip } from '../types';
const jobId = '11111111-1111-4111-8111-111111111111';
const config = { protocol: 'mp4-v1', enabled: true, mode: 'cloud', maxClipSeconds: 60, maxOutputBytes: 134217728,
  processingTimeoutSeconds: 120, totalTimeoutSeconds: 180, layouts: ['full', 'speaker'] };
const edit = { ...manualEdit(120), aspectRatio: '9:16' as const, subtitleVisible: false, cropX: 20, cropY: 45, scale: 1.4, autoCrop: { version: 1 as const, jobId } };
const clip: Clip = { id: 'clip', title: 'crop', edit, createdAt: '', updatedAt: '' };
describe('automatic crop saved-edit and rendering contract', () => {
  it('requires an advertised compatible renderer without discarding saved manual coordinates', () => {
    expect(renderEditIssue(edit, parseMediaConfig(config))).toContain('자동 구도');
    expect(renderEditIssue(edit, parseMediaConfig({ ...config, autoCropVersion: 1 }))).toBeNull();
    expect(renderEditIssue({ ...edit, aspectRatio: '16:9' }, parseMediaConfig({ ...config, autoCropVersion: 1 }))).toContain('9:16');
    expect(() => parseMediaConfig({ ...config, autoCropVersion: 2 })).toThrow();
  });
  it('requires saved ACK and the current plan fingerprint before the output request', () => {
    expect(() => renderPayload('cloud', clip, { uploadId: 'source', generation: '1' }, '')).toThrow();
    expect(() => renderPayload('cloud', clip, { uploadId: 'source', generation: '1' }, '', { workspaceVersion: 1, transcript: null })).toThrow();
    const payload = renderPayload('cloud', clip, { uploadId: 'source', generation: '1' }, '', { workspaceVersion: 1, transcript: null, cropPlanFingerprint: 'a'.repeat(64) });
    expect(payload).toMatchObject({ workspaceVersion: 1, transcript: null, cropPlanFingerprint: 'a'.repeat(64), edit });
  });
  it('restores opt-in, manual values and Undo/Redo across normalized saved workspace data', () => {
    const p = normalizeProject({ id: 'p', title: 'p', duration: 120, clips: [clip], activeClipId: clip.id })!;
    expect(p.clips![0].edit).toMatchObject(edit);
    const manual = { ...edit, autoCrop: undefined };
    const history = rememberEdit({}, 'p:clip', edit);
    const undo = stepEditHistory(history, 'p:clip', manual, 'undo');
    expect(undo.edit).toMatchObject(edit);
    const redo = stepEditHistory(undo.histories, 'p:clip', edit, 'redo');
    expect(redo.edit).toMatchObject({ cropX: 20, cropY: 45, scale: 1.4, autoCrop: undefined });
  });
});
