import { afterEach, describe, expect, it, vi } from 'vitest';

afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); vi.unstubAllEnvs(); vi.resetModules(); });

describe('explicit MP4 render connection', () => {
  it.each([undefined, 'false', 'TRUE'])('blocks unconfigured MP4 before CSRF or network requests (flag %s)', async value => {
    vi.stubEnv('VITE_MP4_RENDER_ENABLED', value);
    vi.resetModules();
    const fetcher = vi.fn(); vi.stubGlobal('fetch', fetcher);
    const api = await import('./api');
    expect(api.MP4_RENDER_ENABLED).toBe(false);
    await expect(api.requestBlob('/api/projects/project/render', { method: 'POST', body: '{}' })).rejects.toMatchObject({ code: 'MP4_RENDER_NOT_CONNECTED' });
    expect(fetcher).not.toHaveBeenCalled();
  });
  it('preserves the authenticated local Node renderer path only with an explicit true flag', async () => {
    vi.stubEnv('VITE_MP4_RENDER_ENABLED', 'true'); vi.resetModules();
    const bytes = new Blob(['mp4-test'], { type: 'video/mp4' });
    const fetcher = vi.fn().mockResolvedValueOnce(new Response(JSON.stringify({ csrfToken: 'test-csrf' }), { headers: { 'content-type': 'application/json' } }))
      .mockResolvedValueOnce(new Response(bytes, { headers: { 'content-type': 'video/mp4' } }));
    vi.stubGlobal('fetch', fetcher);
    const api = await import('./api');
    expect(api.MP4_RENDER_ENABLED).toBe(true);
    expect(await (await api.requestBlob('/api/projects/project/render', { method: 'POST', body: '{}' })).text()).toBe('mp4-test');
    expect(fetcher).toHaveBeenCalledTimes(2);
    const options = fetcher.mock.calls[1][1] as RequestInit;
    expect(options.credentials).toBe('same-origin');
    expect(new Headers(options.headers).get('X-CSRF-Token')).toBe('test-csrf');
  });
  it('shows a renderer validation reason instead of claiming every failure is an FFmpeg outage', async () => {
    vi.stubEnv('VITE_MP4_RENDER_ENABLED', 'true'); vi.resetModules();
    vi.stubGlobal('fetch', vi.fn().mockResolvedValueOnce(new Response(JSON.stringify({ csrfToken: 'test-csrf' }), { headers: { 'content-type': 'application/json' } }))
      .mockResolvedValueOnce(new Response(JSON.stringify({ code: 'UNSUPPORTED_RENDER_EDIT', message: '현재 렌더 서버는 중앙 구도만 지원해요.' }), { status: 400, headers: { 'content-type': 'application/json' } })));
    const api = await import('./api');
    await expect(api.requestBlob('/api/projects/project/render', { method: 'POST', body: '{}' })).rejects.toMatchObject({ code: 'UNSUPPORTED_RENDER_EDIT', message: '현재 렌더 서버는 중앙 구도만 지원해요.' });
  });
  it('rejects a successful HTML fallback instead of downloading it as a fake MP4', async () => {
    vi.stubEnv('VITE_MP4_RENDER_ENABLED', 'true'); vi.resetModules();
    vi.stubGlobal('fetch', vi.fn().mockResolvedValueOnce(new Response('<html>app shell</html>', { headers: { 'content-type': 'text/html' } })));
    const api = await import('./api');
    await expect(api.requestBlob('/api/projects/project/render')).rejects.toMatchObject({ code: 'INVALID_RENDER_RESPONSE' });
  });

});
