import { describe, expect, it } from 'vitest';
import { buildSceneAssemblyPlan, prepareSceneCandidates, sceneSelectionIssue, sceneSelectionSource, selectSceneClips } from './scene-selection';
import { manualEdit, normalizeProject, updateProjectClip } from './workspace-model';
import type { Candidate, Clip, Project } from './types';
import type { FullSource } from './full-tracking-model';

const timestamp = '2026-12-10T00:00:00Z';
const uploadId = '00000000-0000-4000-8000-000000000001';
const source: FullSource = { uploadId, filename: 'scenes.mp4', size: 5000, duration: 180,
  generation: '123', checksum: 'local-checksum', objectKey: 'private/not-exported', width: 1920, height: 1080 };
const clip = (id: string, start: number, end: number): Clip => ({ id, title: id,
  edit: { ...manualEdit(180), start, end }, createdAt: timestamp, updatedAt: timestamp });
const project = (): Project => ({ id: 'project-1', title: '두 장면', genre: 'general', source: 'file', sourceName: source.filename,
  fileSize: source.size, duration: source.duration, status: 'ready', progress: 100, favorite: false,
  createdAt: timestamp, updatedAt: timestamp, clips: [clip('A', 10, 40), clip('B', 90, 135)] });
const candidate = (id: string, job = '00000000-0000-4000-8000-000000000002'): Candidate => ({ id,
  title: id, summary: '고정 응답의 장면', start: 30, end: 60, reason: '저장 계약 검증', evidenceKind: 'scene',
  evidenceIds: ['e1'], evidence: [{ id: 'e1', kind: 'scene', start: 40, end: 41, description: '고정 장면 근거' }],
  warnings: [], recommendationRef: { jobId: job, resultVersion: 1, candidateId: id,
    inputHash: 'a'.repeat(64), sourceSha256: 'b'.repeat(64), sourceUploadId: uploadId } });

describe('source-bound scene selection', () => {
  it('stores explicit B/A order and restores it without relying on visible clip order', () => {
    const before = project();
    const next = selectSceneClips(before, ['B', 'A'], source);
    const restored = normalizeProject(JSON.parse(JSON.stringify(next)))!;
    expect(restored.sceneSelection).toEqual({ schemaVersion: 1, source: sceneSelectionSource(source), clipIds: ['B', 'A'] });
    expect(before.sceneSelection).toBeUndefined();
    expect(restored.clips?.map(item => item.id)).toEqual(['A', 'B']);
    expect(sceneSelectionIssue(restored, source)).toBeNull();
  });

  it('copies source and ordered IDs without exporting paths or accepting later caller mutations', () => {
    const original = { ...source }, order = ['B', 'A'];
    const next = selectSceneClips(project(), order, original);
    original.generation = 'replaced'; order.reverse();
    expect(next.sceneSelection?.source).toEqual(sceneSelectionSource(source));
    expect(next.sceneSelection?.clipIds).toEqual(['B', 'A']);
    expect(Object.keys(next.sceneSelection!.source).sort()).toEqual(['checksum', 'duration', 'generation', 'size', 'uploadId']);
  });

  it('keeps the published source checksum capacity and metadata-duration tolerance', () => {
    const current = { ...source, checksum: 'c'.repeat(200), duration: 180.25 };
    const selected = selectSceneClips(project(), ['A'], current);
    expect(sceneSelectionIssue(selected, current)).toBeNull();
    expect(selected.sceneSelection?.source.checksum).toHaveLength(200);
    expect(selected.sceneSelection?.source.duration).toBe(180.25);
  });

  it('rejects duplicate, missing, over-limit IDs and invalid selected clip ranges', () => {
    for (const ids of [['A', 'A'], ['missing'], Array.from({ length: 21 }, (_, index) => 'c' + index)]) {
      expect(() => selectSceneClips(project(), ids, source)).toThrow();
    }
    for (const range of [[-1, 30], [10, 39.9999], [10, 70.0001], [150, 180.0001], [NaN, 50], [70, 40]]) {
      const changed = { ...project(), clips: [clip('A', range[0], range[1])] };
      expect(() => selectSceneClips(changed, ['A'], source)).toThrow();
    }
  });

  it('allows explicit clearing without creating an invalid empty selection', () => {
    const selected = selectSceneClips(project(), ['A'], source);
    const cleared = selectSceneClips(selected, [], source);
    expect(cleared.sceneSelection).toBeUndefined();
    expect(sceneSelectionIssue(cleared, source)).toBeTruthy();
  });

  it('rejects a missing or changed source and mismatched project metadata', () => {
    const selected = selectSceneClips(project(), ['A'], source);
    expect(sceneSelectionIssue(selected, null)).toBeTruthy();
    for (const replacement of [{ ...source, generation: '124' }, { ...source, checksum: 'changed' },
      { ...source, uploadId: 'other' }, { ...source, size: 5001 }, { ...source, duration: 180.1 }]) {
      expect(sceneSelectionIssue(selected, replacement)).toBeTruthy();
      expect(() => buildSceneAssemblyPlan(selected, replacement)).toThrow();
    }
    for (const changed of [{ ...project(), sourceName: 'other.mp4' }, { ...project(), fileSize: 4000 },
      { ...project(), duration: 170 }]) expect(() => selectSceneClips(changed, ['A'], source)).toThrow();
  });

  it('rejects malformed restored selections and references removed after selection', () => {
    const selected = selectSceneClips(project(), ['B', 'A'], source);
    for (const value of [null, { ...selected.sceneSelection, schemaVersion: 2 },
      { ...selected.sceneSelection, clipIds: ['A', 'A'] }, { ...selected.sceneSelection, source: { ...selected.sceneSelection!.source, url: 'https://example.test' } }]) {
      expect(sceneSelectionIssue({ ...selected, sceneSelection: value as never }, source)).toBeTruthy();
    }
    expect(sceneSelectionIssue({ ...selected, clips: selected.clips!.filter(item => item.id !== 'B') }, source)).toBeTruthy();
  });
});

