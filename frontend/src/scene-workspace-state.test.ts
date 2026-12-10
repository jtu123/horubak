import { describe, expect, it } from 'vitest';
import { normalizeProject, patchProject } from './workspace-model';
import type { Project } from './types';

const project = normalizeProject({ id: 'source-project', title: 'Scenes', duration: 120, source: 'file', sourceName: 'original.mp4', fileSize: 100,
  sceneSelection: { schemaVersion: 1, source: { uploadId: 'original', generation: '1', checksum: 'checksum', size: 100, duration: 120 }, clipIds: ['clip-b', 'clip-a'] } })!;

describe('source-bound scene selection', () => {
  it.each(['sourceName', 'duration', 'fileSize', 'sourceUrl', 'source', 'sportsSampleId'] as const)('invalidates selection when source field %s changes', field => {
    const replacement: Partial<Project> = field === 'duration' ? { duration: 121 } : field === 'fileSize' ? { fileSize: 101 }
      : field === 'source' ? { source: 'url' } : { [field]: 'different-source' };
    expect(patchProject(project, replacement).sceneSelection).toBeUndefined();
  });

  it('keeps saved scene order across title and ordinary project metadata changes', () => {
    const updated = patchProject(project, { title: 'New title', favorite: true });
    expect(updated.sceneSelection).toEqual(project.sceneSelection);
    expect(project.sceneSelection?.clipIds).toEqual(['clip-b', 'clip-a']);
  });
});
