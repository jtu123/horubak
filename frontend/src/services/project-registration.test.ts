import { describe, expect, it, vi } from 'vitest';
import { publishRegisteredProjects, registerResumableSource } from './project-registration';
import { createWorkspaceSaveQueue } from '../store';
import { ApiError } from './api';
import type { WorkspaceSaveResult } from './api';
import { normalizeProject } from '../workspace-model';
import { FULL_UPLOAD_CHUNK_BYTES } from '../full-tracking-model';

const project = normalizeProject({ id: 'same-project', title: '영상', source: 'file', sourceName: 'qa.mp4', fileSize: 3, duration: 120 })!;
const file = Object.assign(new Blob(['abc'], { type: 'video/mp4' }), { name: 'qa.mp4' }) as File;
const source = { uploadId: 'upload', filename: 'qa.mp4', size: 3, duration: 120, width: 1920, height: 1080, objectKey: 'owner/source', generation: '3', checksum: 'checksum' };
const session = { uploadId: 'upload', uploadUrl: 'https://storage.googleapis.com/upload', chunkBytes: FULL_UPLOAD_CHUNK_BYTES, expiresAt: '2099-01-01T00:00:00Z' };
function setup() {
  const abort = new AbortController();
  const persist = vi.fn().mockImplementation(async (value: typeof project) => value);
  const api = { source: vi.fn().mockResolvedValueOnce({ source: null, upload: session }).mockResolvedValue({ source, upload: null }), init: vi.fn().mockResolvedValue(session), complete: vi.fn().mockResolvedValue(source), create: vi.fn() };
  const upload = vi.fn().mockResolvedValue(undefined);
  return { abort, persist, api, upload, options: { signal: abort.signal, isCurrent: () => true, persist, ownerId: 'owner', onProgress: vi.fn() } };
}
describe('registration persists originals without analysis', () => {
  it('waits for the server save before source reads, uploads and navigation can finish', async () => {
    const s = setup(); let finish!: (p: typeof project) => void;
    s.persist.mockReturnValueOnce(new Promise(resolve => { finish = resolve; }));
    const result = registerResumableSource(project, file, s.options, s.api, s.upload);
    await Promise.resolve(); expect(s.api.source).not.toHaveBeenCalled(); expect(s.upload).not.toHaveBeenCalled();
    finish(project); const saved = await result;
    expect(saved.sourceUploaded).toBe(true); expect(s.api.source).toHaveBeenCalledTimes(2);
    expect(s.persist.mock.calls[1][0]).toMatchObject({ id: project.id, sourceUploaded: true });
    expect(s.api.create).not.toHaveBeenCalled();
  });
  it('does not create a source or job after a failed persistence barrier', async () => {
    const s = setup(); s.persist.mockRejectedValueOnce(new Error('conflict'));
    await expect(registerResumableSource(project, file, s.options, s.api, s.upload)).rejects.toThrow('conflict');
    expect(s.api.source).not.toHaveBeenCalled(); expect(s.api.create).not.toHaveBeenCalled();
  });
  it('reuses the same project and completed original after a lost completion response', async () => {
    const s = setup(); s.api.source.mockReset().mockResolvedValue({ source, upload: null });
    const saved = await registerResumableSource(project, file, s.options, s.api, s.upload);
    expect(saved.id).toBe(project.id); expect(s.api.init).not.toHaveBeenCalled(); expect(s.upload).not.toHaveBeenCalled(); expect(s.api.complete).not.toHaveBeenCalled();
  });
  it('preserves a resumable session on cancellation and does not report success', async () => {
    const s = setup(); s.upload.mockImplementation(async () => { s.abort.abort(); s.abort.signal.throwIfAborted(); });
    await expect(registerResumableSource(project, file, s.options, s.api, s.upload)).rejects.toMatchObject({ name: 'AbortError' });
    expect(s.persist).toHaveBeenCalledTimes(1); expect(s.api.complete).not.toHaveBeenCalled();
  });
  it('does not continue under a replaced account or project snapshot', async () => {
    const s = setup(); let current = true; s.options.isCurrent = () => current;
    s.api.source.mockReset().mockImplementationOnce(async () => { current = false; return { source: null, upload: session }; });
    await expect(registerResumableSource(project, file, s.options, s.api, s.upload)).rejects.toMatchObject({ code: 'WORKSPACE_ACCOUNT_CHANGED' });
    expect(s.upload).not.toHaveBeenCalled(); expect(s.api.complete).not.toHaveBeenCalled();
  });
  it('rejects a completed original that changes between verification reads', async () => {
    const s = setup(); s.api.source.mockReset().mockResolvedValueOnce({ source: null, upload: session }).mockResolvedValue({ source: { ...source, generation: '4' }, upload: null });
    await expect(registerResumableSource(project, file, s.options, s.api, s.upload)).rejects.toMatchObject({ code: 'SOURCE_CHANGED' });
    expect(s.persist).toHaveBeenCalledTimes(1);
  });
});


