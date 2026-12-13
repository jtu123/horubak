import { describe, expect, it } from 'vitest';
import { playableScenes, sceneStep } from './SceneSequencePreview';
import { manualEdit } from '../workspace-model';
import type { Clip } from '../types';

const clip = (id: string, start: number, end: number) => ({ id, title: id, edit: { ...manualEdit(120), start, end } }) as unknown as Clip;

describe('합본 연속 미리보기', () => {
  it('구간이 원본 안에 있는 장면만 순서대로 남긴다', () => {
    expect(playableScenes([clip('a', 0, 30), undefined, clip('b', 100, 130), clip('c', 40, 80)], 120).map(item => item.id)).toEqual(['a', 'c']);
  });

  it('장면 끝에서 멈추면 다음 장면으로, 마지막이면 끝, 중간에 멈추면 일시정지로 본다', () => {
    expect(sceneStep(0, 3, 29.9, 30)).toBe('next');
    expect(sceneStep(2, 3, 30, 30)).toBe('done');
    expect(sceneStep(0, 3, 12, 30)).toBe('paused');
  });
});
