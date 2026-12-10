import type { MediaConfig } from './services/media-render';

export function outputAvailability({ enabled, authenticated, config, error = '' }: {
  enabled: boolean; authenticated: boolean; config: MediaConfig | null; error?: string;
}) {
  if (!enabled) return { state: 'disabled' as const, label: 'MP4 출력 준비 중', detail: '자막과 편집 자료는 각 클립에서 받을 수 있어요.' };
  if (!authenticated) return { state: 'sign-in' as const, label: '서버 로그인 필요', detail: '로그인 후 서버에 저장한 클립을 출력할 수 있어요.' };
  if (error) return { state: 'error' as const, label: '출력 서버 확인 실패', detail: error };
  if (!config) return { state: 'checking' as const, label: '출력 서버 확인 중', detail: '서버의 출력 지원 상태를 확인하고 있어요.' };
  if (!config.enabled) return { state: 'disabled' as const, label: 'MP4 출력 준비 중', detail: '자막과 편집 자료는 각 클립에서 받을 수 있어요.' };
  return { state: 'ready' as const, label: 'MP4 출력 사용 가능', detail: '클립의 저장 상태와 지원되는 편집 설정을 확인한 뒤 출력할 수 있어요.' };
}