describe('registration with the real workspace save queue', () => {
  it('never reads source/transcript endpoints before the project PUT response', async () => {
    const s = setup(); let commit!: (r: WorkspaceSaveResult) => void;
    const save = vi.fn().mockReturnValueOnce(new Promise(resolve => { commit = resolve; })).mockResolvedValue({ version: 2, revisions: { [project.id]: 1 }, conflicts: [] });
    const queue = createWorkspaceSaveQueue({ ownerId: 'owner', version: 0, projects: [], revisions: {} }, save);
    s.options.persist.mockImplementation(async value => { if (!await queue.enqueue([value])) throw new Error('session closed'); return value; });
    const run = registerResumableSource(project, file, s.options, s.api, s.upload);
    await new Promise(resolve => setTimeout(resolve, 0));
    expect(save).toHaveBeenCalledTimes(1); expect(s.api.source).not.toHaveBeenCalled();
    commit({ version: 1, revisions: { [project.id]: 0 }, conflicts: [] }); await run;
    expect(save.mock.calls[0][0].changes[0].revision).toBeNull();
    expect(save.mock.calls[1][0].changes[0].revision).toBe(0); expect(queue.needsSave([{ ...project, sourceUploaded: true }])).toBe(false);
  });
  it('does not continue after a 409 or a save queue closed by an account switch', async () => {
    for (const close of [false, true]) {
      const s = setup(); const error = new ApiError(409, 'WORKSPACE_ACCOUNT_CHANGED', 'account changed');
      const queue = createWorkspaceSaveQueue({ ownerId: 'owner', version: 0, projects: [], revisions: {} }, async () => {
        if (close) { queue.close(); return { version: 1, revisions: {}, conflicts: [] }; } throw error;
      });
      s.options.persist.mockImplementation(async value => { if (!await queue.enqueue([value])) throw error; return value; });
      await expect(registerResumableSource(project, file, s.options, s.api, s.upload)).rejects.toBe(error);
      expect(s.api.source).not.toHaveBeenCalled(); expect(s.upload).not.toHaveBeenCalled();
    }
  });
  it('resumes the same stored upload after a failed transfer instead of creating a duplicate', async () => {
    const s = setup(); s.api.source.mockReset().mockResolvedValue({ source: null, upload: session });
    s.upload.mockRejectedValueOnce(new Error('offline'));
    await expect(registerResumableSource(project, file, s.options, s.api, s.upload)).rejects.toThrow('offline');
    s.api.source.mockResolvedValueOnce({ source: null, upload: session }).mockResolvedValueOnce({ source, upload: null });
    const saved = await registerResumableSource(project, file, s.options, s.api, s.upload);
    expect(saved.id).toBe(project.id); expect(s.api.init).not.toHaveBeenCalled();
    expect(s.upload.mock.calls.map(call => call[1].uploadId)).toEqual(['upload', 'upload']);
    expect(s.api.create).not.toHaveBeenCalled();
  });
});

describe('registration visibility barrier', () => {
  it('does not expose a new project to list/Hub navigation before the server ACK', async () => {
    let commit!: (r: WorkspaceSaveResult) => void; let visible: typeof project[] = [];
    const queue = createWorkspaceSaveQueue({ ownerId: 'owner', version: 0, projects: [], revisions: {} }, () => new Promise(resolve => { commit = resolve; }));
    const publish = vi.fn((projects: typeof visible) => { visible = projects; });
    const run = publishRegisteredProjects([project], projects => queue.enqueue(projects), publish, () => true);
    await Promise.resolve(); expect(visible).toEqual([]); expect(publish).not.toHaveBeenCalled();
    commit({ version: 1, revisions: { [project.id]: 0 }, conflicts: [] }); await run; expect(visible[0].id).toBe(project.id);
  });
  it('adopts an acknowledged project even after transfer cancellation, but never into a replaced account', async () => {
    const s = setup(); const publish = vi.fn();
    s.options.persist.mockImplementation(async value => {
      await publishRegisteredProjects([value], async () => { s.abort.abort(); return true; }, publish, () => true); return value;
    });
    await expect(registerResumableSource(project, file, s.options, s.api, s.upload)).rejects.toMatchObject({ name: 'AbortError' });
    expect(publish).toHaveBeenCalledWith([project]); expect(s.api.source).not.toHaveBeenCalled();
    publish.mockClear(); await expect(publishRegisteredProjects([project], async () => false, publish, () => false)).rejects.toMatchObject({ code: 'WORKSPACE_ACCOUNT_CHANGED' });
    expect(publish).not.toHaveBeenCalled();
  });
});
