import { afterEach, describe, expect, it, vi } from 'vitest';
import { assemblyPayload, parseMediaConfig, renderEditIssue, renderPayload } from './media-render';
import { manualEdit } from '../workspace-model';
import type { FullSource } from '../full-tracking-model';
import type { WorkspaceRenderSnapshot } from '../types';

afterEach(() => { vi.restoreAllMocks(); vi.unstubAllEnvs(); vi.unstubAllGlobals(); vi.resetModules(); });
const base = { protocol: 'mp4-v1', enabled: true, mode: 'cloud', maxClipSeconds: 60, maxOutputBytes: 134217728,
  processingTimeoutSeconds: 120, totalTimeoutSeconds: 180, layouts: ['full', 'speaker'] };
const assembly = { version: 1, maxClips: 20, maxSeconds: 1200, maxOutputBytes: 134217728, maxTemporaryBytes: 268435456,
  processingTimeoutSeconds: 900, totalTimeoutSeconds: 960 };
const source: FullSource = { uploadId: 'source', generation: '123', checksum: 'checksum', size: 100, duration: 180,
  filename: 'source.mp4', objectKey: 'private/source.mp4', width: 1920, height: 1080 };
const clip = (id: string, start: number, end: number) => ({ id, title: id, createdAt: '', updatedAt: '',
  edit: { ...manualEdit(180), start, end, subtitleVisible: false } });
const snapshot: WorkspaceRenderSnapshot = { ownerId: 'owner', version: 3, project: { id: 'project', title: '합본',
  source: 'file', sourceName: source.filename, fileSize: source.size, duration: source.duration, genre: 'general', status: 'ready',
  createdAt: '', updatedAt: '', favorite: false, progress: 100, clips: [clip('A', 20, 60), clip('B', 80, 125)],
  sceneSelection: { schemaVersion: 1, source: { uploadId: source.uploadId, generation: source.generation, checksum: source.checksum,
    size: source.size, duration: source.duration }, clipIds: ['B', 'A'] } } };

