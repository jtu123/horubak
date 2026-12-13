import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { CandidateEvidence } from './CandidateEvidence';
import { recommendationSourceIssue } from '../recommendation-model';
import type { Candidate } from '../types';

const candidate: Candidate = { id: 'c', title: '후보', summary: '요약', reason: '선정 근거', start: 40, end: 80,
  evidenceIds: ['speech'], evidence: [{ id: 'speech', kind: 'speech', start: 35, end: 45, description: '후보 앞에서 시작하는 설명' }],
  recommendationRef: { jobId: 'job', candidateId: 'c', resultVersion: 1, sourceUploadId: 'upload', sourceSha256: 'b'.repeat(64), inputHash: 'a'.repeat(64) } };

describe('candidate original evidence', () => {
  it('renders a native evidence button with both original times even when evidence crosses the candidate boundary', () => {
    const html = renderToStaticMarkup(<CandidateEvidence candidate={candidate} disabled={false} onEvidence={() => {}} />);
    expect(html).toContain('type="button"');
    expect(html).toContain('말소리 근거 0:35부터 0:45까지 원본에서 확인');
    expect(html).toContain('후보 앞에서 시작하는 설명');
    expect(html).not.toContain('disabled');
  });
  it('disables evidence navigation until the pinned original has been verified', () => {
    for (const source of [null, { uploadId: 'replacement' }]) {
      const html = renderToStaticMarkup(<CandidateEvidence candidate={candidate}
        disabled={!!recommendationSourceIssue(candidate, source)} onEvidence={() => {}} />);
      expect(html).toContain('disabled=""');
    }
  });
});
