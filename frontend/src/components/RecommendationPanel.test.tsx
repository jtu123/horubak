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
  it('uses the saved purpose and focus without forcing a content genre or showing an invented score', () => {
    const html = render(state());
    expect(html).toContain('인상적인 장면'); expect(html).toContain('주요 대상');
    expect(html).toContain('AI 추천 받기'); expect(html).toContain('후보 30~60초');
    // 영상 종류는 예시 버튼의 순서만 정한다. 패널에서 종류를 고르라고 요구하지 않는다.
    expect(html).not.toContain('영상 종류'); expect(html).not.toContain('점수');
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
    const result = { jobId: 'previous-result-job', resultVersion: 3, evaluation: { purpose: '이전 목적의 핵심 답변', state: 'partial',
      coverage: { total: 20, evaluated: 15, unevaluated: 5, duplicates: 3, targetLimited: 12, pairsConsidered: 10, pairsEvaluated: 8, truncatedPairs: true } } } as State['result'];
    const html = render(state({ result, showingPrevious: true, job: { state: 'running', input: { purpose: '새로운 목적' }, duration: 36000,
      scanRanges: [], analyzedRanges: [], failedRanges: [], resumeAllowed: false, error: null } as unknown as NonNullable<State['job']> }));
    expect(html).toContain('일부 후보 평가됨');
    expect(html).toContain('새 추천을 분석하는 동안 이전 후보를 표시합니다.');
    expect(html).toContain('이전 추천 · 일부 후보 평가됨');
    expect(html).toContain('이전 추천 결과 · 버전 v3');
    expect(html).toContain('data-evaluation-job-id="previous-result-job"');
    expect(html).toContain('data-evaluation-result-version="3"');
    expect(html).toContain('이전 목적의 핵심 답변');
    expect(html).toContain('미평가 5개');
    expect(html).toContain('중복 정리 3개');
    expect(html).toContain('목표 개수 제한 12개');
    expect(html).toContain('일부 후보 쌍은 중복 여부를 확인하지 못했어요');
    expect(html).not.toContain('새로운 목적');
  });
  it.each([
    ['cancelled', '추천 중단됨'], ['failed', '추천 실패'], ['interrupted', '실행 중단됨'],
  ] as const)('identifies the preserved evaluation after a new v0 job is %s', (jobState, label) => {
    const result = { jobId: 'previous-completed-job', resultVersion: 1, evaluation: { purpose: '이전 동점골의 빌드업', state: 'completed',
      coverage: { total: 0, evaluated: 0, unevaluated: 0, duplicates: 0, targetLimited: 0, pairsConsidered: 0, pairsEvaluated: 0, truncatedPairs: false } } } as State['result'];
    const job = { id: 'new-v0-job', resultVersion: 0, state: jobState, input: { purpose: '새롭게 요청한 선방' }, duration: 36000,
      scanRanges: [], analyzedRanges: [], failedRanges: [], resumeAllowed: false, error: null } as unknown as NonNullable<State['job']>;
    const html = render(state({ result, showingPrevious: true, job }));
    expect(html).toContain(label);
    expect(html).toContain('data-recommendation-job-id="new-v0-job" data-result-version="0"');
    expect(html).toContain('저장된 이전 추천 결과를 표시합니다.');
    expect(html).not.toContain('새 추천을 분석하는 동안');
    expect(html).toContain('이전 추천 · 목적 평가 완료');
    expect(html).toContain('이전 추천 결과 · 버전 v1');
    expect(html).toContain('이전 동점골의 빌드업');
    expect(html).toContain('평가 0 / 전체 0개');
    expect(html).toContain('data-evaluation-job-id="previous-completed-job"');
    expect(html).toContain('data-evaluation-result-version="1"');
    expect(html).not.toContain('data-evaluation-job-id="new-v0-job"');
    expect(html).not.toContain('새롭게 요청한 선방');
  });
  it('does not render an evaluation for a cancelled v0 job without a published result', () => {
    const job = { id: 'cancelled-no-result', resultVersion: 0, state: 'cancelled', input: { purpose: '장면' }, duration: 36000,
      scanRanges: [], analyzedRanges: [], failedRanges: [], resumeAllowed: false, error: null } as unknown as NonNullable<State['job']>;
    const html = render(state({ job }));
    expect(html).toContain('추천 중단됨');
    expect(html).not.toContain('표시한 후보 평가');
    expect(html).not.toContain('목적 평가 완료');
    expect(html).not.toContain('이전 추천 결과');
  });
  it('keeps the current published evaluation distinct from a preserved previous result', () => {
    const result = { jobId: 'current-completed-job', resultVersion: 2, evaluation: { purpose: '현재 목적의 평가', state: 'completed',
      coverage: { total: 1, evaluated: 1, unevaluated: 0, duplicates: 0, targetLimited: 0, pairsConsidered: 0, pairsEvaluated: 0, truncatedPairs: false } } } as State['result'];
    const html = render(state({ result }));
    expect(html).toContain('목적 평가 완료');
    expect(html).toContain('현재 목적의 평가');
    expect(html).toContain('data-evaluation-job-id="current-completed-job"');
    expect(html).toContain('data-evaluation-result-version="2"');
    expect(html).not.toContain('이전 추천 ·');
    expect(html).not.toContain('이전 추천 결과');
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


describe('recommendation panel empty-result semantics', () => {
  it('uses a safe saved-result message when no matching execution is available', () => {
    const raw = '해당 장면은 원본에 없습니다.';
    const result = { jobId: 'saved-empty', resultVersion: 1, inputHash: 'a'.repeat(64), sourceSha256: 'b'.repeat(64), candidates: [], emptyReason: raw };
    const html = render(state({ result, showingPrevious: true }));
    expect(html).not.toContain(raw);
    expect(html).toContain('저장된 결과에서 후보를 찾지 못했습니다.');
    expect(result.emptyReason).toBe(raw);
  });
  it('turns a one-word recipe purpose into a sentence for the project genre and offers that genre first', () => {
    const lecture = { ...project, genre: 'lecture', contentProfile: { purpose: '하이라이트', signals: [] } } as Project;
    const html = render(state(), lecture);
    expect(html).toContain('핵심 개념을 정의하고 예시로 설명하는 장면. 설명이 끝나는 곳까지</textarea>');
    expect(html).toContain('강의 예시');
    expect(html.indexOf('핵심 개념 설명')).toBeLessThan(html.indexOf('다른 종류 예시 보기'));
    expect(html).toMatch(/aria-pressed="true"[^>]*>핵심 개념 설명/);
    expect(html).toContain('팟캐스트 · 질문과 답변');
  });
  it('keeps a written purpose and hints when it is too short to guide the recommendation', () => {
    const short = { ...project, genre: 'general', contentProfile: { purpose: '골 장면', signals: ['visual'] } } as Project;
    const html = render(state(), short);
    expect(html).toContain('골 장면</textarea>');
    expect(html).toContain('무엇을, 어디까지 담을지 적으면 추천이 정확해져요');
    const lecture = { ...project, genre: 'lecture', contentProfile: { purpose: '하이라이트', signals: [] } } as Project;
    expect(render(state(), lecture)).not.toContain('무엇을, 어디까지 담을지');
  });
});

describe('video-specific purpose suggestions', () => {
  const sha = 'a'.repeat(64);
  const panel = (transcript: { id: string; state: string; sourceSha256?: string | null } | null, enabled = true) =>
    renderToStaticMarkup(<RecommendationPanel project={project} enabled={enabled} state={state()} transcript={transcript} />);
  it('explains that suggestions come after the transcript finishes', () => {
    expect(panel(null)).toContain('자막이 만들어지면 이 영상에 맞는 장면을 제안해 드려요');
    expect(panel({ id: 'job', state: 'running', sourceSha256: null })).toContain('자막이 만들어지면');
  });
  it('starts loading as soon as a completed transcript is available', () => {
    const html = panel({ id: 'job', state: 'completed', sourceSha256: sha });
    expect(html).toContain('이 영상 맞춤'); expect(html).toContain('영상 내용을 살펴보는 중');
  });
  it('hides the row when the panel cannot analyze', () => {
    expect(panel({ id: 'job', state: 'completed', sourceSha256: sha }, false)).not.toContain('이 영상 맞춤');
  });
});
