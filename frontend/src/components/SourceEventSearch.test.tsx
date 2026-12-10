import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { buildEventSearchInput, SourceEventSearch } from './SourceEventSearch';
import type { useRecommendations } from '../services/useRecommendations';
import type { RecommendationJob } from '../services/recommendations';
import type { Project } from '../types';

type State = ReturnType<typeof useRecommendations>;
const project = { id: 'project', source: 'file', sourceName: 'source.mp4', duration: 262.757007,
  contentProfile: { purpose: '골문을 향한 슈팅', signals: ['visual', 'speech'] } } as Project;
const state = (patch: Partial<State> = {}): State => ({ source: null, job: null, candidates: [], result: null, showingPrevious: false,
  configured: true, reason: null, analysisRangeVersion: 1, loading: false, resultLoading: false, operation: null,
  error: '', notice: '', uploadedBytes: 0, selectedFile: null, supported: true, ...patch } as State);
const render = (value: State, item = project, enabled = true) => renderToStaticMarkup(<SourceEventSearch project={item} enabled={enabled} state={value} />);
const draft = { query: '  실제 슈팅 장면  ', focus: '  공격수  ', signals: ['visual', 'speech'] as const,
  targetCount: 2, range: { mode: 'custom' as const, start: '02:30', end: '03:20' } };
const job = (patch: Partial<RecommendationJob>): RecommendationJob => ({
  id: 'job', state: 'running', resultVersion: 0, duration: project.duration,
  source: { uploadId: 'upload', objectKey: 'private/source', generation: '1', checksum: 'checksum', filename: 'source.mp4',
    size: 100, duration: project.duration, width: 1920, height: 1080 },
  input: { purpose: '장면', signals: ['visual'], targetCount: 2 }, inputHash: null, transcript: null, tracking: null,
  processedSeconds: 0, chunkSeconds: 300, completedChunks: 0, totalChunks: 1, sourceSha256: null,
  phase: 'generating', candidateCount: 0, scanRanges: [], analyzedRanges: [], failedRanges: [],
  usage: { calls: 0, inputTokens: 0, outputTokens: 0, reservedUsd: 0 }, resumeAllowed: false, error: null,
  createdAt: '2026-12-10T00:00:00Z', updatedAt: '2026-12-10T00:00:00Z', ...patch,
});

describe('source event search', () => {
  it('maps a source event condition to the existing recommendation input and original time range', () => {
    const result = buildEventSearchInput({ ...draft, signals: [...draft.signals] }, project.duration, true);
    expect(result.error).toBeNull();
    expect(result.input).toEqual({ purpose: '실제 슈팅 장면', focus: '공격수', signals: ['visual', 'speech'], targetCount: 2,
      analysisRange: { startSeconds: 150, endSeconds: 200 } });
  });
  it('allows an omitted range with an older executor but rejects an unsupported custom range before a request', () => {
    expect(buildEventSearchInput({ ...draft, signals: [...draft.signals], range: { ...draft.range, mode: 'all' } }, project.duration, false).input?.analysisRange).toBeUndefined();
    expect(buildEventSearchInput({ ...draft, signals: [...draft.signals] }, project.duration, false).input).toBeNull();
  });
  it.each([
    { query: '' }, { query: 'a'.repeat(1001) }, { focus: 'a'.repeat(201) }, { query: '장면\u0000' },
    { signals: ['speech'] }, { signals: ['visual', 'visual'] }, { targetCount: 0 }, { targetCount: 11 },
    { range: { mode: 'custom', start: '03:20', end: '02:30' } },
    { range: { mode: 'custom', start: '02:30', end: '02:59' } },
    { range: { mode: 'custom', start: '04:00', end: '05:00' } },
  ])('rejects invalid search conditions: %j', patch => {
    const result = buildEventSearchInput({ ...draft, signals: [...draft.signals], ...patch } as Parameters<typeof buildEventSearchInput>[0], project.duration, true);
    expect(result.input).toBeNull();
    expect(result.error).toBeTruthy();
  });
  it('labels a new source search separately from filtering existing candidates', () => {
    const html = render(state());
    expect(html).toContain('원본에서 장면 찾기');
    expect(html).toContain('찾을 장면');
    expect(html).toContain('골문을 향한 슈팅');
    expect(html).toContain('원본 분석 시작');
    expect(html).toContain('aria-label="검색할 원본 파일"');
    expect(html).not.toContain('후보 검색');
  });
  it('keeps disconnected and failed services explicit without a sample success', () => {
    const html = render(state({ configured: false, reason: '분석 서버 준비 중', error: '원본 확인 실패' }));
    expect(html).toMatch(/disabled=""[^>]*>원본 분석 시작/);
    expect(html).toContain('분석 서버 준비 중');
    expect(html).toContain('role="alert"');
    expect(html).toContain('원본 확인 실패');
    expect(render(state(), { ...project, source: 'sample' })).toBe('');
  });
  it('locks the active request to its original purpose and fifty-second range', () => {
    const activeJob = job({ id: 'active-job',
      input: { purpose: '현재 실행 중인 검색', signals: ['visual'], targetCount: 2, analysisRange: { startSeconds: 150, endSeconds: 200 } },
      analyzedRanges: [{ start: 150, end: 175 }] });
    const html = render(state({ job: activeJob }));
    expect(html).toContain('현재 실행 중인 검색');
    expect(html).toContain('data-search-job-id="active-job"');
    expect(html).toContain('02:30–03:20');
    expect(html).toContain('value="25" max="50"');
    expect(html).toContain('30~50초 후보');
    expect(html).toContain('분석 중단');
    expect(html).toMatch(/disabled=""[^>]*>원본 분석 시작/);
  });
  it('identifies a preserved result separately from a failed new search', () => {
    const failedJob = job({ id: 'failed-job', state: 'failed',
      input: { purpose: '실패한 새 조건', signals: ['visual'], targetCount: 2 }, analyzedRanges: [], failedRanges: [],
      resumeAllowed: true, error: { code: 'PROVIDER_ERROR', message: '공급자 응답 실패' } });
    const result: State['result'] = { jobId: 'previous-job', resultVersion: 2, candidates: [], inputHash: 'a'.repeat(64), sourceSha256: 'b'.repeat(64), emptyReason: null };
    const html = render(state({ job: failedJob, result, showingPrevious: true }));
    expect(html).toContain('분석 실패');
    expect(html).toContain('이전 결과를 표시합니다');
    expect(html).toContain('data-search-result-job-id="previous-job"');
    expect(html).toContain('data-search-result-version="2"');
    expect(html).not.toContain('검색 성공');
  });
});


