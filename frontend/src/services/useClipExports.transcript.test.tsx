import { renderToStaticMarkup } from 'react-dom/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { useClipExports } from './useClipExports';
import type { ProjectTranscriptState } from './useProjectTranscript';
import { manualEdit } from '../workspace-model';
import { downloadText } from '../lib';
import type { Project, Utterance } from '../types';
import type { FullSource } from '../full-tracking-model';
import type { FullTranscriptionJob } from '../full-transcription-model';
import type { AutoCropState } from './useAutoCrop';
import { renderVideo } from './media-render';
import type { MediaConfig } from './media-render';
import type { WorkspaceRenderSnapshot } from '../types';

vi.mock('../store', () => ({ useWorkspace: () => ({
  videos: {}, notify: vi.fn(), storageError: false, serverAuth: true, user: { id: 'owner', guest: false },
  syncStatus: 'saved', hasUnsavedChanges: false, getRenderSnapshot: () => renderSnapshot,
}) }));
vi.mock('../lib', async importOriginal => ({ ...await importOriginal<typeof import('../lib')>(), downloadText: vi.fn() }));
vi.mock('./useAutoCrop', () => ({ useAutoCrop: () => { throw new Error('Output must use the caller crop state.'); } }));
vi.mock('./useProjectTranscript', () => ({ useProjectTranscript: () => { throw new Error('Output must use the caller transcript state.'); } }));
vi.mock('./api', async importOriginal => ({ ...await importOriginal<typeof import('./api')>(), MP4_RENDER_ENABLED: true }));
vi.mock('./media-render', async importOriginal => ({ ...await importOriginal<typeof import('./media-render')>(),
  renderVideo: vi.fn(async () => { throw new Error('Captured render request'); }) }));

const source: FullSource = { uploadId: 'source', generation: '1', checksum: 'checksum', filename: 'source.mp4',
  duration: 120, size: 100, width: 1920, height: 1080, objectKey: 'private/source.mp4' };
const project: Project = { id: 'project', title: '테스트', source: 'sample', sourceName: source.filename,
  duration: source.duration, fileSize: source.size, genre: 'general', status: 'ready', progress: 100,
  favorite: false, createdAt: '', updatedAt: '', clips: [{ id: 'clip', title: '클립', createdAt: '', updatedAt: '',
    edit: { ...manualEdit(120), start: 20, end: 50, subtitleVisible: true } }] };
const clip = project.clips![0];
let renderSnapshot: WorkspaceRenderSnapshot | null = null;

function transcript(jobId: string, text: string): ProjectTranscriptState {
  const job: FullTranscriptionJob = { id: jobId, state: 'completed', source, processedSeconds: 120, duration: 120,
    chunkSeconds: 300, completedChunks: 1, totalChunks: 1, segmentCount: 1, sourceSha256: 'a'.repeat(64),
    error: null, createdAt: '', updatedAt: '' };
  const rows: Utterance[] = [{ id: 'transcript-' + jobId + '-0', start: 21, end: 24, text, speaker: '발화',
    words: [{ startSeconds: 21, endSeconds: 24, text }] }];
  return { items: rows, windowItems: rows, loading: false, windowLoading: false, operation: null, error: '', notice: '',
    source, job, uploadedBytes: 0, selectedFile: undefined, configured: true, supported: true, analyzing: false,
    contextReady: true, identity: jobId, contextItems: async () => rows, analyze: async () => {},
    cancel: async () => {}, resume: async () => {}, stopUpload: () => {}, syncSource: () => {}, windowStart: 0,
    selectTime: () => {}, page: 0, pageCount: 1, setPage: () => {}, reload: () => {} };
}

const crop: AutoCropState = { result: null, issue: null, loading: false, source, jobId: null, toggleIssue: null, refresh: () => {} };

