import { describe, expect, it } from 'vitest';
import { sameRenderSnapshot, transcriptExpectation } from './useAssemblyRender';
import { manualEdit } from '../workspace-model';
import type { FullTranscriptionJob } from '../full-transcription-model';
import type { WorkspaceRenderSnapshot } from '../types';

const snapshot: WorkspaceRenderSnapshot = { ownerId: 'owner', version: 3, project: { id: 'project', title: '원본',
  source: 'file', sourceName: 'source.mp4', duration: 180, genre: 'general', status: 'ready', favorite: false, progress: 100,
  createdAt: '', updatedAt: '', clips: [{ id: 'A', title: 'A', edit: manualEdit(180), createdAt: '', updatedAt: '' }],
  sceneSelection: { schemaVersion: 1, source: { uploadId: 'source', generation: '123', checksum: 'sha', size: 100, duration: 180 }, clipIds: ['A', 'B'] } } };

describe('render completion snapshot guard', () => {
  it('accepts a deep copy and suppresses download for a missing ACK, changed owner, global version, source, clip edit or order', () => {
    expect(sameRenderSnapshot(snapshot, structuredClone(snapshot))).toBe(true);
    expect(sameRenderSnapshot(snapshot, null)).toBe(false);
    const changes: Array<(value: WorkspaceRenderSnapshot) => void> = [value => { value.ownerId = 'other'; },
      value => { value.version += 1; }, value => { value.project.id = 'other'; },
      value => { value.project.sceneSelection!.source.generation = '124'; },
      value => { value.project.clips![0].edit.subtitleWordHighlight = true; },
      value => { value.project.sceneSelection!.clipIds.reverse(); }];
    for (const change of changes) { const next = structuredClone(snapshot); change(next); expect(sameRenderSnapshot(snapshot, next)).toBe(false); }
  });
  it('uses explicit null until a server transcript completes with a source fingerprint', () => {
    expect(transcriptExpectation(null)).toBeNull();
    expect(transcriptExpectation({ id: 'job', state: 'running', sourceSha256: 'a'.repeat(64) } as FullTranscriptionJob)).toBeNull();
    expect(transcriptExpectation({ id: 'job', state: 'completed', sourceSha256: null } as FullTranscriptionJob)).toBeNull();
    expect(transcriptExpectation({ id: 'job', state: 'completed', sourceSha256: 'a'.repeat(64) } as FullTranscriptionJob)).toEqual({ jobId: 'job', sourceSha256: 'a'.repeat(64) });
  });
});
