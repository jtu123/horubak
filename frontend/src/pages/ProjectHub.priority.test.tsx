import { renderToStaticMarkup } from 'react-dom/server';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ProjectHub } from './ProjectHub';
import { manualEdit } from '../workspace-model';
import type { Candidate, Project, RecommendationRef } from '../types';
import type { FullSource } from '../full-tracking-model';
import type { useRecommendations } from '../services/useRecommendations';
import type { useRecommendationComparison } from '../services/useRecommendationComparison';

vi.mock('../store', () => ({ useWorkspace: () => ({ projects: [project], videos: {}, user: { id: 'owner', guest: false },
  serverAuth: true, syncStatus: 'saved', storageError: false, hasUnsavedChanges: false, notify: vi.fn(), updateProject: vi.fn() }) }));
vi.mock('../services/useProjectTranscript', () => ({ useProjectTranscript: () => ({ items: [], source, job: null, loading: false, analyzing: false, error: '' }) }));
vi.mock('../services/useRecommendations', () => ({ useRecommendations: () => recommendations }));
vi.mock('../services/useRecommendationComparison', () => ({ useRecommendationComparison: () => comparison }));
vi.mock('../services/useMediaConfig', () => ({ useMediaConfig: () => ({ config: null, error: '' }) }));
vi.mock('../services/useAssemblyRender', () => ({ useAssemblyRender: () => assembly }));
vi.mock('../components/RecommendationPanel', () => ({ RecommendationPanel: () => <section aria-label="목적 기반 추천"><input aria-label="제작 목적" defaultValue="목적 초안" /></section> }));
vi.mock('../components/RecommendationComparison', () => ({ RecommendationComparison: () => <section aria-label="목적별 후보 그룹 비교">저장된 그룹 A와 B</section> }));

type RecommendationState = ReturnType<typeof useRecommendations>;
type ComparisonState = ReturnType<typeof useRecommendationComparison>;
const source: FullSource = { uploadId: '00000000-0000-4000-8000-000000000001', filename: 'scenes.mp4', generation: '123',
  checksum: 'local-checksum', size: 5000, duration: 180, objectKey: 'private/source', width: 1920, height: 1080 };
const candidate: Candidate = { id: 'candidate', title: '확인할 추천 장면', start: 10, end: 40, summary: '추천 내용', reason: '원본 근거', evidenceIds: [], evidenceKind: 'scene' };
const baseProject: Project = { id: 'project', title: '원본 프로젝트', genre: 'general', status: 'ready', source: 'file', sourceName: source.filename,
  sourceUploaded: true, duration: source.duration, fileSize: source.size, favorite: false, progress: 100, createdAt: '', updatedAt: '',
  clips: [{ id: 'A', title: '첫 클립', edit: { ...manualEdit(source.duration), start: 10, end: 40 }, createdAt: '', updatedAt: '' }], activeClipId: 'A' };
let project: Project;
let recommendations: RecommendationState;
let comparison: ComparisonState;
let assembly: { aspectRatio: '9:16'; setAspectRatio: () => void; issue: string | null; rendering: boolean; render: () => Promise<void>; cancel: () => void };
const render = (tab = 'candidates') => renderToStaticMarkup(<MemoryRouter initialEntries={['/projects/project?tab=' + tab]}><Routes><Route path="/projects/:id" element={<ProjectHub />} /></Routes></MemoryRouter>);
const openingTag = (html: string, id: string) => html.match(new RegExp('<div[^>]*id="' + id + '"[^>]*>'))?.[0] ?? '';

beforeEach(() => {
  project = structuredClone(baseProject);
  recommendations = { source, job: null, candidates: [candidate], result: null, showingPrevious: false, configured: true,
    loading: false, resultLoading: false, operation: null, error: '', notice: '', supported: true, analysisRangeVersion: 1,
    uploadedBytes: 0, reload: vi.fn(), cancel: vi.fn(), stopUpload: vi.fn() } as unknown as RecommendationState;
  comparison = { history: [], draft: [], groups: [], error: '', loading: false, sourceChanged: false } as unknown as ComparisonState;
  assembly = { aspectRatio: '9:16', setAspectRatio: vi.fn(), issue: '합본 출력 서버 연결 준비 중', rendering: false, render: vi.fn(), cancel: vi.fn() };
});