describe('independent render extensions', () => {
  it('keeps absent capabilities off and refuses incomplete advertised capabilities', () => {
    expect(parseMediaConfig(base).assembly).toBeUndefined();
    expect(parseMediaConfig({ ...base, wordHighlightVersion: 1 }).wordHighlightVersion).toBe(1);
    expect(parseMediaConfig({ ...base, assembly }).assembly?.totalTimeoutSeconds).toBe(960);
    for (const patch of [{ maxClips: 21 }, { maxSeconds: 60 }, { totalTimeoutSeconds: 180 }, { maxTemporaryBytes: 0 }]) {
      expect(() => parseMediaConfig({ ...base, assembly: { ...assembly, ...patch } })).toThrow();
    }
    expect(() => parseMediaConfig({ ...base, wordHighlightVersion: 2 })).toThrow();
  });
  it('allows new styles only on the supported cloud capability and requires a saved expectation', () => {
    const saved = clip('A', 20, 50); saved.edit.subtitleVisible = true;
    const styled = { ...saved, edit: { ...saved.edit, subtitleWordHighlight: true } };
    const supported = parseMediaConfig({ ...base, wordHighlightVersion: 1 });
    expect(renderEditIssue(styled.edit, supported)).toBeNull();
    expect(renderEditIssue(styled.edit, parseMediaConfig(base))).toBeTruthy();
    expect(renderEditIssue(styled.edit, { ...supported, mode: 'local' })).toBeTruthy();
    expect(() => renderPayload('cloud', styled, source, '')).toThrow();
    expect(renderPayload('cloud', styled, source, '', { workspaceVersion: 3, transcript: null })).toMatchObject({ workspaceVersion: 3, transcript: null });
    expect(renderPayload('cloud', saved, source, '')).not.toHaveProperty('workspaceVersion');
  });
  it('builds the ordered assembly request from saved IDs and source without forwarding paths, edit plans or words', () => {
    const payload = assemblyPayload(snapshot, source, '16:9', null);
    expect(payload).toEqual({ workspaceVersion: 3, sourceUploadId: 'source', sourceGeneration: '123', clipIds: ['B', 'A'], aspectRatio: '16:9', transcript: null });
    expect(JSON.stringify(payload)).not.toMatch(/private|objectKey|caption|words|edit|segments/);
    expect(() => assemblyPayload(snapshot, { ...source, generation: '124' }, '16:9', null)).toThrow();
  });
  it('uses the assembly total deadline for a valid combined duration above the single clip limit', async () => {
    vi.stubEnv('VITE_MP4_RENDER_ENABLED', 'true'); vi.resetModules();
    const timeout = vi.spyOn(AbortSignal, 'timeout');
    const fetcher = vi.fn().mockResolvedValueOnce(new Response(JSON.stringify({ csrfToken: 'csrf' }), { headers: { 'content-type': 'application/json' } }))
      .mockResolvedValueOnce(new Response('mp4', { headers: { 'content-type': 'video/mp4', 'X-Horubak-Render-Protocol': 'mp4-v1', 'X-Horubak-Render-Bytes': '3' } }));
    vi.stubGlobal('fetch', fetcher);
    const service = await import('./media-render');
    const blob = await service.renderAssembly(parseMediaConfig({ ...base, assembly }), snapshot, source, '16:9', null, new AbortController().signal);
    expect(blob.size).toBe(3); expect(timeout).toHaveBeenCalledWith(960000);
    expect(fetcher.mock.calls[1][0]).toBe('/api/projects/project/render-assembly');
    expect(JSON.parse(fetcher.mock.calls[1][1].body)).toEqual(assemblyPayload(snapshot, source, '16:9', null));
    timeout.mockRestore();
  });
  it('refuses missing word transcript and unsupported assembly before creating a render request', async () => {
    vi.stubEnv('VITE_MP4_RENDER_ENABLED', 'true'); vi.resetModules(); const fetcher = vi.fn(); vi.stubGlobal('fetch', fetcher);
    const service = await import('./media-render');
    await expect(service.renderAssembly(parseMediaConfig(base), snapshot, source, '16:9', null, new AbortController().signal)).rejects.toBeTruthy();
    const captions = structuredClone(snapshot); captions.project.clips![0].edit.subtitleVisible = true; captions.project.clips![0].edit.subtitleWordHighlight = true;
    await expect(service.renderAssembly(parseMediaConfig({ ...base, assembly, wordHighlightVersion: 1 }), captions, source, '16:9', null, new AbortController().signal)).rejects.toMatchObject({ code: 'TRANSCRIPT_REQUIRED' });
    expect(fetcher).not.toHaveBeenCalled();
  });
  it.each([false, true])('accepts saved manual captions without a transcript, static keywords=%s', async keywords => {
    vi.stubEnv('VITE_MP4_RENDER_ENABLED', 'true'); vi.resetModules();
    const fetcher = vi.fn().mockResolvedValueOnce(new Response(JSON.stringify({ csrfToken: 'csrf' }), { headers: { 'content-type': 'application/json' } }))
      .mockResolvedValueOnce(new Response('mp4', { headers: { 'content-type': 'video/mp4', 'X-Horubak-Render-Protocol': 'mp4-v1', 'X-Horubak-Render-Bytes': '3' } }));
    vi.stubGlobal('fetch', fetcher); const service = await import('./media-render');
    const manual = structuredClone(snapshot);
    Object.assign(manual.project.clips![0].edit, { subtitleVisible: true, subtitle: '저장한 수동 문구', subtitleWordHighlight: false,
      subtitleHighlightKeywords: keywords ? ['수동'] : [] });
    const blob = await service.renderAssembly(parseMediaConfig({ ...base, assembly, wordHighlightVersion: 1 }), manual, source, '16:9', null, new AbortController().signal);
    expect(blob.size).toBe(3); expect(JSON.parse(fetcher.mock.calls[1][1].body).transcript).toBeNull();
  });
  it.each([
    { body: 'mp', headers: { 'X-Horubak-Render-Bytes': '3' } },
    { body: 'mp4', headers: { 'X-Horubak-Render-Bytes': '134217729' } },
    { body: 'mp4', headers: { 'X-Horubak-Render-Protocol': 'old' } },
    { body: 'mp4', headers: { 'content-type': 'application/octet-stream' } },
  ])('rejects incomplete or unsupported assembly MP4 response $headers', async ({ body, headers }) => {
    vi.stubEnv('VITE_MP4_RENDER_ENABLED', 'true'); vi.resetModules();
    const fetcher = vi.fn().mockResolvedValueOnce(new Response(JSON.stringify({ csrfToken: 'csrf' }), { headers: { 'content-type': 'application/json' } }))
      .mockResolvedValueOnce(new Response(body, { headers: { 'content-type': 'video/mp4', 'X-Horubak-Render-Protocol': 'mp4-v1', 'X-Horubak-Render-Bytes': '3', ...headers } }));
    vi.stubGlobal('fetch', fetcher); const service = await import('./media-render');
    await expect(service.renderAssembly(parseMediaConfig({ ...base, assembly }), snapshot, source, '16:9', null, new AbortController().signal)).rejects.toMatchObject({ code: 'INVALID_RENDER_RESPONSE' });
  });
  it('rejects a cancelled assembly and word highlighting without completed transcript before any network request', async () => {
    vi.stubEnv('VITE_MP4_RENDER_ENABLED', 'true'); vi.resetModules(); const fetcher = vi.fn(); vi.stubGlobal('fetch', fetcher);
    const service = await import('./media-render'); const abort = new AbortController(); abort.abort();
    await expect(service.renderAssembly(parseMediaConfig({ ...base, assembly }), snapshot, source, '16:9', null, abort.signal)).rejects.toBeTruthy();
    const styled = clip('A', 20, 50); styled.edit.subtitleVisible = true;
    await expect(service.renderVideo('project', parseMediaConfig({ ...base, wordHighlightVersion: 1 }), { ...styled, edit: { ...styled.edit, subtitleWordHighlight: true } }, source, '', new AbortController().signal,
      { workspaceVersion: 3, transcript: null })).rejects.toMatchObject({ code: 'TRANSCRIPT_REQUIRED' });
    expect(fetcher).not.toHaveBeenCalled();
  });
});
