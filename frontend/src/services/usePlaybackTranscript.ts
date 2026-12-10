import { useEffect, useRef, useState } from 'react';
import { loadClipSubtitleUtterances } from '../clip-subtitles';
import { validClipSpan } from '../lib';
import type { EditState, Utterance } from '../types';
import type { useProjectTranscript } from './useProjectTranscript';

type Transcript = Pick<ReturnType<typeof useProjectTranscript>, 'identity' | 'job' | 'loading' | 'windowItems' | 'contextItems'>;

/** Playback owns its complete clip read; browsing transcript windows cannot replace it. */
export function usePlaybackTranscript(range: Pick<EditState, 'start' | 'end'> | undefined, transcript: Transcript) {
  const ready = !!range && transcript.job?.state === 'completed' && !transcript.loading
    && Number.isFinite(range.start) && Number.isFinite(range.end) && range.start >= 0
    && range.end <= transcript.job.duration && validClipSpan(range.start, range.end);
  const key = JSON.stringify([transcript.identity, ready, range?.start, range?.end]);
  const current = useRef(key); current.current = key;
  const read = useRef(transcript.contextItems); read.current = transcript.contextItems;
  const [record, setRecord] = useState<{ key: string; items: Utterance[]; error: string } | null>(null);

  useEffect(() => {
    if (!ready || !range) return;
    const abort = new AbortController(); const expected = key;
    void loadClipSubtitleUtterances(range, (...args) => read.current(...args), abort.signal, () => current.current === expected)
      .then(items => { if (!abort.signal.aborted && current.current === expected) setRecord({ key: expected, items, error: '' }); })
      .catch(reason => {
        if (!abort.signal.aborted && current.current === expected) setRecord({ key: expected, items: [], error: reason instanceof Error ? reason.message : '재생 자막을 불러오지 못했어요.' });
      });
    return () => abort.abort();
  }, [key]);

  // Legacy/sample transcripts have no independently paged server windows.
  if (!transcript.job) return { items: transcript.windowItems, error: '' };
  if (!ready) return { items: transcript.job.state === 'completed' ? [] : transcript.windowItems, error: '' };
  return record?.key === key ? record : { items: [], error: '' };
}
