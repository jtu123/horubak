import type { EditState } from './types';

export interface EditHistory { past: EditState[]; future: EditState[] }
export type EditHistories = Record<string, EditHistory>;
export const EMPTY_EDIT_HISTORY: EditHistory = { past: [], future: [] };
const LIMIT = 20;

export function rememberEdit(histories: EditHistories, key: string, current: EditState): EditHistories {
  const history = histories[key] ?? EMPTY_EDIT_HISTORY;
  return { ...histories, [key]: { past: [...history.past.slice(-(LIMIT - 1)), { ...current }], future: [] } };
}

export function stepEditHistory(histories: EditHistories, key: string, current: EditState, direction: 'undo' | 'redo') {
  const history = histories[key] ?? EMPTY_EDIT_HISTORY;
  const source = direction === 'undo' ? history.past : history.future;
  const edit = source.at(-1);
  if (!edit) return { histories, edit: undefined };
  const next: EditHistory = direction === 'undo'
    ? { past: history.past.slice(0, -1), future: [...history.future.slice(-(LIMIT - 1)), { ...current }] }
    : { past: [...history.past.slice(-(LIMIT - 1)), { ...current }], future: history.future.slice(0, -1) };
  return { histories: { ...histories, [key]: next }, edit: { ...edit } };
}

const STORAGE_KEY = 'horubak:edit-history:v1';
const MAX_STORED_BYTES = 512 * 1024;

/** 이 탭에 저장해 둔 실행 취소 이력을 읽는다. 형식이 다르면 버린다. */
export function loadEditHistories(storage: Pick<Storage, 'getItem'> | undefined = globalThis.sessionStorage): EditHistories {
  try {
    const raw = storage?.getItem(STORAGE_KEY);
    if (!raw) return {};
    const value: unknown = JSON.parse(raw);
    if (!value || typeof value !== 'object' || Array.isArray(value)) return {};
    const output: EditHistories = {};
    for (const [key, history] of Object.entries(value as Record<string, unknown>)) {
      const item = history as Partial<EditHistory> | null;
      if (item && Array.isArray(item.past) && Array.isArray(item.future)
        && [...item.past, ...item.future].every(edit => edit && typeof edit === 'object' && Number.isFinite((edit as EditState).start) && Number.isFinite((edit as EditState).end))) {
        output[key] = { past: item.past.slice(-LIMIT), future: item.future.slice(-LIMIT) };
      }
    }
    return output;
  } catch { return {}; }
}

/** 실행 취소 이력을 이 탭에 저장한다. 너무 크면 오래된 클립부터 뺀다. 저장 실패는 편집을 막지 않는다. */
export function saveEditHistories(histories: EditHistories, storage: Pick<Storage, 'setItem'> | undefined = globalThis.sessionStorage) {
  try {
    const entries = Object.entries(histories).filter(([, history]) => history.past.length || history.future.length);
    let text = JSON.stringify(Object.fromEntries(entries));
    while (text.length > MAX_STORED_BYTES && entries.length > 1) { entries.shift(); text = JSON.stringify(Object.fromEntries(entries)); }
    if (text.length <= MAX_STORED_BYTES) storage?.setItem(STORAGE_KEY, text);
  } catch { /* 저장 공간이 없거나 막혀 있으면 이번 탭 메모리에만 남긴다 */ }
}
