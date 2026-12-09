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

describe('bounded MP4 download', () => {
  const headers = { 'content-type': 'video/mp4', 'X-Horubak-Render-Protocol': 'mp4-v1', 'X-Horubak-Render-Bytes': '3' };
  it('checks the protocol and rejects truncated or excessive stream bytes', async () => {
    vi.stubEnv('VITE_MP4_RENDER_ENABLED', 'true'); vi.resetModules();
    const api = await import('./api');
    for (const body of ['ab', 'abcd']) {
      vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response(body, { headers })));
      await expect(api.requestBlob('/render', {}, 180000, { maxBytes: 8, protocol: 'mp4-v1' })).rejects.toMatchObject({ code: 'INVALID_RENDER_RESPONSE' });
    }
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response('abc', { headers })));
    expect(await (await api.requestBlob('/render', {}, 180000, { maxBytes: 8, protocol: 'mp4-v1' })).text()).toBe('abc');
  });
  it('cancels a reader when a stream exceeds the declared limit', async () => {
    vi.stubEnv('VITE_MP4_RENDER_ENABLED', 'true'); vi.resetModules();
    const cancelled = vi.fn(); const stream = new ReadableStream<Uint8Array>({ start(controller) { controller.enqueue(new Uint8Array(9)); }, cancel: cancelled });
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response(stream, { headers })));
    const api = await import('./api');
    await expect(api.requestBlob('/render', {}, 180000, { maxBytes: 8, protocol: 'mp4-v1' })).rejects.toMatchObject({ code: 'INVALID_RENDER_RESPONSE' });
    expect(cancelled).toHaveBeenCalledTimes(1);
  });
  it('does not fetch a render after cancellation during CSRF preparation', async () => {
    vi.stubEnv('VITE_MP4_RENDER_ENABLED', 'true'); vi.resetModules(); const abort = new AbortController();
    const fetcher = vi.fn().mockImplementationOnce(async () => { abort.abort(); return new Response(JSON.stringify({ csrfToken: 'test' }), { headers: { 'content-type': 'application/json' } }); });
    vi.stubGlobal('fetch', fetcher); const api = await import('./api');
    await expect(api.requestBlob('/render', { method: 'POST', signal: abort.signal }, 180000, { maxBytes: 8 })).rejects.toMatchObject({ name: 'AbortError' });
    expect(fetcher).toHaveBeenCalledTimes(1);
  });
});

describe('MP4 streaming lifetime', () => {
  it('handles more than 33 MiB through a bounded chunk reader without an HTTP Content-Length', async () => {
    vi.stubEnv('VITE_MP4_RENDER_ENABLED', 'true'); vi.resetModules();
    const bytes = 33 * 1024 * 1024 + 1; let sent = 0;
    const stream = new ReadableStream<Uint8Array>({ pull(controller) {
      if (sent === bytes) { controller.close(); return; }
      const size = Math.min(65536, bytes - sent); sent += size; controller.enqueue(new Uint8Array(size));
    } });
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response(stream, { headers: { 'content-type': 'video/mp4', 'X-Horubak-Render-Protocol': 'mp4-v1', 'X-Horubak-Render-Bytes': String(bytes) } })));
    const api = await import('./api'); const blob = await api.requestBlob('/render', {}, 180000, { maxBytes: 134217728, protocol: 'mp4-v1' });
    expect(blob.size).toBe(bytes);
  });
  it('cancels a pending body read instead of accepting a partial download after abort', async () => {
    vi.stubEnv('VITE_MP4_RENDER_ENABLED', 'true'); vi.resetModules(); const abort = new AbortController(); const cancelled = vi.fn();
    let reading!: () => void; const started = new Promise<void>(resolve => { reading = resolve; });
    const stream = new ReadableStream<Uint8Array>({ pull() { reading(); }, cancel: cancelled });
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response(stream, { headers: { 'content-type': 'video/mp4', 'X-Horubak-Render-Protocol': 'mp4-v1', 'X-Horubak-Render-Bytes': '3' } })));
    const api = await import('./api'); const run = api.requestBlob('/render', { signal: abort.signal }, 180000, { maxBytes: 8, protocol: 'mp4-v1' });
    await started; await new Promise(resolve => setTimeout(resolve, 0)); abort.abort();
    await expect(run).rejects.toMatchObject({ name: 'AbortError' }); expect(cancelled).toHaveBeenCalledTimes(1);
  });
});

it('rejects a pre-cancelled output before CSRF lookup', async () => {
  vi.stubEnv('VITE_MP4_RENDER_ENABLED', 'true'); vi.resetModules(); const abort = new AbortController(); abort.abort(); const fetcher = vi.fn(); vi.stubGlobal('fetch', fetcher);
  const api = await import('./api'); await expect(api.requestBlob('/render', { method: 'POST', signal: abort.signal })).rejects.toMatchObject({ name: 'AbortError' });
  expect(fetcher).not.toHaveBeenCalled();
});
