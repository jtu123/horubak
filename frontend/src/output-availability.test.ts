import { describe, expect, it } from 'vitest';
import { outputAvailability } from './output-availability';
import type { MediaConfig } from './services/media-render';

const config: MediaConfig = { protocol: 'mp4-v1', enabled: true, mode: 'cloud', maxClipSeconds: 60,
  maxOutputBytes: 134217728, processingTimeoutSeconds: 120, totalTimeoutSeconds: 180, layouts: ['full', 'speaker'] };
const status = (patch: Partial<Parameters<typeof outputAvailability>[0]> = {}) =>
  outputAvailability({ enabled: true, authenticated: true, config: null, ...patch });

describe('output connection availability', () => {
  it('does not call an unchecked server connected', () => {
    expect(status().state).toBe('checking');
  });
  it('keeps a failed check distinct from an unavailable feature', () => {
    expect(status({ error: '요청 시간이 초과됐어요.' })).toEqual({ state: 'error', label: '출력 서버 확인 실패', detail: '요청 시간이 초과됐어요.' });
    expect(status({ enabled: false }).state).toBe('disabled');
    expect(status({ config: { ...config, enabled: false } }).state).toBe('disabled');
  });
  it('does not reuse another session capability for a guest or a disabled build', () => {
    expect(status({ config, authenticated: false }).state).toBe('sign-in');
    expect(status({ config, enabled: false }).state).toBe('disabled');
  });
  it('only reports output availability after a successful enabled capability check', () => {
    expect(status({ config }).state).toBe('ready');
    expect(status({ config, error: '연결 끊김' }).state).toBe('error');
    expect(status({ config }).detail).toContain('저장 상태');
  });
});
