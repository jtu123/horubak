import { describe, expect, it } from 'vitest';
import { loadEditHistories, rememberEdit, saveEditHistories } from './edit-history';
import type { EditState } from './types';

const edit = (start: number) => ({ start, end: start + 30 }) as EditState;
const memory = () => { const data = new Map<string, string>(); return { getItem: (key: string) => data.get(key) ?? null, setItem: (key: string, value: string) => { data.set(key, value); }, data }; };

describe('edit history session storage', () => {
  it('restores undo history after a reload in the same tab', () => {
    const storage = memory();
    const histories = rememberEdit(rememberEdit({}, 'p:c', edit(0)), 'p:c', edit(5));
    saveEditHistories(histories, storage);
    expect(loadEditHistories(storage)['p:c'].past.map(item => item.start)).toEqual([0, 5]);
  });
  it('ignores broken or foreign data instead of crashing the editor', () => {
    for (const raw of ['not json', '[]', JSON.stringify({ 'p:c': { past: [{ start: 'x' }], future: [] } })]) {
      expect(loadEditHistories({ getItem: () => raw })).toEqual({});
    }
    expect(loadEditHistories(undefined)).toEqual({});
  });
  it('never throws when storage is full', () => {
    expect(() => saveEditHistories({ 'p:c': { past: [edit(0)], future: [] } }, { setItem: () => { throw new Error('quota'); } })).not.toThrow();
  });
});
