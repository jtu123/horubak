export interface RecommendationAnalysisRange { startSeconds: number; endSeconds: number }
export interface AnalysisRangeDraft { mode: 'all' | 'custom'; start: string; end: string }

export function parseAnalysisTimecode(value: string): number | null {
  const match = /^(?:(\d{1,2}):)?([0-5]?\d):([0-5]\d)(?:\.(\d{1,3}))?$/.exec(value.trim());
  if (!match) return null;
  const milliseconds = (Number(match[1] ?? 0) * 3600 + Number(match[2]) * 60 + Number(match[3])) * 1000
    + Number((match[4] ?? '').padEnd(3, '0'));
  return milliseconds / 1000;
}

export function formatAnalysisTimecode(seconds: number): string {
  const value = Math.max(0, seconds);
  const nearest = Math.round(value * 1000);
  // Preserve exact millisecond inputs without rounding a source endpoint upward.
  const milliseconds = nearest / 1000 > value ? nearest - 1 : nearest;
  const hours = Math.floor(milliseconds / 3600000);
  const minutes = Math.floor(milliseconds / 60000) % 60;
  const wholeSeconds = Math.floor(milliseconds / 1000) % 60;
  const fraction = String(milliseconds % 1000).padStart(3, '0').replace(/0+$/, '');
  return `${hours ? `${String(hours).padStart(2, '0')}:` : ''}${String(minutes).padStart(2, '0')}:${String(wholeSeconds).padStart(2, '0')}${fraction ? `.${fraction}` : ''}`;
}

export function analysisRangeError(range: RecommendationAnalysisRange, duration: number): string | undefined {
  if (![range.startSeconds, range.endSeconds, duration].every(Number.isFinite)
    || range.startSeconds < 0 || range.endSeconds > duration || range.endSeconds <= range.startSeconds)
    return '원본 안에서 시작·종료 시각을 확인해 주세요.';
  if (range.endSeconds - range.startSeconds + 1e-9 < 30) return '분석할 구간을 30초 이상 선택해 주세요.';
}

export function readAnalysisRange(draft: AnalysisRangeDraft, duration: number): { range?: RecommendationAnalysisRange; error?: string } {
  if (draft.mode === 'all') return {};
  const startSeconds = parseAnalysisTimecode(draft.start), endSeconds = parseAnalysisTimecode(draft.end);
  if (startSeconds === null || endSeconds === null) return { error: '시작·종료를 MM:SS 또는 HH:MM:SS로 입력해 주세요.' };
  const range = { startSeconds, endSeconds };
  const error = analysisRangeError(range, duration);
  return error ? { error } : { range };
}

export const analysisBounds = (range: RecommendationAnalysisRange | undefined, duration: number) =>
  ({ start: range?.startSeconds ?? 0, end: range?.endSeconds ?? duration });
