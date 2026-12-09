import { renderToStaticMarkup } from 'react-dom/server';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { describe, expect, it, vi } from 'vitest';
import { Results } from './Results';
import { manualEdit } from '../workspace-model';
import type { Project } from '../types';

vi.mock('../services/api', () => ({ MP4_RENDER_ENABLED: false, requestBlob: vi.fn() }));
vi.mock('../store', () => ({ useWorkspace: () => ({ projects: [project], notify: vi.fn(), videos: {}, storageError: false, selectClip: vi.fn(), updateProject: vi.fn(), serverAuth: false, user: { id: 'guest', guest: true }, syncStatus: 'synced' }) }));
vi.mock('../services/useProjectTranscript', () => ({ useProjectTranscript: () => ({ source: null, job: null, identity: 'test', loading: false, analyzing: false, error: '', contextReady: true, contextItems: async () => [], windowItems: [{ id: 'u', start: 0, end: 2, text: '저장 전사', speaker: '발화' }], reload: vi.fn() }) }));
const edit = { ...manualEdit(120), start: 0, end: 30 };
const project: Project = { id: 'sample', title: '저장된 프로젝트', sourceName: 'sample.mp4', source: 'sample', genre: 'lecture', duration: 120, status: 'ready', progress: 100, favorite: false, createdAt: '', updatedAt: '', clips: [{ id: 'clip', title: '저장된 클립', edit, createdAt: '', updatedAt: '' }], activeClipId: 'clip' };

describe('unconnected MP4 result screen', () => {
  it('keeps SRT and edit JSON downloads available while the unconnected MP4 is disabled and explained', () => {
    const html = renderToStaticMarkup(<MemoryRouter initialEntries={['/projects/sample/results?clip=clip']}><Routes><Route path="/projects/:id/results" element={<Results />} /></Routes></MemoryRouter>);
    const buttons = html.match(/<button\b[^>]*>[\s\S]*?<\/button>/g) ?? [];
    const mp4 = buttons.find(button => button.includes('MP4 영상'));
    expect(mp4).toMatch(/^<button\b[^>]*\bdisabled=""/);
    expect(mp4).toContain('출력 서버 연결 준비 중');
    expect(buttons.find(button => button.includes('샘플 자막'))).not.toMatch(/^<button\b[^>]*\bdisabled=""/);
    expect(buttons.find(button => button.includes('편집 정보'))).not.toMatch(/^<button\b[^>]*\bdisabled=""/);
    expect(html).toContain('MP4 출력은 아직 연결되지 않았어요.');
  });
});
