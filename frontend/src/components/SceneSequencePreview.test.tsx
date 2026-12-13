import type { ReactElement, ReactNode } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { manualEdit } from '../workspace-model';
import { subtitleWordParts } from '../transcript-words';
import type { FullSource } from '../full-tracking-model';
import type { FullTranscriptionJob } from '../full-transcription-model';
import type { Clip, Project, Utterance } from '../types';
import { SceneSequencePreview } from './SceneSequencePreview';
import { VideoPreview } from './VideoPreview';

// Match the existing Node-only component tests. Keep refs and state between
// renders so multiple native events can arrive before the next React commit.
const hooks = vi.hoisted(() => {
  let cursor = 0;
  const slots: unknown[] = [];
  const cleanups: Array<(() => void) | void> = [];
  const effects: Array<() => void> = [];
  return {
    render() { cursor = 0; },
    reset() { cleanups.splice(0).forEach(cleanup => cleanup?.()); slots.length = 0; effects.length = 0; },
    effect(run: () => (() => void) | void, deps: unknown[]) {
      const slot = cursor++;
      const previous = slots[slot] as unknown[] | undefined;
      if (!previous || deps.some((value, index) => value !== previous[index])) {
        effects.push(() => { cleanups[slot]?.(); cleanups[slot] = run(); });
      }
      slots[slot] = deps;
    },
    commit() { effects.splice(0).forEach(run => run()); },
    useState<T>(initial: T) {
      const slot = cursor++;
      if (!(slot in slots)) {
        const state = { value: initial, set: (value: T | ((prev: T) => T)) => {
          state.value = typeof value === 'function' ? (value as (prev: T) => T)(state.value) : value;
        } };
        slots[slot] = state;
      }
      const state = slots[slot] as { value: T; set: (value: T) => void };
      return [state.value, state.set];
    },
    useRef<T>(current: T) { const slot = cursor++; return slots[slot] ??= { current }; },
  };
});
vi.mock('react', async original => ({
  ...await original<typeof import('react')>(), useRef: hooks.useRef, useState: hooks.useState,
  useCallback: (callback: unknown) => callback, useEffect: hooks.effect, useLayoutEffect: hooks.effect,
}));
vi.mock('../store', () => ({ useWorkspace: () => ({ videos: {} }) }));
afterEach(() => { hooks.reset(); vi.unstubAllGlobals(); });

const project = { id: 'match', source: 'file', duration: 662.757 } as Project;
const source: FullSource = { uploadId: 'source', objectKey: 'original', generation: '2', checksum: 'current',
  filename: 'match.mp4', width: 1920, height: 1080, size: 512, duration: project.duration };
const clip = (id: string, start: number, end: number): Clip => ({
  id, title: id, edit: { ...manualEdit(project.duration), start, end }, createdAt: '', updatedAt: '',
});
const a = clip('A', 160, 200), b = clip('B', 40, 70), c = clip('C', 160, 200);
function nodes(node: ReactNode): ReactElement<Record<string, unknown>>[] {
  if (Array.isArray(node)) return node.flatMap(nodes);
  if (!node || typeof node !== 'object' || !('props' in node)) return [];
  const element = node as ReactElement<Record<string, unknown>>;
  return [element, ...nodes(element.props.children as ReactNode)];
}

