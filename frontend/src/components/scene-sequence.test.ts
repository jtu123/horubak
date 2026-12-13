import { describe, expect, it } from 'vitest';
import { playableScenes } from './SceneSequencePreview';
import { manualEdit } from '../workspace-model';
import type { Clip } from '../types';

const clip = (id: string, start: number, end: number) => ({ id, title: id, edit: { ...manualEdit(120), start, end } }) as unknown as Clip;

describe('합본 연속 미리보기', () => {
  it('구간이 원본 안에 있는 장면만 순서대로 남긴다', () => {
    expect(playableScenes([clip('a', 0, 30), undefined, clip('b', 100, 130), clip('c', 40, 80)], 120).map(item => item.id)).toEqual(['a', 'c']);
  });
});