describe('source search unverified semantics', () => {
  it('describes raw request forwarding and associates that limitation with the input', () => {
    const html = render(state());
    expect(html).toContain('요청 원문을 분석에 전달합니다.');
    expect(html).toContain('조건을 별도로 해석·확정한 결과는 아닙니다.');
    const described = html.match(/<textarea[^>]*aria-describedby="([^"]+)"/);
    expect(described).not.toBeNull();
    for (const id of described![1].split(/\s+/)) expect(html).toContain('id="' + id + '"');
  });
  it('labels the active execution as the original request rather than confirmed parsed conditions', () => {
    const html = render(state({ job: job({ input: { purpose: '골은 빼고 좋은 장면', signals: ['visual'], targetCount: 2 } }) }));
    expect(html).toContain('전달한 요청 원문:');
    expect(html).toContain('골은 빼고 좋은 장면');
    expect(html).not.toContain('실행 조건:');
  });
  it.each(['해당 장면은 원본에 없습니다.', 'The event does not exist in this source.', '득점 장면이 전혀 없는 영상입니다.'])(
    'does not expose an unreviewed provider absence claim: %s', raw => {
      const completed = job({ state: 'completed', resultVersion: 1, inputHash: 'a'.repeat(64), sourceSha256: 'b'.repeat(64),
        analyzedRanges: [{ start: 0, end: project.duration }] });
      const empty = { jobId: completed.id, resultVersion: 1, inputHash: completed.inputHash!, sourceSha256: completed.sourceSha256!,
        candidates: [], emptyReason: raw };
      const html = render(state({ job: completed, result: empty }));
      expect(html).toContain('조건에 맞는 장면을 찾지 못했습니다.');
      expect(html).not.toContain(raw);
      expect(html).toContain('원본에 해당 장면이 없다는 뜻은 아닙니다.');
      expect(empty.emptyReason).toBe(raw);
    });
  it('does not hide incomplete analysis and errors behind a not-found success', () => {
    const partial = job({ state: 'partial', resultVersion: 1, inputHash: 'a'.repeat(64), sourceSha256: 'b'.repeat(64),
      error: { code: 'PROVIDER_RETRYABLE', message: '일부 분석 응답을 확인하지 못했습니다.' },
      analyzedRanges: [{ start: 0, end: 30 }] });
    const empty = { jobId: partial.id, resultVersion: 1, inputHash: partial.inputHash!, sourceSha256: partial.sourceSha256!,
      candidates: [], emptyReason: '해당 장면은 원본에 없습니다.' };
    const html = render(state({ job: partial, result: empty }));
    expect(html).toContain('장면 유무를 판단할 수 없습니다.');
    expect(html).toContain(partial.error!.message);
    expect(html).not.toContain(empty.emptyReason);
  });
});