type Reader = (start: number, end: number, signal: AbortSignal) => Promise<Utterance[]>;
function preview(scenes: Clip[], windowItems: Utterance[] = [], job: FullTranscriptionJob | null = null, read: Reader = async () => windowItems) {
  const transcript = { windowItems, identity: 'source', loading: false, job, contextItems: vi.fn(read) };
  vi.stubGlobal('window', { requestAnimationFrame: vi.fn(), cancelAnimationFrame: vi.fn() });
  let frameHandle = 0;
  let nextFrame: VideoFrameRequestCallback | undefined;
  const media = {
    currentTime: 0, paused: true, seeking: false,
    requestVideoFrameCallback(callback: VideoFrameRequestCallback) {
      nextFrame = callback;
      return ++frameHandle;
    },
    cancelVideoFrameCallback(handle: number) { if (handle === frameHandle) nextFrame = undefined; },
    pause() { this.paused = true; },
    async play() { this.paused = false; },
  };
  function render() {
    hooks.render();
    const modal = nodes(SceneSequencePreview({ project, scenes, transcript, source, onClose: vi.fn() }));
    const player = modal.find(node => node.type === VideoPreview)!.props as Parameters<typeof VideoPreview>[0];
    const controls = nodes(VideoPreview(player));
    const video = controls.find(node => node.type === 'video')!.props;
    (video.ref as { current: typeof media }).current = media;
    hooks.commit();
    const status = (modal.find(node => node.props.role === 'status')!.props.children as ReactNode[]).join('');
    return {
      player, status, media, transcript, alert: modal.find(node => node.props.role === 'alert')?.props.children,
      ended() {
        (video.onEnded as (event: unknown) => void)({ currentTarget: Object.assign(media, { ended: true }) });
      },
      click(label: string) {
        const button = controls.find(node => node.props['aria-label'] === label)
          ?? modal.find(node => node.type === 'button' && [node.props.children].flat().includes(label))!;
        (button.props.onClick as () => void)();
      },
      frame(mediaTime: number, currentTime: number, seeking = false) {
        Object.assign(media, { currentTime, seeking });
        if (!nextFrame) throw new Error('프레임 콜백이 등록되지 않았습니다.');
        const callback = nextFrame;
        nextFrame = undefined;
        callback(0, { mediaTime } as VideoFrameCallbackMetadata);
      },
      update(time: number) {
        media.currentTime = time;
        const emit = () => (video.onTimeUpdate as (event: { currentTarget: typeof media }) => void)({ currentTarget: media });
        emit();
        // A script-initiated seek can itself queue another timeupdate.
        if (media.currentTime !== time) emit();
      },
    };
  }
  render().click('미리보기 재생');
  return render;
}

const completed = { state: 'completed', duration: project.duration, source } as FullTranscriptionJob;
const far = clip('far', 360, 400);
const withCaptions = (scene: Clip) => ({ ...scene, edit: { ...scene.edit, subtitleVisible: true, subtitle: '프로젝트 제목' } });
const firstCue = { id: 'start', start: 40, end: 40.04, speaker: '발화', text: '첫 발화' };
const settle = () => new Promise(resolve => setTimeout(resolve, 0));

