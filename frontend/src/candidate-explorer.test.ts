import { describe, expect, it } from 'vitest';
import { CANDIDATES } from './data';
import { DEFAULT_CANDIDATE_FILTERS, exploreCandidates, planCandidateAdoption } from './candidate-explorer';
import type { Candidate } from './types';

describe('candidate discovery and batch adoption', () => {
  const speech = CANDIDATES.lecture;
  const mixed = [...speech, ...CANDIDATES.general];
  it('searches title, summary and reason without changing source order or content', () => {
    expect(exploreCandidates(speech, { ...DEFAULT_CANDIDATE_FILTERS, query: '  조건  ' }).map(c => c.id)).toEqual(['lecture-2']);
    expect(exploreCandidates(speech, { ...DEFAULT_CANDIDATE_FILTERS, query: '일상의 사례' }).map(c => c.id)).toEqual(['lecture-1']);
    expect(exploreCandidates(speech, { ...DEFAULT_CANDIDATE_FILTERS, query: '없는 검색어' })).toEqual([]);
    expect(exploreCandidates(speech, DEFAULT_CANDIDATE_FILTERS)).toEqual(speech);
  });
  it('recognizes legacy speech evidence and combines type and duration filters', () => {
    expect(exploreCandidates(mixed, { ...DEFAULT_CANDIDATE_FILTERS, kind: 'speech', length: 'short' }).map(c => c.id)).toEqual(['lecture-2']);
    expect(exploreCandidates(mixed, { ...DEFAULT_CANDIDATE_FILTERS, kind: 'scene', length: 'long' })).toEqual([]);
    expect(exploreCandidates(mixed, { ...DEFAULT_CANDIDATE_FILTERS, kind: 'sound', length: 'long' }).map(c => c.id)).toEqual(['visual-3']);
  });
  it('includes exactly 45 seconds in the shorter group', () => {
    const boundary = [{ ...speech[0], start: 0, end: 45 }];
    expect(exploreCandidates(boundary, { ...DEFAULT_CANDIDATE_FILTERS, length: 'short' })).toHaveLength(1);
    expect(exploreCandidates(boundary, { ...DEFAULT_CANDIDATE_FILTERS, length: 'long' })).toHaveLength(0);
  });
  it('sorts by original time or ascending duration without mutating source arrays', () => {
    const source = [speech[2], speech[0], speech[1]];
    expect(exploreCandidates(source, { ...DEFAULT_CANDIDATE_FILTERS, sort: 'start' }).map(c => c.id)).toEqual(['lecture-1', 'lecture-2', 'lecture-3']);
    expect(exploreCandidates(source, { ...DEFAULT_CANDIDATE_FILTERS, sort: 'duration' }).map(c => c.id)).toEqual(['lecture-2', 'lecture-1', 'lecture-3']);
    expect(source[0].id).toBe('lecture-3');
  });
  it('preserves the evaluated rank when filters or original-time sorting change visible indices', () => {
    const ranked: Candidate[] = [{ ...speech[2], assessment: { candidateId: speech[2].id, status: 'evaluated', score: 100,
      rank: 1, ratings: { purpose: 4, evidence: 4, clarity: 4 }, reason: '직접 관련 발화', evidenceIds: speech[2].evidenceIds } },
      { ...speech[0], assessment: { candidateId: speech[0].id, status: 'evaluated', score: 75,
        rank: 2, ratings: { purpose: 3, evidence: 3, clarity: 3 }, reason: '관련 발화', evidenceIds: speech[0].evidenceIds } }];
    expect(exploreCandidates(ranked, DEFAULT_CANDIDATE_FILTERS).map(item => item.assessment?.rank)).toEqual([1, 2]);
    expect(exploreCandidates(ranked, { ...DEFAULT_CANDIDATE_FILTERS, sort: 'start' }).map(item => item.assessment?.rank)).toEqual([2, 1]);
    expect(exploreCandidates(ranked, { ...DEFAULT_CANDIDATE_FILTERS, query: speech[0].title })[0].assessment?.rank).toBe(2);
  });
  it('counts selected and new clips separately and ignores hidden or unknown IDs', () => {
    const plan = planCandidateAdoption(speech.slice(0, 2), ['lecture-1', 'lecture-2', 'lecture-3', 'missing'], ['lecture-1']);
    expect(plan.selected).toBe(2);
    expect(plan.existing).toBe(1);
    expect(plan.newCandidates.map(c => c.id)).toEqual(['lecture-2']);
  });
  it('does not create duplicates on repeated selections or re-adoption', () => {
    const first = planCandidateAdoption([...speech, speech[0]], ['lecture-1', 'lecture-1', 'lecture-2'], []);
    expect(first.newCandidates.map(c => c.id)).toEqual(['lecture-1', 'lecture-2']);
    const second = planCandidateAdoption(speech, ['lecture-1', 'lecture-2'], first.newCandidates.map(c => c.id));
    expect(second.newCandidates).toEqual([]);
    expect(second.existing).toBe(2);
  });
});
