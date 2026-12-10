import { useEffect, useState } from 'react';
import { MP4_RENDER_ENABLED } from './api';
import { mediaConfig } from './media-render';
import type { MediaConfig } from './media-render';

export function useMediaConfig(enabled: boolean, ownerId?: string) {
  const key = JSON.stringify([enabled, ownerId]);
  const [record, setRecord] = useState<{ key: string; config: MediaConfig | null; error: string } | null>(null);
  useEffect(() => {
    const abort = new AbortController();
    if (enabled && MP4_RENDER_ENABLED) void mediaConfig(abort.signal).then(config => {
      if (!abort.signal.aborted) setRecord({ key, config, error: '' });
    }).catch(reason => {
      if (!abort.signal.aborted) setRecord({ key, config: null, error: reason instanceof Error ? reason.message : '출력 서버를 확인하지 못했어요.' });
    });
    return () => abort.abort();
  }, [key, enabled]);
  return record?.key === key ? record : { config: null, error: '' };
}