function read(state: ProjectTranscriptState, automaticCrop = crop, config: MediaConfig | null = null) {
  let output!: ReturnType<typeof useClipExports>;
  function Output() { output = useClipExports(project, clip, state, { config, error: '' }, automaticCrop); return null; }
  renderToStaticMarkup(<Output />);
  return output;
}
beforeEach(() => {
  vi.mocked(downloadText).mockClear(); vi.mocked(renderVideo).mockClear(); renderSnapshot = null;
  delete clip.edit.autoCrop;
});

describe('caller-owned transcript used by clip outputs', () => {
  it('uses the latest caller job and words without creating an independent transcript reader', () => {
    const oldOutput = read(transcript('old', '이전 발화'));
    oldOutput.srt();
    expect(vi.mocked(downloadText).mock.calls.at(-1)?.[1]).toContain('이전 발화');
    const latestOutput = read(transcript('latest', '최신 발화'));
    latestOutput.srt();
    expect(vi.mocked(downloadText).mock.calls.at(-1)?.[1]).toContain('최신 발화');
    expect(vi.mocked(downloadText).mock.calls.at(-1)?.[1]).not.toContain('이전 발화');
    latestOutput.downloadWordTiming();
    const words = JSON.parse(vi.mocked(downloadText).mock.calls.at(-1)![1]);
    expect(words.transcription.jobId).toBe('latest');
    expect(words.words[0]).toMatchObject({ text: '최신 발화', clipStartSeconds: 1, clipEndSeconds: 4 });
  });

  it('blocks cached rows while the shared transcript is loading or being regenerated', () => {
    for (const pending of [{ loading: true }, { analyzing: true }]) {
      const output = read({ ...transcript('old', '이전 발화'), ...pending });
      expect(output.subtitles.available).toBe(false);
      expect(output.wordTimingAvailable).toBe(false);
      output.srt(); output.downloadWordTiming();
    }
    expect(downloadText).not.toHaveBeenCalled();
  });

  it('keeps transcript failures visible and never downloads prior rows on error', () => {
    const output = read({ ...transcript('old', '이전 발화'), error: '전사 조회 실패' });
    expect(output.subtitleError).toBe('전사 조회 실패');
    expect(output.subtitles.available).toBe(false);
    expect(output.wordTimingAvailable).toBe(false);
    output.srt(); output.downloadWordTiming();
    expect(downloadText).not.toHaveBeenCalled();
  });

  it('uses refreshed caller crop fingerprints in MP4 requests without creating a second crop reader', async () => {
    clip.edit.autoCrop = { version: 1, jobId: '11111111-1111-4111-8111-111111111111' };
    renderSnapshot = { ownerId: 'owner', version: 3, project: structuredClone(project) };
    const config: MediaConfig = { protocol: 'mp4-v1', enabled: true, mode: 'cloud', maxClipSeconds: 60,
      maxOutputBytes: 134217728, processingTimeoutSeconds: 120, totalTimeoutSeconds: 180,
      layouts: ['full', 'speaker'], autoCropVersion: 1 };
    const withFingerprint = (fingerprint: string): AutoCropState => ({ ...crop,
      result: { fingerprint, plan: { version: 1, sourceWidth: 1920, sourceHeight: 1080,
        startSeconds: 20, endSeconds: 50, fps: 30, frames: [] } } });
    await read(transcript('latest', '최신 발화'), withFingerprint('a'.repeat(64)), config).renderMp4();
    await read(transcript('latest', '최신 발화'), withFingerprint('b'.repeat(64)), config).renderMp4();
    expect(vi.mocked(renderVideo).mock.calls).toHaveLength(2);
    expect(vi.mocked(renderVideo).mock.calls[0][6]).toMatchObject({ cropPlanFingerprint: 'a'.repeat(64) });
    expect(vi.mocked(renderVideo).mock.calls[1][6]).toMatchObject({ cropPlanFingerprint: 'b'.repeat(64), workspaceVersion: 3 });
    const pending = read(transcript('latest', '최신 발화'), { ...crop, issue: '새 대상 구도 확인 중' }, config);
    expect(pending.renderIssue).toBe('새 대상 구도 확인 중');
    await pending.renderMp4();
    expect(renderVideo).toHaveBeenCalledTimes(2);
  });
});
