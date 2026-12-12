import { afterEach, describe, expect, it, vi } from 'vitest';
afterEach(() => { vi.unstubAllEnvs(); vi.unstubAllGlobals(); vi.resetModules(); });
import { parseMediaConfig, renderEditIssue, renderSubtitle, renderPayload } from './media-render';
import { manualEdit } from '../workspace-model';
const config = { protocol: 'mp4-v1', enabled: true, mode: 'cloud', maxClipSeconds: 60, maxOutputBytes: 134217728, processingTimeoutSeconds: 120, totalTimeoutSeconds: 180, layouts: ['full', 'speaker'] };
const edit = { ...manualEdit(120, '수동 문구'), start: 10, end: 40, cropX: 50, cropY: 50, subtitleVisible: false };
describe('MP4 capability and snapshot contract', () => {
  it('accepts disabled but valid config and rejects old or partially supported contracts', () => {
    expect(parseMediaConfig({ ...config, enabled: false }).enabled).toBe(false);
    for (const patch of [{ protocol: 'old' }, { totalTimeoutSeconds: 0 }, { maxOutputBytes: Infinity }, { layouts: ['material'] }, { enabled: 'true' }]) expect(() => parseMediaConfig({ ...config, ...patch })).toThrow();
  });
  it('renders subtitle OFF without transcription, even when transcription failed', () => {
    expect(renderSubtitle(edit, { content: '', available: false, loading: true, error: 'not found' })).toEqual({ mode: 'off', content: '', issue: null });
  });
  it('uses saved manual text only when no stored transcript exists, and names the mode', () => {
    const subtitle = renderSubtitle({ ...edit, subtitleVisible: true }, { content: '', available: false, loading: false, hasTranscript: false });
    expect(subtitle.mode).toBe('manual'); expect(subtitle.content).toContain('00:00:00,000 --> 00:00:30,000'); expect(subtitle.content).toContain('수동 문구');
    expect(renderSubtitle({ ...edit, subtitleVisible: true }, { content: '', available: false, loading: false, hasTranscript: true, error: 'wrong source' }).issue).toBe('wrong source');
  });
  it('rejects unsupported visual changes and visible word highlighting before rendering', () => {
    expect(renderEditIssue(edit)).toBeNull();
    for (const patch of [{ layout: 'split' as const }, { cropX: 40 }, { scale: 1.1 }, { end: 35 }, { subtitleVisible: true, subtitleHighlightKeywords: ['골'] }]) expect(renderEditIssue({ ...edit, ...patch })).toBeTruthy();
    expect(renderEditIssue({ ...edit, subtitleHighlightKeywords: ['골'] })).toBeNull();
  });
  it('allows manual position and zoom only when the cloud renderer advertises it', () => {
    const manual = { ...edit, cropX: 20, cropY: 75, scale: 1.5 };
    const parsed = parseMediaConfig({ ...config, manualCropVersion: 1 });
    expect(renderEditIssue(manual, parseMediaConfig(config))).toContain('위치·확대');
    expect(renderEditIssue(manual, parsed)).toBeNull();
    expect(renderEditIssue({ ...manual, layout: 'speaker' }, parsed)).toBeNull();
    expect(renderEditIssue({ ...manual, layout: 'split', informationAnalysisId: 'a', aspectRatio: '9:16' }, { ...parsed, informationLayoutVersion: 1 })).toContain('가운데·1배');
    expect(() => parseMediaConfig({ ...config, manualCropVersion: 2 })).toThrow();
  });
  it('cloud requests bind only stored clip/source/edit while local requests retain the raw contract', () => {
    const clip = { id: 'clip-1', title: '클립', edit, createdAt: '', updatedAt: '' };
    const source = { uploadId: 'source-1', generation: '17' };
    expect(renderPayload('cloud', clip, source, '')).toEqual({ clipId: 'clip-1', sourceUploadId: 'source-1', sourceGeneration: '17', edit });
    expect(renderPayload('local', clip, null, '')).toMatchObject({ startSeconds: 10, endSeconds: 40, subtitleVisible: false, layout: edit.layout });
    expect(() => renderPayload('cloud', clip, null, '')).toThrow();
  });
});

describe('authenticated MP4 service flow', () => {
  it('requires the runtime contract and sends the pinned cloud clip/source/edit snapshot', async () => {
    vi.stubEnv('VITE_MP4_RENDER_ENABLED', 'true'); vi.resetModules();
    const fetcher = vi.fn().mockResolvedValueOnce(new Response(JSON.stringify(config), { headers: { 'content-type': 'application/json' } }))
      .mockResolvedValueOnce(new Response(JSON.stringify({ csrfToken: 'test' }), { headers: { 'content-type': 'application/json' } }))
      .mockResolvedValueOnce(new Response('mp4', { headers: { 'content-type': 'video/mp4', 'X-Horubak-Render-Protocol': 'mp4-v1', 'X-Horubak-Render-Bytes': '3' } }));
    vi.stubGlobal('fetch', fetcher); const media = await import('./media-render');
    const capabilities = await media.mediaConfig();
    const clip = { id: 'saved-clip', title: '제목', edit, createdAt: '', updatedAt: '' }; const abort = new AbortController();
    expect((await media.renderVideo('project', capabilities, clip, { uploadId: 'upload-2', generation: '91' }, '', abort.signal)).size).toBe(3);
    const call = fetcher.mock.calls[2]; expect(call[0]).toBe('/api/projects/project/render');
    expect(JSON.parse(call[1].body)).toEqual({ clipId: clip.id, sourceUploadId: 'upload-2', sourceGeneration: '91', edit });
    expect(new Headers(call[1].headers).get('X-CSRF-Token')).toBe('test'); expect(call[1].credentials).toBe('same-origin');
  });
  it('does not request configuration or a render with a non-true build flag', async () => {
    vi.stubEnv('VITE_MP4_RENDER_ENABLED', 'TRUE'); vi.resetModules(); const fetcher = vi.fn(); vi.stubGlobal('fetch', fetcher);
    const media = await import('./media-render'); await expect(media.mediaConfig()).rejects.toMatchObject({ code: 'MP4_RENDER_NOT_CONNECTED' });
    expect(fetcher).not.toHaveBeenCalled();
  });
});

it('keeps exact decimal 30/60 second clip endpoints renderable and refuses actual overrun', () => {
  expect(renderEditIssue({ ...edit, start: 14.001, end: 44.001 })).toBeNull();
  expect(renderEditIssue({ ...edit, start: 14.001, end: 74.001 })).toBeNull();
  expect(renderEditIssue({ ...edit, start: 14.001, end: 44.00099999999999 })).toBeTruthy();
  expect(renderEditIssue({ ...edit, start: 14.001, end: 74.00100000000002 })).toBeTruthy();
});
