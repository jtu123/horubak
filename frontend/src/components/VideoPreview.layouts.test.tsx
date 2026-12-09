import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { VideoPreview } from './VideoPreview';
import { getActiveClip, manualEdit, normalizeProject } from '../workspace-model';
import type { EditState, Project } from '../types';

vi.mock('../store', () => ({ useWorkspace: () => ({ videos: { source: 'blob:local-preview' }, user: { id: 'owner' } }) }));
const project: Project = { id: 'source', title: '원본', sourceName: 'original.mp4', source: 'file', genre: 'general', duration: 120, status: 'ready', progress: 100, favorite: false, createdAt: '', updatedAt: '' };
const render = (layout: EditState['layout']) => renderToStaticMarkup(<VideoPreview project={project} edit={{ ...manualEdit(120), layout }} time={0} playing={false} onTime={() => {}} onPlaying={() => {}} />);

describe('merged saved-layout compatibility', () => {
  it('retains the contain class for full-original previews and cover for speaker previews', () => {
    expect(render('full')).toContain('full-frame');
    expect(render('speaker')).not.toContain('full-frame');
  });
  it.each(['material', 'split'] as const)('keeps saved %s settings while previewing the whole original with a preparation notice', layout => {
    const saved = normalizeProject({ ...project, clips: [{ id: 'clip', title: '저장 클립', createdAt: '', updatedAt: '', edit: { ...manualEdit(120), layout, subtitleHighlightKeywords: ['강조'], subtitlePosition: 'top', subtitleBold: false } }], activeClipId: 'clip' })!;
    const restored = normalizeProject(JSON.parse(JSON.stringify(saved)))!;
    expect(getActiveClip(restored)?.edit).toMatchObject({ layout, subtitleHighlightKeywords: ['강조'], subtitlePosition: 'top', subtitleBold: false });
    const html = render(layout);
    expect(html).toContain('full-frame');
    expect(html).toContain('원본 전체로 미리보기');
    expect(html).toContain('설정은 유지');
  });
});
