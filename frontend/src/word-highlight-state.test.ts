import { describe, expect, it } from 'vitest';
import { addProjectClip, getActiveClip, normalizeProject, updateProjectClip } from './workspace-model';

describe('optional word highlight setting', () => {
  it('keeps legacy serialized edit shape unchanged and defaults to off', () => {
    const project = addProjectClip(normalizeProject({ id: 'legacy', title: 'Legacy', duration: 90 })!, 'clip');
    const restored = normalizeProject(JSON.parse(JSON.stringify(project)))!;
    expect(Object.hasOwn(getActiveClip(restored)!.edit, 'subtitleWordHighlight')).toBe(false);
    expect(getActiveClip(restored)!.edit.subtitleWordHighlight === true).toBe(false);
  });

  it('saves per-clip word highlighting without changing another clip or its source identity', () => {
    const project = addProjectClip(addProjectClip(normalizeProject({ id: 'source', title: 'Words', duration: 120 })!, 'a'), 'b');
    const next = updateProjectClip(project, 'a', { subtitleWordHighlight: true });
    const restored = normalizeProject(JSON.parse(JSON.stringify(next)))!;
    expect(restored.clips!.find(clip => clip.id === 'a')!.edit.subtitleWordHighlight).toBe(true);
    expect(restored.clips!.find(clip => clip.id === 'b')!.edit.subtitleWordHighlight).toBeUndefined();
    expect(restored.duration).toBe(project.duration);
    expect(getActiveClip(normalizeProject({ ...restored, activeClipId: 'a' })!)!.edit.subtitleWordHighlight).toBe(true);
  });
});
