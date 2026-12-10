import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { ClipTimeline } from './ClipTimeline';
import type { Project } from '../types';

vi.mock('../store', () => ({ useWorkspace: () => ({ videos: { source: 'blob:local-source' }, user: { id: 'owner' } }) }));
const project: Project = { id: 'source', title: '원본', sourceName: 'source.mp4', source: 'file', sourceUploaded: true,
  genre: 'general', duration: 120, status: 'ready', progress: 100, favorite: false, createdAt: '', updatedAt: '' };
const render = (props: Partial<Parameters<typeof ClipTimeline>[0]> = {}) => renderToStaticMarkup(<ClipTimeline
  project={project} range={{ start: 30, end: 70 }} duration={120} title="선택 클립" time={42} onSeek={vi.fn()} onCommit={vi.fn()} {...props} />);

describe('reference source timeline', () => {
  it('pins every filmstrip frame to the confirmed source version instead of a replaced local video', () => {
    const html = render({ sourceVersion: 'version-2' });
    expect(html.match(/<video\b/g)).toHaveLength(8);
    expect(html.match(/src="\/api\/projects\/source\/source\?version=version-2"/g)).toHaveLength(8);
    expect(html).not.toContain('blob:local-source');
  });
  it('does not load source frames if the recommendation source is mismatched, while keeping original trim access', () => {
    const html = render({ blockedReason: '원본 불일치', sourceVersion: 'old-version' });
    expect(html).not.toContain('<video');
    expect(html).toContain('aria-label="클립 시작 구간 조절"');
    expect(html).toContain('aria-label="클립 종료 구간 조절"');
    expect(html).toContain('aria-label="원본 영상 탐색" min="10" max="90"');
  });
  it('shows only actual subtitle text and does not fabricate an audio or scene layer', () => {
    const html = render({ subtitle: '실제 저장 자막' });
    expect(html).toContain('aria-label="클립 자막 레이어"');
    expect(html).toContain('실제 저장 자막');
    expect(render()).not.toContain('클립 자막 레이어');
    expect(render({ subtitle: '  ' })).not.toContain('클립 자막 레이어');
    expect(html).not.toMatch(/waveform|audio-lane|scene-boundary/);
  });
  it('retains the seek value and source-coordinate handles independently of the visual layers', () => {
    const html = render({ subtitle: '자막' });
    expect(html).toContain('step="0.1" value="42"');
    expect(html).toMatch(/aria-label="클립 시작 구간 조절"[^>]*aria-valuenow="30"/);
    expect(html).toMatch(/aria-label="클립 종료 구간 조절"[^>]*aria-valuenow="70"/);
  });
});
