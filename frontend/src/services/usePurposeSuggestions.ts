import { useCallback, useEffect, useRef, useState } from 'react';
import { analysisApi } from './analysis';
import type { PurposeSuggestions } from './analysis';

/** 목적 제안에 필요한 전사 작업 정보. 완료된 전사만 제안을 받을 수 있다. */
export interface PurposeTranscript { id: string; state: string; sourceSha256?: string | null }

export type PurposeSuggestionState =
  | { status: 'hidden' }
  | { status: 'waiting' }
  | { status: 'loading'; refreshing: boolean; previous: PurposeSuggestions | null }
  | { status: 'ready'; value: PurposeSuggestions }
  | { status: 'error'; message: string; previous: PurposeSuggestions | null };

/**
 * 전사가 끝난 영상이면 패널을 열 때 자동으로 이 영상에 맞는 목적 제안을 받아 온다.
 * 결과는 AI 서버에 캐시되므로 다시 열어도 새로 만들지 않는다. 전사가 바뀌면 다시 받는다.
 */
export function usePurposeSuggestions(projectId: string, transcript: PurposeTranscript | null | undefined, enabled: boolean) {
  const ready = enabled && transcript?.state === 'completed' && typeof transcript.sourceSha256 === 'string' && /^[a-f0-9]{64}$/.test(transcript.sourceSha256);
  const [state, setState] = useState<PurposeSuggestionState>(() => !enabled ? { status: 'hidden' }
    : ready ? { status: 'loading', refreshing: false, previous: null } : { status: 'waiting' });
  const controller = useRef<AbortController | null>(null);
  const identity = ready ? `${projectId}:${transcript!.id}:${transcript!.sourceSha256}` : '';
  const last = useRef<PurposeSuggestions | null>(null);

  const load = useCallback((refresh: boolean) => {
    if (!ready) return;
    controller.current?.abort();
    const abort = new AbortController(); controller.current = abort;
    const previous = last.current;
    setState({ status: 'loading', refreshing: refresh, previous });
    analysisApi.purposes(projectId, { expectedJobId: transcript!.id, expectedSourceSha256: transcript!.sourceSha256! }, refresh, abort.signal)
      .then(value => { if (abort.signal.aborted) return; last.current = value; setState({ status: 'ready', value }); })
      .catch((error: unknown) => {
        if (abort.signal.aborted) return;
        const message = error instanceof Error && error.message ? error.message : '목적 제안을 받지 못했습니다.';
        setState({ status: 'error', message, previous });
      });
    // identity가 같으면 같은 전사이므로 함수도 같다.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [identity]);

  useEffect(() => {
    last.current = null;
    if (!enabled) { setState({ status: 'hidden' }); return; }
    if (!ready) { setState({ status: 'waiting' }); return; }
    load(false);
    return () => controller.current?.abort();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [identity, enabled, !!transcript]);

  return { state, retry: () => load(false), refresh: () => load(true) };
}