describe('합본 자막 경계와 비동기 전환', () => {
  it('같은 전사 창에 속한 A와 B는 한 번만 읽고 각 장면의 원본 시각으로 표시한다', async () => {
    const render = preview([a, b].map(withCaptions), [], completed, async () => [firstCue]);
    await settle();
    const first = render();
    expect(first.transcript.contextItems).toHaveBeenCalledTimes(1);
    expect(first.player.edit.subtitle).toBe('');
    first.update(200);
    const next = render();
    expect(next.player.edit.subtitle).toBe('첫 발화');
    expect(next.transcript.contextItems).toHaveBeenCalledTimes(1);
  });

  it('다음 장면을 미리 읽어 첫 발화부터 표시하고 같은 구간을 다시 요청하지 않는다', async () => {
    const render = preview([far, b, clip('later', 620, 660)].map(withCaptions), [], completed, async start => start === 40 ? [firstCue] : []);
    await settle();
    const first = render();
    expect(first.transcript.contextItems.mock.calls.map(([start]) => start)).toEqual([360, 40]);
    expect(first.media.paused).toBe(false);
    first.update(400);
    const next = render();
    expect(next.player.edit.subtitle).toBe('첫 발화');
    expect(next.media).toMatchObject({ currentTime: 40, paused: false });
    expect(next.transcript.contextItems.mock.calls.filter(([start]) => start === 40)).toHaveLength(1);
  });

  it.each([false, true])('전환 시 진행 중인 조회를 이어받고 대기 중 일시정지 의사를 유지한다 (정지 %s)', async pause => {
    let resolve!: (items: Utterance[]) => void;
    const waiting = new Promise<Utterance[]>(done => { resolve = done; });
    const render = preview([far, b].map(withCaptions), [], completed, async start => start === 40 ? waiting : []);
    await settle();
    render().update(400);
    const next = render();
    expect(next.media).toMatchObject({ currentTime: 40, paused: true });
    expect(next.status).toContain('자막');
    if (pause) next.click('일시 정지');
    resolve([firstCue]); await settle();
    const ready = render();
    expect(ready.transcript.contextItems.mock.calls.filter(([start]) => start === 40)).toHaveLength(1);
    expect(ready.player.edit.subtitle).toBe('첫 발화');
    expect(ready.media).toMatchObject({ currentTime: 40, paused: pause });
  });

  it('건너뛰거나 닫은 장면의 요청을 취소하고 늦은 응답은 반영하지 않는다', async () => {
    let resolve!: (items: Utterance[]) => void;
    const waiting = new Promise<Utterance[]>(done => { resolve = done; });
    const render = preview([b, far].map(withCaptions), [], completed, async start => start === 40 ? waiting : []);
    const start = render();
    expect(start.media.paused).toBe(true);
    const signal = start.transcript.contextItems.mock.calls[0][2];
    start.click('다음 장면'); render();
    expect(signal.aborted).toBe(true);
    resolve([firstCue]); await settle();
    const next = render();
    expect(next.media).toMatchObject({ currentTime: 360, paused: false });
    expect(next.player.edit.subtitle).toBe('');
    next.click('이전 장면');
    const active = render().transcript.contextItems.mock.calls.at(-1)![2];
    expect(active.aborted).toBe(false);
    hooks.reset();
    expect(active.aborted).toBe(true);
  });

  it('조회 실패 시 경고하고 자막을 기다리며 멈추지 않는다', async () => {
    const render = preview([withCaptions(b)], [], completed, async () => { throw new Error('전사 조회 실패'); });
    await settle();
    expect(render().alert).toBe('전사 조회 실패');
    expect(render().media.paused).toBe(false);
  });

  it('같은 전사 창의 다음 장면에서 일시 오류를 복구하고 다시 돌아와도 성공한 자막을 공유한다', async () => {
    const read = vi.fn<Reader>().mockRejectedValueOnce(new Error('일시 오류')).mockResolvedValue([firstCue]);
    const render = preview([a, b].map(withCaptions), [], completed, read);
    await settle();
    const first = render();
    expect(first.alert).toBe('일시 오류');
    first.update(200);
    expect(render().media.paused).toBe(true);
    await settle();
    const second = render();
    expect(second.alert).toBeUndefined();
    expect(second.player.edit.subtitle).toBe('첫 발화');
    expect(second.media).toMatchObject({ currentTime: 40, paused: false });
    second.click('이전 장면');
    expect(render().alert).toBeUndefined();
    expect(read).toHaveBeenCalledTimes(2);
  });

  it('재시도 중에는 중복 요청을 막고 사용자가 일시정지하면 자막 복구 뒤에도 정지한다', async () => {
    const read = vi.fn<Reader>().mockRejectedValueOnce(new Error('전사 조회 실패')).mockResolvedValue([firstCue]);
    const render = preview([withCaptions(b)], [], completed, read);
    await settle();
    render().click('자막 다시 불러오기');
    const waiting = render();
    expect(waiting.media.paused).toBe(true);
    waiting.click('일시 정지');
    await settle();
    expect(render().player.edit.subtitle).toBe('첫 발화');
    expect(render().media.paused).toBe(true);
    expect(read).toHaveBeenCalledTimes(2);
  });

  it('끝과 동시에 시작하는 다음 발화를 숨기고 다시 재생하면 첫 자막을 복원한다', () => {
    const render = preview([withCaptions(b)], [firstCue, { ...firstCue, id: 'outside', start: 70, end: 72, text: '선택 밖' }]);
    render().update(70);
    const done = render();
    expect(done.status).toContain('0:30 / 0:30');
    expect(done.player.edit.subtitle).toBe('');
    expect(done.player.words).toBeUndefined();
    done.click('처음부터 다시');
    expect(render().player.edit.subtitle).toBe('첫 발화');
  });
});

