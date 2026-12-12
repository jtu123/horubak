import { useCallback, useState } from 'react';
import { createNaturalEditRequests, parseNaturalEditCommand, validateNaturalEditCommand } from '../natural-edit-command';
import { getOutputProfile } from '../output-profile';
import type { useWorkspace } from '../store';
import type { EditState } from '../types';
import { analysisApi } from './analysis';

export const NATURAL_COMMAND_PENDING = '편집 요청을 해석하고 있어요.';
const NOT_APPLIED = '변경 사항을 적용하지 않았어요. 현재 편집 상태와 저장 권한을 확인해 주세요.';

/**
 * 편집 화면의 "말로 편집하기" 상태와 요청.
 *
 * - 요청 하나가 진행 중일 때 편집 상태가 바뀌면 cancel()로 그 요청의 결과를 버린다.
 *   (Editor가 클립·원본·편집값이 바뀔 때마다 cancel을 부른다.)
 * - AI 해석이 실패하면 브라우저 안의 간단한 규칙으로 한 번 더 해석해 본다.
 */
export function useNaturalCommand() {
  const [command, setCommand] = useState('');
  const [message, setMessage] = useState('');
  const [loading, setLoading] = useState(false);
  const [requests] = useState(createNaturalEditRequests);

  const cancel = useCallback(() => {
    requests.invalidate(); setLoading(false);
    setMessage(current => current === NATURAL_COMMAND_PENDING ? '편집 상태가 바뀌어 이전 요청을 취소했어요. 다시 요청해 주세요.' : current);
  }, [requests]);
  /** 화면을 떠날 때: 진행 중인 요청의 결과만 버리고 문구는 그대로 둔다. */
  const invalidate = useCallback(() => requests.invalidate(), [requests]);

  const apply = async ({ edit, duration, commit, notify }: {
    edit: EditState;
    duration: number;
    commit: (patch: Partial<EditState>) => boolean;
    notify: ReturnType<typeof useWorkspace>['notify'];
  }) => {
    const instruction = command.trim();
    if (!instruction) { setMessage('편집 요청을 입력해 주세요.'); return; }
    const pending = requests.begin();
    setLoading(true); setMessage(NATURAL_COMMAND_PENDING);
    try {
      const interpreted = await analysisApi.interpretEdit(instruction, {
        subtitlePosition: edit.subtitlePosition, subtitleSize: edit.subtitleSize, aspectRatio: getOutputProfile(edit.aspectRatio).ratio,
        start: edit.start, end: edit.end, sourceDuration: duration,
      }, pending.signal);
      if (!pending.isCurrent()) return;
      const result = validateNaturalEditCommand(interpreted, edit, duration);
      if ('patch' in result) {
        if (!commit(result.patch)) { setMessage(NOT_APPLIED); return; }
        setMessage(result.summary); notify('AI 자연어 편집 적용', result.summary);
      } else {
        setMessage('message' in result ? result.message : result.error);
      }
    } catch (reason) {
      if (!pending.isCurrent()) return;
      const result = parseNaturalEditCommand(instruction, edit);
      if ('patch' in result) {
        if (commit(result.patch)) setMessage(`${result.summary} (로컬 보조 해석)`);
        else setMessage(NOT_APPLIED);
      } else setMessage('message' in result ? result.message : reason instanceof Error ? reason.message : result.error);
    } finally { if (pending.isCurrent()) setLoading(false); }
  };

  return { command, setCommand, message, loading, cancel, invalidate, apply };
}
