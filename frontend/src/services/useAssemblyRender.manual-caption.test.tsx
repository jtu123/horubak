import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { useAssemblyRender } from './useAssemblyRender';
import type { MediaConfig } from './media-render';
import { manualEdit } from '../workspace-model';
import type { WorkspaceRenderSnapshot } from '../types';
import type { FullSource } from '../full-tracking-model';
import type { FullTranscriptionJob } from '../full-transcription-model';

vi.mock('./api', async importOriginal => ({ ...await importOriginal<typeof import('./api')>(), MP4_RENDER_ENABLED: true }));
const source: FullSource = { uploadId: 'source', generation: '123', checksum: 'sha', size: 100, duration: 120,
  filename: 'source.mp4', objectKey: 'private/source.mp4', width: 1920, height: 1080 };
const config: MediaConfig = { protocol: 'mp4-v1', enabled: true, mode: 'cloud', maxClipSeconds: 60, maxOutputBytes: 134217728,
  processingTimeoutSeconds: 120, totalTimeoutSeconds: 180, layouts: ['full', 'speaker'], wordHighlightVersion: 1,
  assembly: { version: 1, maxClips: 20, maxSeconds: 1200, maxOutputBytes: 134217728, maxTemporaryBytes: 268435456,
    processingTimeoutSeconds: 900, totalTimeoutSeconds: 960 } };
const snapshot: WorkspaceRenderSnapshot = { ownerId: 'owner', version: 3, project: { id: 'project', title: '합본', source: 'file',
  sourceName: source.filename, fileSize: source.size, duration: source.duration, genre: 'general', status: 'ready', favorite: false,
  progress: 100, createdAt: '', updatedAt: '', clips: [{ id: 'A', title: '수동 문구', createdAt: '', updatedAt: '',
    edit: { ...manualEdit(120), start: 20, end: 50, subtitleVisible: true, subtitle: '저장한 수동 문구', subtitleWordHighlight: false } }],
  sceneSelection: { schemaVersion: 1, clipIds: ['A'], source: { uploadId: source.uploadId, generation: source.generation,
    checksum: source.checksum, size: source.size, duration: source.duration } } } };
type Input = Parameters<typeof useAssemblyRender>[0];
function State({ overrides }: { overrides: Partial<Input> }) {
  const state = useAssemblyRender({ project: snapshot.project, source, config, configError: '', enabled: true, ownerId: 'owner',
    pendingSave: false, saveError: '', job: null, transcriptLoading: false, getRenderSnapshot: () => structuredClone(snapshot), notify: () => {}, ...overrides });
  return <span data-ready={state.issue === null}>{state.issue}</span>;
}
const render = (overrides: Partial<Input> = {}) => renderToStaticMarkup(<State overrides={overrides} />);

describe('assembly manual caption readiness', () => {
  it('allows confirmed job absence with saved manual text and static keyword styling', () => {
    expect(render()).toContain('data-ready="true"');
    const manual = structuredClone(snapshot); manual.project.clips![0].edit.subtitleHighlightKeywords = ['수동'];
    expect(render({ project: manual.project, getRenderSnapshot: () => manual })).toContain('data-ready="true"');
  });
  it('keeps loading, failed lookup and an existing unfinished transcript distinct from job absence', () => {
    expect(render({ transcriptLoading: true })).toContain('data-ready="false"');
    const failed = render({ transcriptError: '전사를 확인하지 못했어요.' });
    expect(failed).toContain('data-ready="false"'); expect(failed).toContain('전사를 확인하지 못했어요.');
    expect(render({ job: { id: 'job', state: 'running', sourceSha256: null } as FullTranscriptionJob })).toContain('data-ready="false"');
  });
  it('still requires completed transcription for speaking-word highlighting', () => {
    const word = structuredClone(snapshot); word.project.clips![0].edit.subtitleWordHighlight = true;
    expect(render({ project: word.project, getRenderSnapshot: () => word })).toContain('data-ready="false"');
    expect(render({ project: word.project, getRenderSnapshot: () => word,
      job: { id: 'job', state: 'completed', sourceSha256: 'a'.repeat(64) } as FullTranscriptionJob })).toContain('data-ready="true"');
  });
});