describe('합본 장면 전환', () => {
  it('업로드 ID가 같아도 이전 원본 세대의 전사는 요청하지 않는다', () => {
    const job = { state: 'completed', duration: project.duration, source: { ...source, generation: '1' } } as FullTranscriptionJob;
    const render = preview([{ ...a, edit: { ...a.edit, subtitleVisible: true } }], [], job);
    expect(render().transcript.contextItems).not.toHaveBeenCalled();
  });

  it('원본 자체가 끝나도 다음 장면으로 이동하고 같은 시각의 다른 클립에서도 재생을 재개한다', () => {
    const render = preview([clip('tail', project.duration - 40, project.duration), a, c]);
    render().ended();
    expect(render().media).toMatchObject({ currentTime: 160, paused: false });
    render().update(199.9);
    render().update(200);
    const last = render();
    expect(last.media).toMatchObject({ currentTime: 160, paused: false });
    expect(last.status).not.toContain('마지막 장면');
  });

  it('원본 시각으로 각 장면의 발화를 표시하고 무음 구간에는 프로젝트 제목을 표시하지 않는다', () => {
    const scenes = [a, b].map(scene => ({ ...scene, edit: { ...scene.edit, subtitleVisible: true, subtitle: '프로젝트 제목' } }));
    const render = preview(scenes, [
      { id: '1', start: 51, end: 52, speaker: '발화', text: '전반 슈팅' },
      { id: '2', start: 178, end: 179, speaker: '발화', text: '동점골' },
    ]);
    render().update(178.5);
    expect(render().player.edit.subtitle).toBe('동점골');
    render().update(200);
    expect(render().player.edit.subtitle).toBe('');
    render().update(51.5);
    expect(render().player.edit.subtitle).toBe('전반 슈팅');
  });

  it.each([{ first: a, second: b }, { first: b, second: c }])(
    '$first.id → $second.id 자동 전환 후 두 번째 장면을 재생하고 70초에서 끝난다', ({ first, second }) => {
      const render = preview([first, second]);
      render().update(first.edit.end - 0.2);
      render().update(first.edit.end);
      const next = render();
      expect(next.player.edit).toEqual(second.edit);
      expect(next.player.time).toBe(second.edit.start);
      expect(next.player.playing).toBe(true);
      expect(next.media).toMatchObject({ currentTime: second.edit.start, paused: false });
      next.update(second.edit.start + 2);
      expect(render().status).toContain(first.edit.start === 160 ? '0:42 / 1:10' : '0:32 / 1:10');
      render().update(second.edit.end - 0.2);
      render().update(second.edit.end);
      const done = render();
      expect(done.player.playing).toBe(false);
      expect(done.media).toMatchObject({ currentTime: second.edit.end, paused: true });
      expect(done.status).toContain('1:10 / 1:10');
      expect(done.status).toContain('마지막 장면');
    });

  it('마지막 장면의 끝에 도달하면 시작점으로 되감지 않고 전체 재생 시간을 유지한다', () => {
    const render = preview([b]);
    render().update(69.8);
    render().update(70);
    expect(render().status).toContain('0:30 / 0:30');
  });

  it('탐색과 늦은 프레임은 무시하고 두 시각이 끝에 도달한 프레임만 한 번 전환한다', () => {
    const render = preview([a, b, c]);
    render().frame(200, 200, true);
    expect(render().player.sequence?.clipId).toBe(a.id);
    render().frame(199.9, 200);
    expect(render().player.sequence?.clipId).toBe(a.id);
    render().frame(200, 199.9);
    expect(render().player.sequence?.clipId).toBe(a.id);

    render().frame(200, 200);
    const next = render();
    expect(next.player.sequence?.clipId).toBe(b.id);
    expect(next.media).toMatchObject({ currentTime: 40, paused: false });
    // A queued frame still carries A's timestamp, but timeupdate reads B's live clock.
    next.frame(200, 40);
    next.update(next.media.currentTime);
    expect(render().player).toMatchObject({ sequence: { clipId: b.id }, time: 40, playing: true });
  });

  it('마지막 timeupdate가 끝에서 1초 이상 떨어져 있어도 구간을 지나면 전환한다', () => {
    const render = preview([a, b]);
    render().update(198.5);
    render().update(200.1);
    expect(render().player).toMatchObject({ playing: true, time: 40, edit: b.edit });
  });

  it('끝 0.2초 전의 수동 일시 정지는 다음 장면으로 넘기지 않는다', () => {
    const render = preview([a, b]);
    render().update(199.8);
    render().click('일시 정지');
    expect(render().player).toMatchObject({ playing: false, time: 199.8, edit: a.edit });
  });
});

