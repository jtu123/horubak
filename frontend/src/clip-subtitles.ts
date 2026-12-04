import { buildSrt, rangeError } from './lib';
import type { EditState, Project, Utterance } from './types';

/** Read the complete clip range, not the transcript UI's current 100-row page. */
export async function loadClipSubtitleUtterances(
  range: Pick<EditState, 'start' | 'end'>,
  read: (start: number, end: number, signal: AbortSignal) => Promise<Utterance[]>,
  signal: AbortSignal,
  isCurrent: () => boolean,
): Promise<Utterance[]> {
  signal.throwIfAborted();
  const items = await read(range.start, range.end, signal);
  signal.throwIfAborted();
  if (!isCurrent()) throw new DOMException('전사나 클립이 변경됐어요. 현재 구간으로 다시 불러와 주세요.', 'AbortError');
  return items;
}

/** Download only the current source transcript, clipped to this clip's time range. */
export function getClipSubtitleExport(
  project: Project,
  edit: Pick<EditState, 'start' | 'end'>,
  transcript: Utterance[],
  loading = false,
) {
  const sample = project.source === 'sample';
  const invalid = rangeError(edit.start, edit.end, project.duration);
  const editable = project.status === 'ready' || project.status === 'completed';
  const content = !loading && editable && !invalid ? buildSrt(transcript, edit) : '';
  const description = loading ? '전사 불러오는 중…' : invalid ? '클립 구간을 확인해 주세요'
    : !editable ? '편집 준비가 끝난 뒤 받을 수 있어요' : !transcript.length ? '저장된 전사 없음'
    : !content ? '선택 구간 내 발화 없음' : sample ? 'SRT · 샘플 전사' : 'SRT · 저장된 원본 전사';
  return { content, available: !!content, sample, description, suffix: sample ? '_sample.srt' : '.srt' };
}