describe('result-first project workspace', () => {
  it('shows candidates while keeping recommendation drafts and A/B comparison mounted but closed', () => {
    const html = render();
    expect(html).toContain(candidate.title);
    expect(html).toContain('클립 만들기');
    expect(html).toContain('aria-label="' + candidate.title + ' 원본 미리보기"');
    for (const removedUi of ['근거 살펴보기', 'hub-request-context', 'hub-source-label', 'hub-clip-caption']) {
      expect(html).not.toContain(removedUi);
    }
    expect(html).toContain('목적 초안');
    expect(html).toContain('저장된 그룹 A와 B');
    expect(openingTag(html, 'recommendation-settings-panel')).toContain('hidden=""');
    expect(openingTag(html, 'recommendation-comparison-panel')).toContain('hidden=""');
    expect(html).toContain('aria-expanded="false" aria-controls="recommendation-settings-panel"');
    expect(html).toContain('aria-expanded="false" aria-controls="recommendation-comparison-panel"');
  });
  it('opens the initial recommendation setup when no result exists', () => {
    recommendations = { ...recommendations, candidates: [] };
    const html = render();
    expect(openingTag(html, 'recommendation-settings-panel')).not.toContain('hidden');
    expect(html).toContain('목적 초안');
    expect(html).toContain('전체 영상');
  });
  it('keeps latest failures, preserved result version and comparison errors visible outside closed settings', () => {
    recommendations = { ...recommendations, showingPrevious: true, result: { resultVersion: 2 } as RecommendationState['result'],
      job: { state: 'failed', error: { code: 'PROVIDER_ERROR', message: '새 분석 실패' } } as RecommendationState['job'] };
    comparison = { ...comparison, groups: [{ error: '그룹 B 원본 확인 필요' }] as ComparisonState['groups'] };
    const html = render();
    const summary = html.slice(html.indexOf('aria-label="추천 진행과 표시 결과"'), html.indexOf('id="recommendation-settings-panel"'));
    expect(summary).toContain('최근 추천 실패');
    expect(summary).toContain('이전 결과 v2 표시');
    expect(summary).toContain('새 분석 실패');
    expect(summary).toContain('그룹 B 원본 확인 필요');
    expect(summary).toContain('비교 확인');
  });
  it.each([
    ['preparing', '원본 확인 중…'], ['upload', '원본 업로드 중…'], ['start', '추천 시작 중…'],
    ['cancel', '추천 중단 요청 중…'], ['resume', '추천 재개 중…'],
  ] as const)('shows the pending %s action instead of the previous completed job state', (operation, label) => {
    recommendations = { ...recommendations, operation,
      job: { state: 'completed', error: null } as RecommendationState['job'] };
    const html = render();
    const summary = html.slice(html.indexOf('aria-label="추천 진행과 표시 결과"'), html.indexOf('id="recommendation-settings-panel"'));
    expect(summary).toContain(label);
    expect(summary).not.toContain('추천 완료');
    if (operation === 'upload') expect(summary).toContain('원본 전송 중단');
  });
  it('hides the zero-selection assembly workspace despite ordinary unavailable-render guidance', () => {
    const html = render('clips');
    expect(html).toContain('class="priority-scene-disclosure" hidden=""');
    expect(html).toContain('첫 클립');
    expect(openingTag(html, 'scene-preparation-panel')).toContain('hidden=""');
  });
  it('offers a compact saved selection without removing MP4, JSON or keyboard reorder controls', () => {
    project.sceneSelection = { schemaVersion: 1, source: { uploadId: source.uploadId, generation: source.generation, checksum: source.checksum, size: source.size, duration: source.duration }, clipIds: ['A'] };
    const html = render('clips');
    expect(html).toContain('1개 장면 선택');
    expect(html).toContain('장면 이어 붙이기');
    expect(html).not.toContain('class="priority-scene-disclosure" hidden=""');
    expect(openingTag(html, 'scene-preparation-panel')).toContain('hidden=""');
    expect(html).toContain('data-scene-export="mp4"');
    expect(html).toContain('data-scene-export="plan"');
    expect(html).toContain('첫 클립 위로 이동');
  });
  it.each([undefined, null, 'A', { first: 'A' }])('keeps a malformed scene selection visible for recovery when clipIds is %s', clipIds => {
    project.sceneSelection = { schemaVersion: 1, source: { uploadId: source.uploadId, generation: source.generation,
      checksum: source.checksum, size: source.size, duration: source.duration }, clipIds } as unknown as Project['sceneSelection'];
    const html = render('clips');
    expect(html).toContain('0개 장면 선택');
    expect(html).not.toContain('class="priority-scene-disclosure" hidden=""');
    expect(html).toContain('합본 준비 목록을 확인해 주세요.');
    const clear = html.match(/<button\b[^>]*>목록 비우기<\/button>/)?.[0];
    expect(clear).toBeDefined();
    expect(clear).not.toContain('disabled');
  });
  it('keeps the active assembly open and exposes cancellation even without a current saved selection', () => {
    assembly = { ...assembly, rendering: true };
    const html = render('clips');
    expect(html).not.toContain('class="priority-scene-disclosure" hidden=""');
    expect(openingTag(html, 'scene-preparation-panel')).not.toContain('hidden');
    expect(html).toContain('영상 만들기 취소');
    expect(html).toContain('이어 붙인 영상 만드는 중…');
  });
});