describe('atomic candidate adoption for scene selection', () => {
  it('reuses a clip only for the same complete recommendation reference', () => {
    const original = project(); let sequence = 0;
    const first = prepareSceneCandidates(original, [candidate('same')], source, () => 'new-' + ++sequence);
    const again = prepareSceneCandidates(first, [candidate('same')], source, () => 'new-' + ++sequence);
    expect(again.sceneSelection?.clipIds).toEqual(['new-1']);
    expect(again.clips).toHaveLength(3);
    const different = prepareSceneCandidates(again, [candidate('same', '00000000-0000-4000-8000-000000000003')], source, () => 'new-' + ++sequence);
    expect(different.sceneSelection?.clipIds).toEqual(['new-2']);
    expect(different.clips).toHaveLength(4);
    expect(original.clips).toHaveLength(2);
  });

  it('retains chosen order and evidence independently of candidate display order', () => {
    let sequence = 0;
    const next = prepareSceneCandidates(project(), [candidate('second'), candidate('first')], source, () => 'new-' + ++sequence);
    expect(next.sceneSelection?.clipIds).toEqual(['new-1', 'new-2']);
    const plan = buildSceneAssemblyPlan(next, source);
    expect(plan.segments.map(item => item.recommendationRef?.candidateId)).toEqual(['second', 'first']);
    expect(plan.segments[0].evidence?.[0].id).toBe('e1');
  });

  it('rejects wrong-source candidates, duplicate candidates and allocation collisions atomically', () => {
    const original = project(); const before = structuredClone(original);
    const wrong = candidate('wrong'); wrong.recommendationRef!.sourceUploadId = 'other';
    for (const values of [[candidate('good'), wrong], [candidate('same'), candidate('same')], []]) {
      expect(() => prepareSceneCandidates(original, values, source, () => 'new')).toThrow();
    }
    expect(() => prepareSceneCandidates(original, [candidate('first')], source, () => 'A')).toThrow();
    expect(original).toEqual(before);
  });

  it('honours the 200-clip budget but still permits selection of existing clips at the limit', () => {
    const original = { ...project(), clips: Array.from({ length: 200 }, (_, index) => clip('c' + index, 0, 30)) };
    expect(() => prepareSceneCandidates(original, [candidate('new')], source, () => 'new')).toThrow();
    expect(selectSceneClips(original, ['c199'], source).sceneSelection?.clipIds).toEqual(['c199']);
    expect(original.clips).toHaveLength(200);
  });

  it('does not normalize invalid candidate times or incomplete references into selectable clips', () => {
    const missingHash = candidate('missing'); delete (missingHash.recommendationRef as Partial<NonNullable<Candidate['recommendationRef']>>).inputHash;
    for (const value of [{ ...candidate('nan'), start: NaN }, { ...candidate('outside'), end: 180.0001 }, missingHash]) {
      expect(() => prepareSceneCandidates(project(), [value], source, () => 'new')).toThrow();
    }
    const otherHash = candidate('different'); otherHash.recommendationRef!.sourceSha256 = 'c'.repeat(64);
    let sequence = 0;
    expect(() => prepareSceneCandidates(project(), [candidate('first'), otherHash], source, () => 'new-' + ++sequence)).toThrow();
  });
});

describe('declarative assembly plan', () => {
  it('uses latest edits, source seconds and exact cumulative selected order, without pretending to render', () => {
    const selected = selectSceneClips(project(), ['B', 'A'], source);
    const edited = updateProjectClip(selected, 'A', { start: 20.125, end: 50.125, subtitle: '변경한 자막' });
    const plan = buildSceneAssemblyPlan(edited, source);
    expect(plan).toMatchObject({ schemaVersion: 1, kind: 'scene-assembly-plan', rendered: false, timeBase: 'source_seconds',
      projectId: selected.id, source: sceneSelectionSource(source), totalSeconds: 75 });
    expect(plan.segments.map(item => [item.clipId, item.startSeconds, item.endSeconds, item.outputStartSeconds, item.outputEndSeconds]))
      .toEqual([['B', 90, 135, 0, 45], ['A', 20.125, 50.125, 45, 75]]);
    expect(plan.segments[1].edit.subtitle).toBe('변경한 자막');
    edited.clips![0].edit.subtitle = '후속 변경';
    expect(plan.segments[1].edit.subtitle).toBe('변경한 자막');
    expect(JSON.stringify(plan)).not.toContain('private/not-exported');
  });

  it('does not export invalidated drafts or extend real source bounds by a tolerance', () => {
    const selected = selectSceneClips(project(), ['A'], source);
    const edited = updateProjectClip(selected, 'A', { start: 150.0001, end: 180.0001 });
    expect(() => buildSceneAssemblyPlan(edited, source)).toThrow();
  });

  it('keeps decimal source durations exact in the assembled output timeline', () => {
    const changed = { ...project(), clips: [clip('A', 14.001, 44.001), clip('B', 50.002, 80.002)] };
    const plan = buildSceneAssemblyPlan(selectSceneClips(changed, ['B', 'A'], source), source);
    expect(plan.segments.map(item => [item.outputStartSeconds, item.outputEndSeconds])).toEqual([[0, 30], [30, 60]]);
    expect(plan.totalSeconds).toBe(60);
  });
});
