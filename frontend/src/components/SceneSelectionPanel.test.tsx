import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { SceneSelectionPanel } from './SceneSelectionPanel';
import { manualEdit } from '../workspace-model';
import type { FullSource } from '../full-tracking-model';
import type { Clip, Project } from '../types';

const source: FullSource = { uploadId: '00000000-0000-4000-8000-000000000001', filename: 'scenes.mp4', size: 5000, duration: 180,
  generation: '123', checksum: 'local-checksum', objectKey: 'private/not-exported', width: 1920, height: 1080 };
const clip = (id: string, title: string, start: number, end: number): Clip => ({ id, title,
  edit: { ...manualEdit(source.duration), start, end }, createdAt: '2026-12-10T00:00:00Z', updatedAt: '2026-12-10T00:00:00Z' });
const project: Project = { id: 'project', title: '두 장면', genre: 'general', status: 'ready', source: 'file', sourceName: source.filename,
  duration: source.duration, fileSize: source.size, favorite: false, progress: 100, createdAt: '2026-12-10T00:00:00Z', updatedAt: '2026-12-10T00:00:00Z',
  clips: [clip('A', '개념 설명', 10, 40), clip('B', '문제 풀이', 90, 135)],
  sceneSelection: { schemaVersion: 1, source: { uploadId: source.uploadId, generation: source.generation, checksum: source.checksum,
    size: source.size, duration: source.duration }, clipIds: ['B', 'A'] } };
const render = (props: Partial<Parameters<typeof SceneSelectionPanel>[0]> = {}) => renderToStaticMarkup(<SceneSelectionPanel
  transcript={{ identity: 'none', job: null, loading: false, windowItems: [], contextItems: async () => [] }}
  project={project} source={source} pendingSave={false} saveError="" onChange={() => true} onClear={() => true} onEdit={() => {}} onExport={() => {}} {...props} />);
const planButton = (html: string) => html.match(/<button[^>]*data-scene-export="plan"[^>]*>/)?.[0];
const mp4Button = (html: string) => html.match(/<button[^>]*data-scene-export="mp4"[^>]*>/)?.[0];
const assembly = { aspectRatio: '16:9' as const, setAspectRatio: () => {}, rendering: false, issue: null,
  render: async () => {}, cancel: () => {} };

describe('source-bound scene selection panel', () => {
  it('offers a distinct MP4 action and common ratio after save while keeping the JSON plan', () => {
    const html = render({ assembly });
    expect(mp4Button(html)).not.toContain('disabled');
    expect(html).toContain('합본 MP4 받기');
    expect(html).toContain('aria-label="합본 화면 비율"');
    expect(html).toContain('모든 장면에 적용 · 개별 편집값은 유지');
    expect(planButton(html)).not.toContain('disabled');
    expect(project.clips![0].edit.aspectRatio).not.toBe('16:9');
  });
  it('blocks unsupported, pending and failed MP4 requests and explains progress with cancellation', () => {
    expect(mp4Button(render())).toContain('disabled');
    expect(mp4Button(render({ assembly, pendingSave: true }))).toContain('disabled');
    expect(mp4Button(render({ assembly, saveError: '저장 실패' }))).toContain('disabled');
    expect(mp4Button(render({ assembly: { ...assembly, issue: '이 서버는 합본을 지원하지 않아요.' } }))).toContain('disabled');
    const html = render({ assembly: { ...assembly, rendering: true } });
    expect(mp4Button(html)).toContain('disabled');
    expect(html).toContain('합본 출력 취소');
    expect(html).toContain('다른 프로젝트를 포함해 저장 내용이 바뀌면 출력을 중단');
    expect(html).not.toContain('생성 완료');
  });
  it('renders the saved selection order independently of the clip display order', () => {
    const html = render();
    expect(html.indexOf('data-scene-clip-id="B"')).toBeLessThan(html.indexOf('data-scene-clip-id="A"'));
    expect(html).toContain('문제 풀이 위로 이동');
    expect(html).toContain('개념 설명 아래로 이동');
    expect(html).toContain('총 1:15');
    expect(html).toContain('1:30 — 2:15');
    expect(html).toContain('0:10 — 0:40');
    expect(html).toContain('합본 계획 받기');
    expect(html).toContain('JSON');
    expect(html).not.toContain('MP4 생성 완료');
  });
  it('blocks plan export while saving or after a save failure', () => {
    const pending = render({ pendingSave: true });
    expect(pending).toContain('변경 내용 저장 중');
    expect(planButton(pending)).toContain('disabled=""');
    const failed = render({ saveError: '서버 저장 충돌' });
    expect(failed).toContain('서버 저장 충돌');
    expect(failed).toContain('role="alert"');
    expect(planButton(failed)).toContain('disabled=""');
  });
  it('blocks changed or missing originals without displaying a successful render', () => {
    for (const replacement of [null, { ...source, generation: '124' }]) {
      const html = render({ source: replacement });
      expect(html).toContain('role="alert"');
      expect(planButton(html)).toContain('disabled=""');
      expect(html).not.toContain('생성 완료');
    }
  });
  it('keeps a missing clip visible as a broken reference that can be cleared', () => {
    const html = render({ project: { ...project, clips: project.clips?.filter(item => item.id !== 'B') } });
    expect(html).toContain('삭제된 클립');
    expect(html).toContain('목록 비우기');
    expect(html).toContain('role="alert"');
    expect(planButton(html)).toContain('disabled=""');
  });
  it('offers exactly one continuous preview action for the saved sequence', () => {
    expect(render().match(/이어서 미리보기/g)).toHaveLength(1);
  });
  it('offers an honest empty state without creating a source binding or a fake clip', () => {
    const html = render({ project: { ...project, sceneSelection: undefined }, source: null });
    expect(html).toContain('선택한 장면이 없어요');
    expect(html).toContain('서버 원본을 확인');
    expect(html).not.toContain('data-scene-clip-id=');
    expect(planButton(html)).toContain('disabled=""');
  });
});
