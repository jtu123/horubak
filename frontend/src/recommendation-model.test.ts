import { describe, expect, it } from 'vitest';
import { recommendationContextIssue, recommendationSourceIssue, savedClipCandidate } from './recommendation-model';
import { addProjectClip, normalizeProject, updateProjectClip } from './workspace-model';
import type { Candidate, Project } from './types';

const project: Project = { id: 'project', title: '원본', genre: 'general', status: 'ready', duration: 300,
  source: 'file', sourceName: 'source.mp4', favorite: false, progress: 100, createdAt: '2026-12-03T00:00:00Z', updatedAt: '2026-12-03T00:00:00Z' };
const candidate = (): Candidate => ({ id: 'candidate', title: '장면', summary: '요약', start: 20, end: 60, reason: '목적에 맞는 장면', score: null,
  evidenceIds: ['frame'], evidenceKind: 'scene', evidence: [{ id: 'frame', kind: 'scene', start: 30, end: 31, description: '관찰한 장면' }],
  recommendationRef: { jobId: 'job', resultVersion: 1, candidateId: 'candidate', inputHash: 'a'.repeat(64), sourceUploadId: 'upload', sourceSha256: 'b'.repeat(64),
    transcript: { jobId: 'stt', sourceSha256: 'b'.repeat(64) } } });

describe('saved recommendation identity', () => {
  it('preserves a separate candidate/evidence snapshot through save and restore without replacing edits on reanalysis', () => {
    const current = candidate();
    let saved = addProjectClip(project, 'clip', current);
    saved = updateProjectClip(saved, 'clip', { start: 21, subtitle: '내가 편집한 자막' });
    current.title = '다시 만든 제목'; current.evidence![0].description = '다른 근거';
    const restored = normalizeProject(JSON.parse(JSON.stringify(saved)))!;
    const clip = restored.clips![0];
    expect(clip.edit).toMatchObject({ start: 21, subtitle: '내가 편집한 자막' });
    expect(clip.recommendationRef).toEqual(candidate().recommendationRef);
    expect(savedClipCandidate(clip, [])).toMatchObject({ title: '장면', evidence: [{ description: '관찰한 장면' }] });
  });
  it('keeps the legacy adoption snapshot unchanged when the displayed candidate has evaluation metadata', () => {
    const original = candidate();
    const evaluated: Candidate = { ...original, score: 90, assessment: { candidateId: original.id, status: 'evaluated', score: 90,
      rank: 1, ratings: { purpose: 4, evidence: 3, clarity: 3 }, reason: '확인된 발화', evidenceIds: original.evidenceIds } };
    const legacy = addProjectClip(project, 'clip', original).clips![0];
    const adopted = addProjectClip(project, 'clip', evaluated).clips![0];
    expect(adopted.recommendationCandidate).toEqual(legacy.recommendationCandidate);
    expect(adopted.recommendationCandidate?.score).toBeNull();
    expect(adopted.recommendationCandidate).not.toHaveProperty('assessment');
  });
  it('blocks an unverified or replaced source instead of falling back to the current original', () => {
    const clip = addProjectClip(project, 'clip', candidate()).clips![0];
    expect(recommendationSourceIssue(clip, null)).toBeTruthy();
    expect(recommendationSourceIssue(clip, { uploadId: 'replacement' })).toBeTruthy();
    expect(recommendationSourceIssue(clip, { uploadId: 'upload' })).toBeNull();
    expect(recommendationSourceIssue({ ...clip, recommendationRef: { ...clip.recommendationRef!, sourceSha256: 'bad' } }, { uploadId: 'upload' })).toBeTruthy();
    expect(recommendationSourceIssue(addProjectClip(project, 'manual').clips![0], null)).toBeNull();
  });
  it('requires the exact pinned transcript for context review and preserves no-transcript support honestly', () => {
    const clip = addProjectClip(project, 'clip', candidate()).clips![0];
    expect(recommendationContextIssue(clip, { id: 'other', sourceSha256: 'b'.repeat(64) })).toBeTruthy();
    expect(recommendationContextIssue(clip, { id: 'stt', sourceSha256: 'c'.repeat(64) })).toBeTruthy();
    expect(recommendationContextIssue(clip, { id: 'stt', sourceSha256: 'b'.repeat(64) })).toBeNull();
    expect(recommendationContextIssue({ ...clip, recommendationRef: { ...clip.recommendationRef!, transcript: null } }, null)).toBeTruthy();
  });
  it('does not display a malformed saved snapshot or substitute a newly generated candidate', () => {
    const clip = addProjectClip(project, 'clip', candidate()).clips![0];
    const malformed = { ...clip, recommendationCandidate: { ...clip.recommendationCandidate!, reason: { unexpected: true } } };
    expect(savedClipCandidate(malformed as unknown as typeof clip, [candidate()])).toBeUndefined();
  });
});