describe('합본 자막의 프레임 동기화', () => {
  it('처음으로 되감은 직후 새 프레임보다 먼저 온 timeupdate가 첫 발화를 지우지 않는다', () => {
    const render = preview([withCaptions(b)], [firstCue]);
    render().frame(40.2, 40.205);
    expect(render().player.edit.subtitle).toBe('');
    render().click('구간 처음으로');
    render().update(40);
    render().frame(40.01, 40.015);
    expect(render().player.edit.subtitle).toBe('첫 발화');
  });

  it('프레임이 도착하지 않는 동안에도 timeupdate로 자막을 갱신한다', () => {
    const render = preview([withCaptions(b)], [firstCue, { ...firstCue, start: 41, end: 42, text: '두 번째' }]);
    render().frame(40.01, 40.015);
    render().update(41.3);
    expect(render().player.edit.subtitle).toBe('두 번째');
    render().update(42.1);
    expect(render().player.edit.subtitle).toBe('');
  });

  it.each([
    [43.227, 43.32, 43.44, 43.493],
    [53.055, 53.18, 53.28, 53.333],
    [68.192, 68.25, 68.41, 68.464],
  ])('timeupdate가 %s초에서 발화를 건너뛰어도 %s초 첫 프레임에 자막을 표시한다', (before, start, end, after) => {
    const render = preview([withCaptions(b)], [{ ...firstCue, start, end, text: '네.' }]);
    render().update(before);
    expect(render().player.edit.subtitle).toBe('');
    render().frame(start, start + .005);
    expect(render().player.edit.subtitle).toBe('네.');
    render().frame(end, end + .005);
    expect(render().player.edit.subtitle).toBe('');
    render().update(after);
    expect(render().player.edit.subtitle).toBe('');
  });

  it('한 발화에서 timeupdate 사이에 강조 어절이 바뀐다', () => {
    const scene = withCaptions(b);
    scene.edit.subtitleWordHighlight = true;
    const render = preview([scene], [{ ...firstCue, end: 40.2, text: '전반 슈팅', words: [
      { startSeconds: 40, endSeconds: 40.1, text: '전반' },
      { startSeconds: 40.1, endSeconds: 40.2, text: '슈팅' },
    ] }]);
    const active = () => {
      const { player } = render();
      return subtitleWordParts(player.edit.subtitle, player.words, player.time).find(part => part.active)?.text;
    };
    expect(active()).toBe('전반');
    render().frame(40.1, 40.105);
    expect(active()).toBe('슈팅');
    render().frame(40.2, 40.205);
    expect(active()).toBeUndefined();
  });

  it('이전 장면의 늦은 프레임과 탐색·일시정지 중 프레임은 현재 자막을 바꾸지 않는다', () => {
    const render = preview([a, b].map(withCaptions), [firstCue, { ...firstCue, start: 199, end: 200, text: '이전 발화' }]);
    render().update(200);
    render().frame(199.9, 40);
    expect(render().player.edit.subtitle).toBe('첫 발화');
    render().frame(40.06, 40.06, true);
    expect(render().player.edit.subtitle).toBe('첫 발화');
    render().click('일시 정지');
    render().frame(40.08, 40.08);
    expect(render().player.edit.subtitle).toBe('첫 발화');
  });
});
