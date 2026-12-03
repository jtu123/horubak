import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { RecommendationPanel } from './RecommendationPanel';
import type { useRecommendations } from '../services/useRecommendations';
import type { Project } from '../types';

type State = ReturnType<typeof useRecommendations>;
const project = { id: 'project', source: 'file', sourceName: 'source.mp4', duration: 36000,
  contentProfile: { purpose: '인상적인 장면', focus: '주요 대상', signals: ['visual', 'speech'] } } as Project;
const state = (patch: Partial<State> = {}): State => ({ source: null, job: null, candidates: [], result: null, showingPrevious: false,
  configured: true, reason: null, analysisRangeVersion: 1, loading: false, resultLoading: false, operation: null, error: '', notice: '',
  uploadedBytes: 0, supported: true, ...patch } as State);
const render = (value: State, item = project, enabled = true) => renderToStaticMarkup(<RecommendationPanel project={item} enabled={enabled} state={value} />);
describe('purpose-based recommendation controls', () => {
  it('uses the saved purpose and focus without forcing three content genres or showing an invented score', () => {
    const html = render(state());
    expect(html).toContain('인상적인 장면'); expect(html).toContain('주요 대상');
    expect(html).toContain('AI 추천 받기'); expect(html).toContain('후보 30~60초');
    expect(html).not.toContain('팟캐스트'); expect(html).not.toContain('점수');
    expect(html).toContain('aria-label="추천할 원본 파일"');
  });
  it('does not pretend an unconfigured service is ready or replace errors with sample success', () => {
    const html = render(state({ configured: false, reason: '비용 상한 설정 대기', error: '추천 서버 연결 실패' }));
    expect(html).toContain('비용 상한 설정 대기'); expect(html).toContain('role="alert"');
    expect(html).toContain('추천 서버 연결 실패');
    expect(html).toMatch(/disabled=""[^>]*>AI 추천 받기/);
    expect(render(state(), { ...project, source: 'sample' })).toBe('');
  });
  it('distinguishes scanned and successfully analyzed ranges and offers explicit resume for partial results', () => {
    const job = { input: { purpose: '장면', signals: ['visual'], targetCount: 5 }, state: 'partial', duration: 36000, scanRanges: [{ start: 0, end: 600 }], analyzedRanges: [{ start: 0, end: 300 }],
      failedRanges: [{ start: 300, end: 600, code: 'PROVIDER_ERROR' }], resumeAllowed: true, error: { code: 'PROVIDER_ERROR', message: '일부 응답 실패' } } as NonNullable<State['job']>;
    const html = render(state({ job }));
    expect(html).toContain('일부 구간 분석됨'); expect(html).toContain('근거 조사 10:00');
    expect(html).toContain('분석 성공 5:00'); expect(html).toContain('분석하지 못한 구간 1개');
    expect(html).toContain('저장된 지점부터 재개'); expect(html).not.toContain('추천 완료');
  });
  it('uses separate upload and processing status and shows an explicit cancellation control', () => {
    const upload = render(state({ operation: 'upload', selectedFile: { name: 'source.mp4', size: 4 * 1024 ** 3 } as File, uploadedBytes: 8 * 1024 ** 2 }));
    expect(upload).toContain('원본 전송 중단'); expect(upload).toContain('aria-label="추천 원본 업로드 진행"');
    const running = render(state({ job: { input: { purpose: '장면', signals: ['visual'], targetCount: 5 }, state: 'running', duration: 36000, scanRanges: [], analyzedRanges: [], failedRanges: [], resumeAllowed: false, error: null } as unknown as NonNullable<State['job']> }));
    expect(running).toContain('추천 중단'); expect(running).not.toContain('저장된 지점부터 재개');
  });
  it('binds the displayed evaluation purpose and coverage to the published result while a new job runs', () => {
    const result = { evaluation: { purpose: '이전 목적의 핵심 답변', state: 'partial',
      coverage: { total: 20, evaluated: 15, unevaluated: 5, duplicates: 3, targetLimited: 12, pairsConsidered: 10, pairsEvaluated: 8, truncatedPairs: true } } } as State['result'];
    const html = render(state({ result, showingPrevious: true, job: { state: 'running', input: { purpose: '새로운 목적' }, duration: 36000,
      scanRanges: [], analyzedRanges: [], failedRanges: [], resumeAllowed: false, error: null } as unknown as NonNullable<State['job']> }));
    expect(html).toContain('일부 후보 평가됨');
    expect(html).toContain('이전 목적의 핵심 답변');
    expect(html).toContain('미평가 5개');
    expect(html).toContain('중복 정리 3개');
    expect(html).toContain('목표 개수 제한 12개');
    expect(html).toContain('일부 후보 쌍은 중복 여부를 확인하지 못했어요');
    expect(html).not.toContain('새로운 목적');
  });
  it('defaults to whole source and disables unsupported custom-range selection', () => {
    const html = render(state({ analysisRangeVersion: 0 }));
    expect(html).toMatch(/<input(?=[^>]*value="all")(?=[^>]*checked="")[^>]*>/);
    expect(html).toMatch(/<input(?=[^>]*value="custom")(?=[^>]*disabled="")[^>]*>/);
    expect(html).not.toContain('aria-label="분석 시작 시각"');
  });
  it('locks the active job range and uses its fifty-second progress independently of the form default', () => {
    const job = { id: 'range-job', resultVersion: 0, input: { purpose: '장면', signals: ['visual'], targetCount: 2,
      analysisRange: { startSeconds: 150, endSeconds: 200 } }, state: 'running', duration: 262.757007,
      scanRanges: [{ start: 150, end: 175 }], analyzedRanges: [{ start: 150, end: 175 }], failedRanges: [], resumeAllowed: false, error: null } as unknown as NonNullable<State['job']>;
    const html = render(state({ job }), { ...project, duration: 262.757007 });
    expect(html).toContain('02:30–03:20'); expect(html).toContain('후보 30~50초');
    expect(html).toContain('분석 성공 0:25'); expect(html).toContain('/ 0:50');
    expect(html).toContain('value="25" max="50"'); expect(html).toContain('data-recommendation-job-id="range-job"');
    expect(html).toContain('data-analysis-duration="50"'); expect(html).toMatch(/<fieldset[^>]*disabled=""/);
    expect(html).toMatch(/disabled=""[^>]*>AI 추천 받기/);
  });
});