describe('recommendation result context', () => {
  function setResultContext(resultJobId = 'completed-job', resultVersion = 2) {
    project.contentProfile = { purpose: '다음 추천의 초안', focus: '아직 분석하지 않은 대상', signals: ['visual'] };
    recommendations = { ...recommendations,
      job: { id: 'completed-job', state: 'completed', resultVersion: 2,
        input: { purpose: '완료된 추천의 조건', focus: '완료된 관심 대상', signals: ['visual'], targetCount: 5 } } as RecommendationState['job'],
      result: { jobId: resultJobId, resultVersion } as RecommendationState['result'],
      showingPrevious: resultJobId !== 'completed-job',
    };
  }

  it('labels displayed results with their immutable analysis input instead of a newer draft', () => {
    setResultContext();
    const html = render();
    const request = html.match(/<p class="hub-result-request">[\s\S]*?<\/p>/)?.[0];
    expect(request).toContain('완료된 추천의 조건');
    expect(request).not.toContain(project.contentProfile!.purpose);
    expect(request).not.toContain(project.contentProfile!.focus);
    expect(html).toContain(candidate.title);
  });

  it.each([
    ['different job', 'previous-job', 2],
    ['different result version', 'completed-job', 1],
  ])('omits an unverified request for a displayed result from a %s', (_label, jobId, version) => {
    setResultContext(jobId, version as number);
    const html = render();
    expect(html).not.toContain('class="hub-result-request"');
    expect(html).toContain(candidate.title);
  });
});

describe('recommendation identity and source protection in candidate cards', () => {
  const currentRef: RecommendationRef = { jobId: 'current-job', resultVersion: 2, candidateId: candidate.id,
    inputHash: 'a'.repeat(64), sourceUploadId: source.uploadId, sourceSha256: 'b'.repeat(64),
    transcript: { jobId: 'transcript-job', sourceSha256: 'c'.repeat(64) } };
  const changedReferences: Array<[string, Partial<RecommendationRef>]> = [
    ['job', { jobId: 'previous-job' }],
    ['result version', { resultVersion: 1 }],
    ['referenced candidate', { candidateId: 'previous-candidate' }],
    ['analysis input', { inputHash: 'd'.repeat(64) }],
    ['source upload', { sourceUploadId: 'previous-upload' }],
    ['source checksum', { sourceSha256: 'e'.repeat(64) }],
    ['transcript job', { transcript: { jobId: 'previous-transcript', sourceSha256: 'c'.repeat(64) } }],
    ['transcript checksum', { transcript: { jobId: 'transcript-job', sourceSha256: 'f'.repeat(64) } }],
  ];
  const candidateCard = (html: string) => html.match(/<article\b[^>]*>[\s\S]*?<\/article>/)?.[0] ?? '';
  const adoptionButton = (card: string) => card.match(/<button\b[^>]*\bdata-candidate-adopt(?:="[^"]*")?[^>]*>/)?.[0];
  function setSavedReference(savedRef: RecommendationRef) {
    recommendations = { ...recommendations, candidates: [{ ...candidate, recommendationRef: structuredClone(currentRef) }] };
    project.clips = [{ ...project.clips![0], edit: { ...project.clips![0].edit, candidateId: candidate.id },
      recommendationRef: structuredClone(savedRef) }];
  }

  it.each(changedReferences)('does not reuse an identically named candidate from a different %s', (_label, patch) => {
    setSavedReference({ ...currentRef, ...patch });
    const card = candidateCard(render());
    expect(card).not.toContain('클립에 저장됨');
    expect(card).not.toContain('클립 열기');
    const create = adoptionButton(card);
    expect(create).toBeDefined();
    expect(create).toContain('aria-label="클립 만들기"');
    expect(create).not.toContain('disabled');
  });

  it('recognizes a saved clip only when the complete recommendation reference matches', () => {
    setSavedReference(currentRef);
    const card = candidateCard(render());
    expect(card).toContain('클립에 저장됨');
    const open = adoptionButton(card);
    expect(open).toBeDefined();
    expect(open).toContain('aria-label="클립 열기"');
    expect(open).not.toContain('disabled');
    expect(open).not.toContain('aria-label="클립 만들기"');
  });

  it('exposes the source mismatch and disables direct adoption on the card', () => {
    recommendations = { ...recommendations, candidates: [{ ...candidate,
      recommendationRef: { ...currentRef, sourceUploadId: 'replaced-original-upload' } }] };
    const card = candidateCard(render());
    expect(card).toContain('role="alert">추천 당시의 원본과 현재 원본이 달라요. 현재 영상으로 대체 재생하지 않습니다.');
    const create = adoptionButton(card);
    expect(create).toBeDefined();
    expect(create).toContain('aria-label="클립 만들기"');
    expect(create).toContain('disabled=""');
  });
});
