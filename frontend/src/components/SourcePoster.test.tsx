import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { SourcePoster } from './SourcePoster';
import type { Project } from '../types';

vi.mock('../store', () => ({ useWorkspace: () => ({ videos: { source: 'blob:local-preview' }, user: { id: 'owner' } }) }));

const project: Project = {
  id: 'source', title: '원본 확인', sourceName: 'original.mp4', source: 'file', sourceUploaded: true,
  genre: 'general', duration: 300, status: 'ready', progress: 100, favorite: false,
  createdAt: '', updatedAt: '',
};

describe('source poster identity', () => {
  it('uses the confirmed uploaded version before a stale local preview', () => {
    const markup = renderToStaticMarkup(<SourcePoster project={project} sourceVersion="upload-2" start={100} />);
    expect(markup).toContain('/api/projects/source/source?version=upload-2');
    expect(markup).not.toContain('blob:local-preview');
  });

  it('does not request a different source when the recommendation is blocked', () => {
    const markup = renderToStaticMarkup(<SourcePoster project={project} sourceVersion="upload-2" blockedReason="추천 당시의 원본과 달라요." />);
    expect(markup).not.toContain('<video');
    expect(markup).toContain('원본 버전 확인 필요');
  });

  it('does not replace a blocked recommendation with sample artwork', () => {
    const markup = renderToStaticMarkup(<SourcePoster project={{ ...project, source: 'sample' }} blockedReason="추천 근거 확인 필요" />);
    expect(markup).not.toContain('<video');
    expect(markup).not.toContain('HORUBAK STUDIO');
  });
});
