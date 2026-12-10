import { afterEach, describe, expect, it, vi } from 'vitest';
import { analysisApi } from './analysis';
import { manualEdit } from '../workspace-model';

afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); });
describe('natural edit API request', () => {
  it('projects the numeric editing context without subtitle text or unrelated stored data', async () => {
    let sent: unknown;
    vi.stubGlobal('fetch', vi.fn(async (path, init) => {
      if (String(path).endsWith('/csrf')) return Response.json({ csrfToken: 'test-csrf' });
      sent = JSON.parse(String(init?.body));
      return Response.json({ target: 'subtitle', property: 'position', value: 'top', summary: '상단', needsConfirmation: false });
    }));
    const current = { ...manualEdit(120), subtitle: '보내면 안 되는 저장 자막', privateMetadata: 'private', aspectRatio: '9:16' as const, sourceDuration: 120 };
    await analysisApi.interpretEdit('자막을 위로', current);
    expect(sent).toEqual({ instruction: '자막을 위로', current: {
      subtitlePosition: current.subtitlePosition, subtitleSize: current.subtitleSize, aspectRatio: '9:16',
      start: current.start, end: current.end, sourceDuration: 120,
    } });
  });
  it.each([NaN, Infinity, 0, -1])('omits a nonpositive or nonfinite optional source duration: %s', async sourceDuration => {
    let sent: { current: object } | undefined;
    vi.stubGlobal('fetch', vi.fn(async (path, init) => {
      if (String(path).endsWith('/csrf')) return Response.json({ csrfToken: 'test-csrf' });
      sent = JSON.parse(String(init?.body)); return Response.json({});
    }));
    await analysisApi.interpretEdit('자막을 위로', { ...manualEdit(120), sourceDuration });
    expect(sent?.current).not.toHaveProperty('sourceDuration');
  });
  it('does not send an already aborted request', async () => {
    const fetch = vi.fn(); vi.stubGlobal('fetch', fetch);
    const abort = new AbortController(); abort.abort();
    await expect(analysisApi.interpretEdit('자막을 위로', manualEdit(120), abort.signal)).rejects.toThrow();
    expect(fetch).not.toHaveBeenCalled();
  });
});
