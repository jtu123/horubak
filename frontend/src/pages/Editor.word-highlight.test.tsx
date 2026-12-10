import { renderToStaticMarkup } from 'react-dom/server';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { Editor } from './Editor';
import { manualEdit } from '../workspace-model';
import type { MediaConfig } from '../services/media-render';
import type { Project, Utterance } from '../types';

vi.mock('../services/api', async importOriginal => ({ ...await importOriginal<typeof import('../services/api')>(), MP4_RENDER_ENABLED: true }));
vi.mock('../store', () => ({ useWorkspace: () => ({ projects: [project], notify: vi.fn(), videos: {}, storageError: false,
  createClip: vi.fn(), selectClip: vi.fn(), updateClip: vi.fn(), updateProject: vi.fn(), serverAuth: true, user: { id: 'owner', guest: false }, syncStatus: 'saved' }) }));
vi.mock('../services/useMediaConfig', () => ({ useMediaConfig: () => ({ config: supported ? config : null, error: '' }) }));
vi.mock('../services/useProjectTranscript', () => ({ useProjectTranscript: () => ({ source: null, job: completed ? {
  state: 'completed', processedSeconds: 120, duration: 120, completedChunks: 1, totalChunks: 1, segmentCount: items.length,
} : null, items, windowItems: items, windowStart: 0, operation: null, supported: true, configured: true,
  identity: 'fixed', loading: false, analyzing: false, error: '', contextReady: true }) }));
vi.mock('../services/usePlaybackTranscript', () => ({ usePlaybackTranscript: () => ({ items, error: '' }) }));
vi.mock('../components/VideoPreview', () => ({ VideoPreview: () => <div>원본 미리보기</div>, SourceReconnect: () => null }));

const config: MediaConfig = { protocol: 'mp4-v1', enabled: true, mode: 'cloud', maxClipSeconds: 60, maxOutputBytes: 134217728,
  processingTimeoutSeconds: 120, totalTimeoutSeconds: 180, layouts: ['full', 'speaker'], wordHighlightVersion: 1 };
const project: Project = { id: 'project', title: '프로젝트', sourceName: 'source.mp4', source: 'file', genre: 'general', duration: 120,
  status: 'ready', progress: 100, favorite: false, createdAt: '', updatedAt: '', clips: [{ id: 'clip', title: '클립',
    edit: { ...manualEdit(120), start: 30, end: 60, subtitleVisible: true }, createdAt: '', updatedAt: '' }], activeClipId: 'clip' };
let supported = true, completed = true;
let items: Utterance[] = [];
const render = () => renderToStaticMarkup(<MemoryRouter initialEntries={['/projects/project/editor?clip=clip']}><Routes>
  <Route path="/projects/:id/editor" element={<Editor />} /></Routes></MemoryRouter>);
const toggle = (html: string) => html.match(/<button[^>]*aria-label="말하는 어절 강조"[^>]*>/)?.[0];
beforeEach(() => { supported = true; completed = true; items = [{ id: 'u', start: 35, end: 37, text: '발화', speaker: '',
  words: [{ startSeconds: 35, endSeconds: 36, text: '발화' }] }]; delete project.clips![0].edit.subtitleWordHighlight; });

describe('saved speaking-word highlight control', () => {
  it('offers an unchecked switch only when server support, completed transcription and a real clip word exist', () => {
    expect(toggle(render())).toContain('aria-checked="false"');
    expect(toggle(render())).not.toContain('disabled');
    supported = false;
    const html = render(); expect(toggle(html)).toContain('disabled'); expect(html).toContain('이 출력 서버는 말하는 어절 강조를 지원하지 않아요.');
  });
  it('does not enable a silent clip using words from elsewhere in a fetched transcript window', () => {
    items[0].words = [{ startSeconds: 5, endSeconds: 6, text: '다른 구간' }];
    expect(toggle(render())).toContain('disabled');
    items[0].words = [{ startSeconds: 29, endSeconds: 30, text: '직전 구간' }];
    expect(toggle(render())).toContain('disabled');
    items[0].words = [{ startSeconds: 60, endSeconds: 61, text: '직후 구간' }];
    expect(toggle(render())).toContain('disabled');
  });
  it('requires a completed server transcript but always permits disabling an existing setting', () => {
    completed = false; expect(toggle(render())).toContain('disabled');
    project.clips![0].edit.subtitleWordHighlight = true; supported = false;
    expect(toggle(render())).toContain('aria-checked="true"'); expect(toggle(render())).not.toContain('disabled');
  });
});
