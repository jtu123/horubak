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

describe('background render jobs', () => {
  const json = (value: unknown, status = 200) => new Response(JSON.stringify(value), { status, headers: { 'content-type': 'application/json' } });
  const job = (changes: Record<string, unknown>) => ({ id: 'job-1', kind: 'single', clipId: 'saved-clip', displayName: '제목.mp4', state: 'queued', stage: 'queued', progress: 0,
    error: null, resultId: null, downloadUrl: null, createdAt: '', updatedAt: '', finishedAt: null, ...changes });
  /** URL별 응답 순서를 정해 두는 가짜 서버. */
  function server(statuses: Record<string, unknown>[]) {
    const calls: { url: string; init: RequestInit }[] = [];
    const fetcher = vi.fn(async (url: string, init: RequestInit = {}) => {
      calls.push({ url, init });
      if (url === '/api/auth/csrf') return json({ csrfToken: 'test' });
      if (url === '/api/projects/project/render-jobs') return json({ job: job({}), reused: false }, 202);
      if (url === '/api/projects/project/render-jobs/job-1') return json({ job: job(statuses.shift() ?? {}) });
      if (url === '/api/projects/project/render-jobs/job-1/cancel') return json({ job: job({ state: 'cancelled', stage: 'cancelled' }) });
      if (url === '/api/projects/project/render-results/result-1/download') return new Response('mp4', { headers: { 'content-type': 'video/mp4' } });
      return json({ code: 'UNEXPECTED', message: url }, 500);
    });
    vi.stubGlobal('fetch', fetcher);
    return calls;
  }
  const clip = { id: 'saved-clip', title: '제목', edit, createdAt: '', updatedAt: '' };
  const cloud = { ...config, renderJobVersion: 1 as const };
  afterEach(() => { vi.useRealTimers(); });

  it('creates a job, reports each stage, and downloads the stored result', async () => {
    vi.stubEnv('VITE_MP4_RENDER_ENABLED', 'true'); vi.resetModules(); vi.useFakeTimers();
    const calls = server([{ state: 'running', stage: 'encoding', progress: 0.5 },
      { state: 'completed', stage: 'completed', progress: 1, resultId: 'result-1', downloadUrl: '/api/projects/project/render-results/result-1/download' }]);
    const media = await import('./media-render');
    const seen: string[] = [];
    const pending = media.renderVideo('project', media.parseMediaConfig(cloud), clip, { uploadId: 'upload-2', generation: '91' }, '', new AbortController().signal, undefined,
      value => seen.push(media.renderJobMessage(value)));
    await vi.advanceTimersByTimeAsync(4000);
    expect((await pending).size).toBe(3);
    expect(seen).toEqual(['출력 대기 중… 앞선 출력이 끝나면 시작해요', '영상 인코딩 중… 50%', '출력 완료']);
    const create = calls.find(call => call.url === '/api/projects/project/render-jobs')!;
    expect(JSON.parse(String(create.init.body))).toEqual({ kind: 'single', clipId: clip.id, sourceUploadId: 'upload-2', sourceGeneration: '91', edit });
    expect(calls.some(call => call.url.endsWith('/render'))).toBe(false);
  });

  it('shows the server failure reason and only cancels the server job on an explicit user cancel', async () => {
    vi.stubEnv('VITE_MP4_RENDER_ENABLED', 'true'); vi.resetModules(); vi.useFakeTimers();
    let calls = server([{ state: 'failed', stage: 'failed', error: { code: 'SOURCE_NOT_FOUND', message: '원본 영상을 찾을 수 없습니다.' } }]);
    let media = await import('./media-render');
    const failed = expect(media.renderVideo('project', media.parseMediaConfig(cloud), clip, { uploadId: 'u', generation: '1' }, '', new AbortController().signal))
      .rejects.toMatchObject({ code: 'SOURCE_NOT_FOUND', message: '원본 영상을 찾을 수 없습니다.' });
    await vi.advanceTimersByTimeAsync(2000); await failed;

    calls = server([{ state: 'running', stage: 'encoding', progress: 0.1 }]);
    const detached = new AbortController();
    const leaving = media.renderVideo('project', media.parseMediaConfig(cloud), clip, { uploadId: 'u', generation: '1' }, '', detached.signal).catch(() => 'stopped');
    await vi.advanceTimersByTimeAsync(10); detached.abort();
    expect(await leaving).toBe('stopped');
    expect(calls.some(call => call.url.endsWith('/cancel'))).toBe(false);

    vi.resetModules(); media = await import('./media-render');
    calls = server([{ state: 'running', stage: 'encoding', progress: 0.1 }]);
    const user = new AbortController();
    const cancelled = media.renderVideo('project', media.parseMediaConfig(cloud), clip, { uploadId: 'u', generation: '1' }, '', user.signal).catch(() => 'stopped');
    await vi.advanceTimersByTimeAsync(10); user.abort(media.USER_CANCEL);
    expect(await cancelled).toBe('stopped');
    await vi.advanceTimersByTimeAsync(10);
    expect(calls.some(call => call.url === '/api/projects/project/render-jobs/job-1/cancel')).toBe(true);
  });

  it('accepts the background capability only as version 1', () => {
    expect(parseMediaConfig({ ...config, renderJobVersion: 1 }).renderJobVersion).toBe(1);
    expect(() => parseMediaConfig({ ...config, renderJobVersion: 2 })).toThrow();
  });
});
