import { useEffect, useRef, useState } from 'react';
import type { Utterance } from '../types';
import { analysisApi } from './analysis';
import type { ContextResult } from './analysis';
import type { useProjectTranscript } from './useProjectTranscript';

type TranscriptState = ReturnType<typeof useProjectTranscript>;

/** 맥락 검토 결과. key·identity가 지금 화면과 같을 때만 유효하다. */
export interface ContextReview {
  key: string;
  identity: string;
  result: ContextResult;
  items: Utterance[];
}

/**
 * 편집 화면의 "현재 구간 맥락 확인" 요청과 결과.
 *
 * contextKey는 사용자·프로젝트·클립·구간을 묶은 값이다. 이 값이나 전사가 바뀌면
 * 진행 중인 요청을 취소하고 결과를 지운다. 늦게 도착한 응답이 다른 구간에 적용되지 않게 하려는 것이다.
 */
export function useContextReview(contextKey: string, transcript: TranscriptState) {
  const [review, setReview] = useState<ContextReview | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const activeContext = useRef(contextKey); activeContext.current = contextKey;
  const currentTranscript = useRef(transcript.identity); currentTranscript.current = transcript.identity;
  const abortRef = useRef<AbortController | null>(null);

  useEffect(() => {
    setReview(null); setLoading(false); setError('');
    abortRef.current?.abort();
    return () => abortRef.current?.abort();
  }, [contextKey, transcript.identity]);

  /** 화면에 보여도 되는(지금 구간·지금 전사와 같은) 결과 */
  const current = review?.key === contextKey && review.identity === transcript.identity ? review : null;

  const check = async ({ projectId, start, end, duration }: { projectId: string; start: number; end: number; duration: number }) => {
    abortRef.current?.abort();
    const abort = new AbortController(); abortRef.current = abort;
    const requestKey = contextKey;
    const requestTranscript = transcript.identity;
    setLoading(true); setError(''); setReview(null);
    try {
      const items = await transcript.contextItems(start, end, abort.signal);
      abort.signal.throwIfAborted();
      if (transcript.job && !transcript.job.sourceSha256) throw new Error('전사 원본의 지문을 확인하지 못했어요. 다시 불러와 주세요.');
      const expected = transcript.job ? { expectedJobId: transcript.job.id, expectedSourceSha256: transcript.job.sourceSha256! } : undefined;
      const result = await analysisApi.context(projectId, start, end, duration, abort.signal, expected);
      if (!abort.signal.aborted && activeContext.current === requestKey) {
        if (currentTranscript.current !== requestTranscript) setError('전사가 변경됐어요. 현재 구간의 맥락을 다시 확인해 주세요.');
        else setReview({ key: requestKey, identity: requestTranscript, result, items });
      }
    } catch (reason) {
      if (!abort.signal.aborted && activeContext.current === requestKey) setError(reason instanceof Error ? reason.message : '맥락을 확인하지 못했어요.');
    } finally { if (!abort.signal.aborted && activeContext.current === requestKey) setLoading(false); }
  };

  return { review: current, loading, error, check, close: () => setReview(null) };
}
