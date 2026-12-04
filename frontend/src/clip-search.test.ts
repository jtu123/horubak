import { describe, expect, it } from 'vitest';
import { searchClips } from './clip-search';
import { manualEdit } from './workspace-model';
import type { Clip } from './types';

const clips: Clip[] = ['개념 설명', '문제 풀이 DEMO', '문제 풀이 DEMO'].map((title, index) => ({
  id: `clip-${index}`, title,
  edit: { ...manualEdit(180), start: index * 30, end: index * 30 + 30, subtitle: '자막 전용 단어' },
  createdAt: '2026-12-04T00:00:00Z', updatedAt: '2026-12-04T00:00:00Z',
}));

describe('saved clip title search', () => {
  it('normalizes whitespace and case while retaining duplicate titles in saved order', () => {
    expect(searchClips(clips, '  문 제\n풀이 deMo  ').map(clip => clip.id)).toEqual(['clip-1', 'clip-2']);
    expect(searchClips(clips, '개념설명').map(clip => clip.id)).toEqual(['clip-0']);
  });

  it('searches titles only and reports no match instead of searching edits or IDs', () => {
    for (const query of ['자막 전용 단어', 'clip-1', '없는 제목']) expect(searchClips(clips, query)).toEqual([]);
  });

  it('keeps every clip on an empty query without mutating the list, IDs or edits', () => {
    const before = structuredClone(clips);
    const found = searchClips(clips, '문제');
    expect(searchClips(clips, '')).toEqual(clips);
    expect(searchClips(clips, ' \n\t ')).toEqual(clips);
    expect(found[0]).toBe(clips[1]);
    expect(clips).toEqual(before);
  });
});
