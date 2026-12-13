import { useEffect, useRef, useState } from 'react';
import { loadClipSubtitleUtterances } from '../clip-subtitles';
import { transcriptContextStarts } from '../full-transcription-model';
import { validClipSpan } from '../lib';
import type { EditState, Utterance } from '../types';
import { ApiError } from './api';
import type { useProjectTranscript } from './useProjectTranscript';

export type PlaybackTranscriptSource = Pick<ReturnType<typeof useProjectTranscript>, 'identity' | 'job' | 'loading' | 'windowItems' | 'contextItems'>;
type Range = Pick<EditState, 'start' | 'end'>;
type Captions = { key: string; items: Utterance[]; error: string; request: AbortController; retryAfterClip?: string };

function readKey(range: Range | undefined, transcript: PlaybackTranscriptSource, sequence: boolean) {
  if (!range || transcript.job?.state !== 'completed' || transcript.loading
    || range.start < 0 || range.end > transcript.job.duration || !validClipSpan(range.start, range.end)) return undefined;
  if (sequence) return JSON.stringify([transcript.identity, transcriptContextStarts(range.start, range.end, transcript.job.duration)]);
  return JSON.stringify([transcript.identity, range.start, range.end]);
}

/** Keep only the current and next read. A scene change can promote an in-flight read without restarting it. */
export function usePlaybackTranscript(range: Range | undefined, transcript: PlaybackTranscriptSource, sequence?: { clipId: string; next?: Range }) {
  const next = sequence?.next;
  const key = readKey(range, transcript, !!sequence);
  const nextKey = readKey(next, transcript, true);
  const requests = useRef(new Map<string, AbortController>());
  const [records, setRecords] = useState<Captions[]>([]);
  const record = records.find(item => item.key === key);

  function load(id: string, span: Range, firstClip?: string) {
    const request = new AbortController();
    requests.current.set(id, request);
    const current = () => requests.current.get(id) === request;
    const finish = (items: Utterance[], error: string, retryAfterClip?: string) => {
      if (current()) setRecords(previous => [...previous, { key: id, items, error, request, retryAfterClip }]);
    };
    void loadClipSubtitleUtterances(span, transcript.contextItems, request.signal, current)
      .then(items => finish(items, ''), reason => {
        const transient = !(reason instanceof ApiError) || reason.status === 0 || reason.status === 408 || reason.status >= 500;
        finish([], reason instanceof Error && reason.message || '재생 자막을 불러오지 못했어요.', transient ? firstClip : undefined);
      });
  }

  // Only the initial read can schedule a retry when another scene needs the same window.
  const retry = sequence && range && record?.error ? () => {
    if (requests.current.get(record.key) !== record.request) return;
    record.request.abort();
    setRecords(previous => previous.filter(item => item !== record));
    load(record.key, range);
  } : undefined;
  const autoRetry = record?.retryAfterClip !== undefined && sequence?.clipId !== record.retryAfterClip;

  useEffect(() => {
    const active = requests.current;
    return () => {
      for (const request of active.values()) request.abort();
      active.clear();
    };
  }, []);

  useEffect(() => {
    const active = requests.current;
    for (const [id, request] of active) {
      if (id === key || id === nextKey) continue;
      request.abort();
      active.delete(id);
      setRecords(previous => previous.filter(record => record.key !== id));
    }
    for (const [id, span] of [[key, range], [nextKey, next]] as const) {
      if (!id || !span || active.has(id)) continue;
      load(id, span, sequence?.clipId);
    }
    if (autoRetry) retry?.();
  }, [key, nextKey, autoRetry]);

  // Legacy/sample transcripts have no independently paged server windows.
  if (!key) return { items: transcript.job?.state === 'completed' ? [] : transcript.windowItems,
    error: '', pending: !!range && transcript.loading, retry: undefined };
  if (!record || autoRetry) return { items: [], error: '', pending: true, retry: undefined };
  return { items: record.items, error: record.error, pending: false, retry };
}
