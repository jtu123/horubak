import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { createServer } from 'node:http';
import { spawnSync } from 'node:child_process';
import { delimiter, resolve } from 'node:path';
import { test } from 'node:test';
import type { TestContext } from 'node:test';
import { openDatabase } from '../src/database.js';
import { createApp } from '../src/server.js';
import { revision } from '../src/analysis.js';
import { recommendationInput, recommendationJob, recommendationResult } from '../src/recommendation-contract.js';
import { addProjectClip } from '../../frontend/src/workspace-model.ts';

const origin = 'http://127.0.0.1:5173';
const providerToken = 'local-test-provider-' + 'a'.repeat(40);
const sha = 'a'.repeat(64), inputHash = 'b'.repeat(64);
const now = () => new Date().toISOString();
const defaults = { purpose: '설명보다 실제 동작이 잘 보이는 장면', signals: ['visual', 'speech'], targetCount: 5 };

function contractFixture() {
  const owner = randomUUID(), project = randomUUID(), uploadId = randomUUID(), id = randomUUID();
  const source = { uploadId, filename: 'source.mp4', size: 4 * 1024 ** 3, duration: 36000, width: 1920, height: 1080,
    objectKey: `originals/${owner}/${project}/${uploadId}`, generation: '123', checksum: 'test-crc==' };
  const job = { id, source, input: recommendationInput(defaults), inputHash, transcript: null, tracking: null,
    state: 'completed', phase: 'completed', duration: 36000, processedSeconds: 36000, chunkSeconds: 300, completedChunks: 120, totalChunks: 120,
    sourceSha256: sha, candidateCount: 1, resultVersion: 1, scanRanges: [{ start: 0, end: 36000 }], analyzedRanges: [{ start: 0, end: 36000 }],
    failedRanges: [], usage: { calls: 1, inputTokens: 100, outputTokens: 100, reservedUsd: .01 }, resumeAllowed: false, error: null,
    createdAt: now(), updatedAt: now() };
  const result = { jobId: id, inputHash, sourceSha256: sha, resultVersion: 1, candidates: [{ id: 'candidate-1', startSeconds: 30, endSeconds: 75,
    title: '검증 후보', summary: '실제 동작', reason: '설명 목적에 맞는 동작이 보입니다.', evidence: [
      { id: 'frame-42', kind: 'scene', start: 42, end: 42.5, description: '위치 변화' }], warnings: [] }], emptyReason: null };
  return { source, job, result, id };
}

test('추천 계약: 기본값·시각 신호·길이·해시·중복·근거 경계', () => {
  assert.deepEqual(recommendationInput({ purpose: '핵심 장면' }), { purpose: '핵심 장면', signals: ['speech', 'visual'], targetCount: 5 });
  for (const invalid of [{ purpose: '' }, { ...defaults, signals: ['speech'] }, { ...defaults, signals: ['visual', 'visual'] },
    { ...defaults, targetCount: 0 }, { ...defaults, targetCount: 11 }, { ...defaults, targetCount: 1.5 }, { ...defaults, focus: '가'.repeat(201) }]) {
    assert.throws(() => recommendationInput(invalid), { code: 'RECOMMENDATION_RESPONSE_INVALID' });
  }
  const f = contractFixture(), parsed = recommendationJob(f.job, f.id, f.source);
  assert.equal(parsed.totalChunks, 120);
  assert.equal(recommendationResult(f.result, parsed, 1).candidates.length, 1);
  const corruptions = [
    { ...f.result, jobId: randomUUID() }, { ...f.result, inputHash: 'c'.repeat(64) }, { ...f.result, sourceSha256: 'd'.repeat(64) },
    { ...f.result, resultVersion: 2 }, { ...f.result, candidates: [f.result.candidates[0], f.result.candidates[0]] },
    { ...f.result, candidates: [{ ...f.result.candidates[0], startSeconds: NaN }] },
    { ...f.result, candidates: [{ ...f.result.candidates[0], endSeconds: 29 }] },
    { ...f.result, candidates: [{ ...f.result.candidates[0], endSeconds: 91 }] },
    { ...f.result, candidates: [{ ...f.result.candidates[0], evidence: [] }] },
    { ...f.result, candidates: [{ ...f.result.candidates[0], evidence: [f.result.candidates[0]!.evidence[0], f.result.candidates[0]!.evidence[0]] }] },
    { ...f.result, candidates: [{ ...f.result.candidates[0], title: '가'.repeat(151) }] },
    { ...f.result, candidates: [], emptyReason: null },
  ];
  for (const invalid of corruptions) assert.throws(() => recommendationResult(invalid, parsed, 1), { code: 'RECOMMENDATION_RESPONSE_INVALID' });
  for (const invalid of [{ ...f.job, source: { ...f.source, generation: '124' } }, { ...f.job, duration: 36001 },
    { ...f.job, completedChunks: 119 }, { ...f.job, processedSeconds: 35999 }, { ...f.job, sourceSha256: null },
    { ...f.job, transcript: { jobId: randomUUID(), sourceSha256: 'c'.repeat(64) } }]) {
    assert.throws(() => recommendationJob(invalid, f.id, f.source), { code: 'RECOMMENDATION_RESPONSE_INVALID' });
  }
});

test('추천 계약: 완료 상태는 전체 분석 범위와 게시된 결과를 요구한다', () => {
  const f = contractFixture();
  for (const invalid of [{ ...f.job, analyzedRanges: [] }, { ...f.job, scanRanges: [{ start: 0, end: 300 }] },
    { ...f.job, failedRanges: [{ start: 300, end: 600, code: 'MODEL_FAILED' }] },
    { ...f.job, candidateCount: 0, resultVersion: 0, sourceSha256: null, inputHash: null }]) {
    assert.throws(() => recommendationJob(invalid, f.id, f.source), { code: 'RECOMMENDATION_RESPONSE_INVALID' });
  }
});

test('분석 범위 계약은 생략 입력을 보존하고 30초 이상 원본 시각만 받는다', () => {
  const legacy = recommendationInput(defaults);
  assert.equal(Object.hasOwn(legacy, 'analysisRange'), false);
  assert.deepEqual(recommendationInput({ ...defaults, analysisRange: { endSeconds: 200, startSeconds: 150 } }, 262.757).analysisRange,
    { startSeconds: 150, endSeconds: 200 });
  for (const analysisRange of [null, {}, [], { startSeconds: 0, endSeconds: 0 }, { startSeconds: 50, endSeconds: 20 },
    { startSeconds: -1, endSeconds: 50 }, { startSeconds: 150, endSeconds: 179.99 }, { startSeconds: 250, endSeconds: 281 },
    { startSeconds: NaN, endSeconds: 200 }, { startSeconds: 150, endSeconds: Infinity },
    { startSeconds: '150', endSeconds: 200 }, { startSeconds: 150, endSeconds: 200, ignored: true }]) {
    assert.throws(() => recommendationInput({ ...defaults, analysisRange }, 262.757), { code: 'RECOMMENDATION_RESPONSE_INVALID' });
  }
});

test('밀리초 기준 정확한 30초는 받되 실제 짧은 구간과 원본 초과는 거부한다', () => {
  for (const startSeconds of [0.001, 1.001, 2.001, 599.001, 35969.999]) {
    const endSeconds = Number((startSeconds + 30).toFixed(3));
    assert.deepEqual(recommendationInput({ ...defaults, analysisRange: { startSeconds, endSeconds } }, 36000).analysisRange,
      { startSeconds, endSeconds });
  }
  assert.throws(() => recommendationInput({ ...defaults, analysisRange: { startSeconds: 2.001, endSeconds: 32 } }, 400));
  assert.throws(() => recommendationInput({ ...defaults, analysisRange: { startSeconds: 1.001, endSeconds: 31.001 } }, 31.00099999));
});

test('50초 분석의 완료와 후보·근거 경계는 원본 150~200초를 사용한다', () => {
  const f = contractFixture(), analysisRange = { startSeconds: 150, endSeconds: 200 };
  const ranged = { ...f.job, input: { ...f.job.input, analysisRange }, processedSeconds: 50, totalChunks: 1, completedChunks: 1,
    scanRanges: [{ start: 150, end: 200 }], analyzedRanges: [{ start: 150, end: 200 }] };
  const parsed = recommendationJob(ranged, f.id, f.source);
  assert.equal(parsed.duration, 36000);
  assert.equal(parsed.processedSeconds, 50);
  const candidate = { ...f.result.candidates[0]!, startSeconds: 155, endSeconds: 195,
    evidence: [{ id: 'frame-178', kind: 'scene', start: 178, end: 178.5, description: '원본 실제 프레임' }] };
  const result = { ...f.result, candidates: [candidate] };
  assert.equal(recommendationResult(result, parsed, 1).candidates[0]!.startSeconds, 155);
  for (const invalid of [{ ...ranged, processedSeconds: 49 }, { ...ranged, processedSeconds: 262.757 },
    { ...ranged, scanRanges: [{ start: 0, end: 200 }] }, { ...ranged, analyzedRanges: [{ start: 150, end: 199 }] },
    { ...ranged, failedRanges: [{ start: 149, end: 150, code: 'MISSING' }] }]) {
    assert.throws(() => recommendationJob(invalid, f.id, f.source), { code: 'RECOMMENDATION_RESPONSE_INVALID' });
  }
  for (const invalid of [{ ...candidate, startSeconds: 0, endSeconds: 40 }, { ...candidate, startSeconds: 149 },
    { ...candidate, endSeconds: 201 }, { ...candidate, evidence: [{ ...candidate.evidence[0]!, start: 149 }] },
    { ...candidate, evidence: [{ ...candidate.evidence[0]!, end: 201 }] }]) {
    assert.throws(() => recommendationResult({ ...result, candidates: [invalid] }, parsed, 1), { code: 'RECOMMENDATION_RESPONSE_INVALID' });
  }
  assert.deepEqual(recommendationResult(f.result, recommendationJob(f.job, f.id, f.source), 1), f.result,
    '기존 공개 결과의 필드·형식을 변경하지 않습니다.');
});

test('범위 작업 수는 원본 300초 그리드와 겹치는 창으로 계산한다', () => {
  const f = contractFixture(), analysisRange = { startSeconds: 250, endSeconds: 650 };
  const ranged = { ...f.job, input: { ...f.job.input, analysisRange }, processedSeconds: 400, totalChunks: 3, completedChunks: 3,
    scanRanges: [{ start: 250, end: 650 }], analyzedRanges: [{ start: 250, end: 650 }] };
  assert.equal(recommendationJob(ranged, f.id, f.source).totalChunks, 3);
  assert.throws(() => recommendationJob({ ...ranged, totalChunks: 2 }, f.id, f.source), { code: 'RECOMMENDATION_RESPONSE_INVALID' });
});

function gate() {
  let release!: () => void;
  const promise = new Promise<void>(resolve => { release = resolve; });
  return { promise, release };
}

async function fixture(t: TestContext, duration = 600) {
  const db = openDatabase(':memory:');
  const owner = randomUUID(), other = randomUUID(), projectId = randomUUID();
  const session = 'b'.repeat(64), otherSession = 'c'.repeat(64), csrf = 'd'.repeat(64);
  for (const id of [owner, other]) db.prepare('INSERT INTO users(id,name,email,password_hash,created_at) VALUES(?,?,?,?,?)')
    .run(id, '로컬 검증', id + '@example.invalid', 'unused-test-hash', now());
  for (const [value, userId] of [[session, owner], [otherSession, other]]) db.prepare('INSERT INTO sessions VALUES(?,?,?,?)')
    .run(createHash('sha256').update(value!).digest('hex'), userId!, csrf, Date.now() + 600_000);
  const project = { id: projectId, title: '실제 원본 프로젝트', genre: 'general', status: 'ready', favorite: false, progress: 100,
    source: 'file', sourceName: 'source.mp4', fileSize: 4 * 1024 ** 3, duration, createdAt: now(), updatedAt: now(), clips: [] as any[] };
  db.prepare('INSERT INTO projects(owner_id,id,document) VALUES(?,?,?)').run(owner, projectId, JSON.stringify(project));
  let source: any;
  const replaceSource = () => {
    const uploadId = randomUUID();
    source = { uploadId, filename: project.sourceName, size: project.fileSize, duration, width: 1920, height: 1080,
      objectKey: `originals/${owner}/${projectId}/${uploadId}`, generation: '123', checksum: 'test-crc==' };
    db.prepare('DELETE FROM project_source_uploads WHERE owner_id=? AND project_id=?').run(owner, projectId);
    db.prepare('INSERT INTO project_source_uploads VALUES(?,?,?,?,?,?,?,?,?,?,?)')
      .run(owner, projectId, uploadId, revision(project), project.sourceName, project.fileSize, 'video/mp4', '{}', JSON.stringify(source), now(), now());
    return source;
  };
  replaceSource();
  const jobs = new Map<string, any>();
  const calls: { action: string; input: any }[] = [];
  let ready = true;
  let analysisRangeVersion: number | undefined = 1;
  let before: ((action: string, input: any) => void | Promise<void>) | undefined;
  let after: ((action: string, input: any) => void | Promise<void>) | undefined;
  let mutateResult: ((value: any) => any) | undefined;
  let providerOrigin = '';
  const candidate = (range?: { startSeconds: number; endSeconds: number }) => ({ id: 'candidate-' + 'c'.repeat(32), startSeconds: range?.startSeconds ?? 30, endSeconds: (range?.startSeconds ?? 30) + 45, title: '핵심 동작',
    summary: '화면에서 동작을 확인하는 구간', reason: '제작 목적에 맞는 동작이 보입니다.',
    evidence: [{ id: 'frame-42', kind: 'scene', start: (range?.startSeconds ?? 30) + 12, end: (range?.startSeconds ?? 30) + 12.5, description: '물체의 위치 변화가 보이는 프레임' }], warnings: [] });
  const provider = createServer(async (req, res) => {
    try {
      assert.equal(req.headers.authorization, 'Bearer ' + providerToken);
      let raw = ''; for await (const chunk of req) raw += chunk;
      assert.ok(Buffer.byteLength(raw) < 16 * 1024, '원본 파일·전체 전사 본문을 제어 요청에 실으면 안 됩니다.');
      const input = JSON.parse(raw || '{}');
      const action = req.url!.replace('/api/recommendations/full/jobs/', '');
      calls.push({ action, input });
      await before?.(action, input);
      let value: any;
      if (action === 'config') value = { configured: ready, reason: ready ? null : '로컬 검증에서 기능을 껐습니다.', ...(analysisRangeVersion === undefined ? {} : { analysisRangeVersion }) };
      else if (action === 'create') {
        if (!ready) { res.writeHead(503, { 'Content-Type': 'application/json' }).end(JSON.stringify({ detail: { code: 'RECOMMENDATIONS_NOT_CONFIGURED', message: 'private provider details' } })); return; }
        assert.deepEqual(input.source, source);
        if (!jobs.has(input.jobId)) jobs.set(input.jobId, { id: input.jobId, source: input.source, input: input.input,
          transcript: input.transcript ?? null, tracking: input.tracking ?? null, inputHash, state: 'queued', phase: 'queued',
          duration, processedSeconds: 0, chunkSeconds: 300, completedChunks: 0,
          totalChunks: Math.ceil((input.input.analysisRange?.endSeconds ?? duration) / 300) - Math.floor((input.input.analysisRange?.startSeconds ?? 0) / 300), sourceSha256: null,
          candidateCount: 0, resultVersion: 0, scanRanges: [], analyzedRanges: [], failedRanges: [],
          usage: { calls: 0, inputTokens: 0, outputTokens: 0, reservedUsd: 0 }, resumeAllowed: false,
          error: null, createdAt: now(), updatedAt: now() });
        value = jobs.get(input.jobId);
      } else if (action === 'dispatch') { Object.assign(jobs.get(input.jobId), { state: 'running', phase: 'evidence' }); value = jobs.get(input.jobId); }
      else if (action === 'status') value = jobs.get(input.jobId);
      else if (action === 'cancel') { Object.assign(jobs.get(input.jobId), { state: 'cancelled', resumeAllowed: true }); value = jobs.get(input.jobId); }
      else if (action === 'resume') { Object.assign(jobs.get(input.jobId), { state: 'queued', phase: 'queued', resumeAllowed: false }); value = jobs.get(input.jobId); }
      else if (action === 'result') {
        const job = jobs.get(input.jobId);
        value = { jobId: input.jobId, inputHash: job.inputHash, sourceSha256: job.sourceSha256,
          resultVersion: input.resultVersion ?? job.resultVersion, candidates: [candidate(job.input.analysisRange)], emptyReason: null };
        if (mutateResult) value = mutateResult(value);
      } else if (req.url === '/api/full-tracking/uploads/init') value = { uploadUrl: providerOrigin + '/resumable/test',
        chunkBytes: 8 * 1024 * 1024, expiresAt: new Date(Date.now() + 600_000).toISOString() };
      else { res.writeHead(500).end(); return; }
      await after?.(action, input);
      res.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify(value));
    } catch (error) {
      res.writeHead(500, { 'Content-Type': 'application/json' }).end(JSON.stringify({ detail: String(error) }));
    }
  });
  await new Promise<void>(resolve => provider.listen(0, '127.0.0.1', resolve));
  const providerAddress = provider.address(); assert.ok(providerAddress && typeof providerAddress !== 'string');
  providerOrigin = 'http://127.0.0.1:' + providerAddress.port;
  const app = await createApp(db, { origin, secureCookies: false, rateLimit: 200,
    analysis: { baseUrl: providerOrigin, serviceToken: providerToken, fullTrackingEnabled: true } });
  const server = app.listen(0, '127.0.0.1'); await new Promise<void>(resolve => server.once('listening', resolve));
  const address = server.address(); assert.ok(address && typeof address !== 'string');
  const baseUrl = 'http://127.0.0.1:' + address.port;
  t.after(async () => {
    server.closeAllConnections(); provider.closeAllConnections();
    await Promise.all([new Promise<void>(resolve => server.close(() => resolve())), new Promise<void>(resolve => provider.close(() => resolve()))]);
    db.close();
  });
  const api = (path: string, method = 'GET', body?: unknown, userSession = session, mutation = true) => fetch(baseUrl + path,
    { method, headers: { ...(userSession ? { Cookie: 'horubak_session=' + userSession } : {}), ...(method !== 'GET' && {
      'Content-Type': 'application/json', ...(mutation && { Origin: origin, 'X-CSRF-Token': csrf }) }) },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
  const request = (path = '/jobs/latest', method = 'GET', body?: unknown, userSession = session, mutation = true) =>
    api(`/api/recommendations/projects/${projectId}` + path, method, body, userSession, mutation);
  const complete = (jobId: string) => {
    const range = jobs.get(jobId).input.analysisRange, start = range?.startSeconds ?? 0, end = range?.endSeconds ?? duration;
    return Object.assign(jobs.get(jobId), { state: 'completed', phase: 'completed', sourceSha256: sha,
      processedSeconds: end - start, completedChunks: Math.ceil(end / 300) - Math.floor(start / 300), candidateCount: 1, resultVersion: 1,
      scanRanges: [{ start, end }], analyzedRanges: [{ start, end }], failedRanges: [], resumeAllowed: false });
  };
  return { db, owner, projectId, project, jobs, calls, request, api, replaceSource, source: () => source, complete, candidate,
    ready: (value: boolean) => { ready = value; }, rangeVersion: (value: number | undefined) => { analysisRangeVersion = value; },
    after: (value?: typeof after) => { after = value; }, before: (value?: typeof before) => { before = value; },
    mutateResult: (value?: typeof mutateResult) => { mutateResult = value; }, session, otherSession };
}

test('추천 HTTP는 로그인·소유자·CSRF와 확정 원본을 검증한다', { timeout: 15_000 }, async t => {
  const f = await fixture(t);
  assert.equal((await f.request('/config', 'GET', undefined, '')).status, 401);
  assert.equal((await f.request('/jobs/latest', 'GET', undefined, f.otherSession)).status, 404);
  assert.equal((await f.request('/jobs', 'POST', defaults, f.session, false)).status, 403);
  const invalidSource = await f.request('/jobs', 'POST', { ...defaults, source: { objectKey: 'arbitrary/source' } });
  assert.ok([400, 422].includes(invalidSource.status));
  f.db.prepare('DELETE FROM project_source_uploads').run();
  assert.equal((await f.request('/jobs', 'POST', defaults)).status, 409);
  assert.equal(f.calls.filter(call => call.action === 'create').length, 0);
});

test('설정 OFF는 후보 성공 결과나 작업 생성으로 바뀌지 않는다', { timeout: 15_000 }, async t => {
  const f = await fixture(t); f.ready(false);
  const configuration = await f.request('/config'); assert.equal(configuration.status, 200);
  assert.equal((await configuration.json()).configured, false);
  const response = await f.request('/jobs', 'POST', defaults);
  assert.equal(response.status, 503);
  assert.equal(f.calls.filter(call => call.action === 'dispatch').length, 0);
  assert.equal(JSON.stringify(await response.json()).includes('private provider'), false);
});

test('4GiB·10시간 제어 요청과 동시 생성은 같은 작업으로 합류한다', { timeout: 15_000 }, async t => {
  const f = await fixture(t, 36000), input = { ...defaults, idempotencyKey: randomUUID() };
  const responses = await Promise.all(Array.from({ length: 4 }, () => f.request('/jobs', 'POST', input)));
  for (const response of responses) assert.equal(response.status, 202);
  const values = await Promise.all(responses.map(response => response.json()));
  assert.equal(new Set(values.map(value => value.job.id)).size, 1);
  assert.equal(values[0].job.totalChunks, 120);
  assert.equal(f.calls.filter(call => call.action === 'create').length, 1);
  assert.equal(f.calls.filter(call => call.action === 'dispatch').length, 1);
});

test('같은 파일 메타데이터의 새 upload와 늦은 응답을 현재 결과로 반영하지 않는다', { timeout: 15_000 }, async t => {
  const f = await fixture(t);
  const { job } = await (await f.request('/jobs', 'POST', defaults)).json();
  f.after(action => { if (action === 'status') f.replaceSource(); });
  assert.equal((await f.request(`/jobs/${job.id}`)).status, 409);
  f.after();
  assert.deepEqual(await (await f.request()).json(), { job: null });
  assert.equal((await f.request(`/jobs/${job.id}/result`)).status, 409);
});

test('create 대기 중 취소한 추천은 늦은 응답으로 dispatch되지 않는다', { timeout: 15_000 }, async t => {
  const f = await fixture(t), entered = gate(), blocked = gate(); t.after(blocked.release);
  f.after(async action => { if (action === 'create') { entered.release(); await blocked.promise; } });
  const creating = f.request('/jobs', 'POST', defaults);
  await entered.promise;
  const jobId = [...f.jobs.keys()][0]!;
  const cancelled = await f.request(`/jobs/${jobId}/cancel`, 'POST', {});
  assert.equal((await cancelled.json()).job.state, 'cancelled');
  blocked.release();
  assert.equal((await creating).status, 202);
  assert.equal(f.calls.filter(call => call.action === 'dispatch').length, 0);
  assert.equal((await (await f.request(`/jobs/${jobId}`)).json()).job.state, 'cancelled');
});

test('원격 create 응답 중 원본 교체는 실행 전에 차단한다', { timeout: 15_000 }, async t => {
  const f = await fixture(t);
  f.after(action => { if (action === 'create') f.replaceSource(); });
  const response = await f.request('/jobs', 'POST', defaults);
  assert.equal(response.status, 409);
  assert.equal(f.calls.filter(call => call.action === 'dispatch').length, 0);
});

test('결과는 작업·입력·원본·버전과 후보 범위·근거를 검증한다', { timeout: 15_000 }, async t => {
  const f = await fixture(t), { job } = await (await f.request('/jobs', 'POST', defaults)).json(); f.complete(job.id);
  const valid = await f.request(`/jobs/${job.id}/result?version=1`); assert.equal(valid.status, 200);
  assert.equal((await valid.json()).candidates.length, 1);
  const mutations = [
    (value: any) => ({ ...value, jobId: randomUUID() }),
    (value: any) => ({ ...value, inputHash: 'c'.repeat(64) }),
    (value: any) => ({ ...value, sourceSha256: 'd'.repeat(64) }),
    (value: any) => ({ ...value, resultVersion: 2 }),
    (value: any) => { value.candidates[0].endSeconds = 999; return value; },
    (value: any) => { value.candidates[0].evidence = []; return value; },
    (value: any) => { value.candidates[0].evidence[0].start = -1; return value; },
  ];
  for (const mutation of mutations) { f.mutateResult(mutation); assert.equal((await f.request(`/jobs/${job.id}/result?version=1`)).status, 502); }
  f.mutateResult();
  assert.equal((await f.request(`/jobs/${job.id}/result?version=0`)).status, 409);
  assert.equal((await f.request(`/jobs/${job.id}/result?version=1`, 'GET', undefined, f.otherSession)).status, 404);
});

test('채택 근거의 서버 저장 왕복과 위조 참조 거부', { timeout: 15_000 }, async t => {
  const f = await fixture(t), { job } = await (await f.request('/jobs', 'POST', defaults)).json(); f.complete(job.id);
  await f.request(`/jobs/${job.id}/result?version=1`);
  const candidate = f.candidate();
  const clip = { id: randomUUID(), title: '채택된 클립', createdAt: now(), updatedAt: now(),
    edit: { candidateId: candidate.id, start: 30, end: 75, subtitle: candidate.title },
    recommendationRef: { jobId: job.id, resultVersion: 1, candidateId: candidate.id, inputHash, sourceUploadId: f.source().uploadId, sourceSha256: sha },
    recommendationCandidate: { id: candidate.id, title: candidate.title, summary: candidate.summary, start: 30, end: 75, reason: candidate.reason,
      evidenceIds: ['frame-42'], evidenceKind: 'scene', score: null, evidence: candidate.evidence, warnings: [] } };
  const document = { ...f.project, clips: [clip] };
  const saved = await f.api('/api/workspace/projects', 'PUT', { ownerId: f.owner, changes: [{ project: document, revision: 0 }], deletes: [] });
  assert.equal(saved.status, 200);
  const restored = await (await f.api('/api/workspace')).json();
  assert.deepEqual(restored.projects[0].clips[0].recommendationRef, clip.recommendationRef);
  assert.deepEqual(restored.projects[0].clips[0].recommendationCandidate, clip.recommendationCandidate);
  const forged = structuredClone(document); forged.clips[0].recommendationRef.jobId = randomUUID();
  const response = await f.api('/api/workspace/projects', 'PUT', { ownerId: f.owner, changes: [{ project: forged, revision: restored.revisions[forged.id] }], deletes: [] });
  assert.ok(response.status >= 400 && response.status < 500, '존재하지 않는 다른 작업의 근거를 저장해서는 안 됩니다.');
  const unchanged = await (await f.api('/api/workspace')).json();
  assert.equal(unchanged.projects[0].clips[0].recommendationRef.jobId, job.id);
});

test('기존 흐름: 30초 미만 원본 업로드는 추천 지원 조건으로 차단하지 않는다', { timeout: 15_000 }, async t => {
  const f = await fixture(t, 20);
  const response = await f.api(`/api/tracking/projects/${f.projectId}/source`, 'POST', {
    filename: 'source.mp4', size: f.project.fileSize, contentType: 'video/mp4',
  });
  assert.equal(response.status, 201, '자동 추천 최소 길이는 기존 원본 업로드를 제한하면 안 됩니다.');
  assert.equal(f.calls.filter(call => call.action === 'create').length, 0);
});

test('취소 완료 이후 늦은 completed 상태는 결과를 부활시키지 않는다', { timeout: 15_000 }, async t => {
  const f = await fixture(t), { job } = await (await f.request('/jobs', 'POST', defaults)).json();
  const cancelled = await f.request(`/jobs/${job.id}/cancel`, 'POST', {});
  assert.equal((await cancelled.json()).job.state, 'cancelled');
  f.complete(job.id);
  const response = await f.request(`/jobs/${job.id}`);
  assert.equal(response.status, 200);
  const current = (await response.json()).job;
  assert.equal(current.state, 'cancelled');
  assert.equal(current.resultVersion, 0, '취소를 확정한 뒤 새 결과를 게시 버전으로 올려서는 안 됩니다.');
});

test('활성 작업에 합류한 요청 키도 완료 후 같은 작업으로 재전송된다', { timeout: 15_000 }, async t => {
  const f = await fixture(t), firstKey = randomUUID(), retryKey = randomUUID();
  const first = await (await f.request('/jobs', 'POST', { ...defaults, idempotencyKey: firstKey })).json();
  const joined = await (await f.request('/jobs', 'POST', { ...defaults, idempotencyKey: retryKey })).json();
  assert.equal(joined.job.id, first.job.id);
  f.complete(first.job.id);
  const retried = await f.request('/jobs', 'POST', { ...defaults, idempotencyKey: retryKey });
  assert.equal(retried.status, 202);
  assert.equal((await retried.json()).job.id, first.job.id, '응답 유실 뒤 재전송이 의도치 않은 유료 재생성을 만들면 안 됩니다.');
  assert.equal(f.calls.filter(call => call.action === 'create').length, 1);
});

test('게시한 결과 버전은 후보 목록 삭제로 바뀌지 않는다', { timeout: 15_000 }, async t => {
  const f = await fixture(t), { job } = await (await f.request('/jobs', 'POST', defaults)).json(); f.complete(job.id);
  const first = await f.request(`/jobs/${job.id}/result?version=1`); assert.equal(first.status, 200);
  assert.equal((await first.json()).candidates.length, 1);
  f.mutateResult(value => ({ ...value, candidates: [], emptyReason: '조건에 맞는 후보가 없습니다.' }));
  const changed = await f.request(`/jobs/${job.id}/result?version=1`);
  assert.equal(changed.status, 502, '같은 게시 버전에서 후보 삭제를 새 정상 결과로 받아서는 안 됩니다.');
});

test('실제 프런트 addProjectClip 출력의 근거 스냅샷을 서버 저장·복원한다', { timeout: 15_000 }, async t => {
  const f = await fixture(t), { job } = await (await f.request('/jobs', 'POST', defaults)).json(); f.complete(job.id);
  const result = await (await f.request(`/jobs/${job.id}/result?version=1`)).json();
  const candidate = result.candidates[0];
  // The Vite API module reads import.meta.env at import time. Keep its pure
  // field mapping explicit here, but execute the real clip constructor below.
  const mapped = { id: candidate.id, title: candidate.title, summary: candidate.summary, reason: candidate.reason,
    start: candidate.startSeconds, end: candidate.endSeconds, score: null, evidenceKind: 'scene',
    evidenceIds: candidate.evidence.map((item: any) => item.id), evidence: candidate.evidence, warnings: candidate.warnings,
    recommendationRef: { jobId: job.id, resultVersion: result.resultVersion, candidateId: candidate.id, inputHash: result.inputHash,
      sourceUploadId: job.source.uploadId, sourceSha256: result.sourceSha256 } };
  const generated = addProjectClip(f.project as any, randomUUID(), mapped as any);
  assert.equal(generated.clips?.length, 1);
  const saved = await f.api('/api/workspace/projects', 'PUT', { ownerId: f.owner, changes: [{ project: generated, revision: 0 }], deletes: [] });
  assert.equal(saved.status, 200);
  const restored = await (await f.api('/api/workspace')).json();
  assert.deepEqual(restored.projects[0].clips[0].recommendationCandidate, generated.clips![0]!.recommendationCandidate);
  assert.deepEqual(restored.projects[0].clips[0].recommendationRef, generated.clips![0]!.recommendationRef);
});

test('v2 평가 조회의 해시를 고정하고 기존 채택 스냅샷으로 저장·복원한다', { timeout: 15_000 }, async t => {
  const f = await fixture(t), { job } = await (await f.request('/jobs', 'POST', defaults)).json(); f.complete(job.id);
  let evaluationReason = '목적과 관련된 원본 근거를 확인했습니다.';
  f.mutateResult(value => ({ ...value, schemaVersion: 2, evaluation: {
    policyVersion: 'purpose-evidence-v1', inputHash: 'e'.repeat(64), purpose: defaults.purpose, state: 'completed',
    coverage: { total: 1, evaluated: 1, unevaluated: 0, duplicates: 0, targetLimited: 0, pairsConsidered: 0, pairsEvaluated: 0, truncatedPairs: false },
    assessments: [{ candidateId: value.candidates[0].id, status: 'evaluated', score: 90, rank: 1,
      ratings: { purpose: 4, evidence: 3, clarity: 3 }, reason: evaluationReason, evidenceIds: ['frame-42'] }],
  } }));
  const response = await f.request(`/jobs/${job.id}/result?version=1`); assert.equal(response.status, 200);
  const result = await response.json(), candidate = result.candidates[0];
  assert.equal(result.schemaVersion, 2);
  assert.equal(result.evaluation.assessments[0].score, 90);
  assert.equal((await f.request(`/jobs/${job.id}/result?version=1`, 'GET', undefined, f.otherSession)).status, 404);
  const mapped = { id: candidate.id, title: candidate.title, summary: candidate.summary, reason: candidate.reason,
    start: candidate.startSeconds, end: candidate.endSeconds, score: 90, evidenceKind: 'scene',
    evidenceIds: candidate.evidence.map((item: any) => item.id), evidence: candidate.evidence, warnings: candidate.warnings,
    recommendationRef: { jobId: job.id, resultVersion: result.resultVersion, candidateId: candidate.id, inputHash: result.inputHash,
      sourceUploadId: job.source.uploadId, sourceSha256: result.sourceSha256 } };
  const generated = addProjectClip(f.project as any, randomUUID(), mapped as any);
  assert.equal(generated.clips![0]!.recommendationCandidate!.score, null);
  const saved = await f.api('/api/workspace/projects', 'PUT', { ownerId: f.owner, changes: [{ project: generated, revision: 0 }], deletes: [] });
  assert.equal(saved.status, 200);
  const restored = await (await f.api('/api/workspace')).json();
  assert.deepEqual(restored.projects[0].clips[0].recommendationCandidate, generated.clips![0]!.recommendationCandidate);
  evaluationReason = '같은 버전의 평가를 수정했습니다.';
  assert.equal((await f.request(`/jobs/${job.id}/result?version=1`)).status, 502);
});

test('Python 공개 작업·재개·불변 결과를 TS 계약으로 검증한다', {
  timeout: 30_000, skip: !process.env.RECOMMENDATION_CONTRACT_PYTHON && 'RECOMMENDATION_CONTRACT_PYTHON 실행기 미지정',
}, () => {
  const script = `
import json
import recommendation_job as jobs
from test_recommendation_job import initialize, collect, recommend
from test_full_tracking_job import MemoryStore
from tracking_worker import TrackingFailure
config = {'model':'unit-test-model','maxCalls':50,'maxCostUsd':1,'deadlineSeconds':100,'framesPerWindow':12,'capabilities':['images'],'audioSeconds':20}
jobs.configuration = lambda: config
outputs = []
for failed_start in (0, 300):
    store = MemoryStore()
    identity = initialize(store,625)
    initial = jobs.job_status(store,identity)
    def fail_once(store,plan,pack,start,end,heartbeat):
        if start == failed_start:
            raise TrackingFailure('PROVIDER_RETRYABLE','local test only')
        return recommend(store,plan,pack,start,end,heartbeat)
    partial = jobs.run_job(store,identity,collect=collect,recommend=fail_once)
    first = jobs.read_result(store,identity,1)
    jobs.resume_job(store,identity)
    complete = jobs.run_job(store,identity,collect=collect,recommend=recommend)
    second = jobs.read_result(store,identity,2)
    old = jobs.read_result(store,identity,1)
    outputs.append({'initial':initial,'partial':partial,'first':first,'complete':complete,'second':second,'old':old})
print(json.dumps(outputs,ensure_ascii=False))
`;
  const aiDirectory = resolve('..', 'ai-server');
  const run = spawnSync(process.env.RECOMMENDATION_CONTRACT_PYTHON!, ['-c', script], { encoding: 'utf8', timeout: 20_000,
    env: { ...process.env, PYTHONIOENCODING: 'utf-8', PYTHONPATH: [aiDirectory, resolve(aiDirectory, 'tests')].join(delimiter) } });
  assert.equal(run.status, 0, run.stderr);
  for (const value of JSON.parse(run.stdout)) {
    for (const name of ['initial', 'partial', 'complete']) recommendationJob(value[name], value[name].id, value[name].source);
    assert.equal(value.complete.processedSeconds, 625);
    recommendationResult(value.first, value.partial, 1);
    recommendationResult(value.second, value.complete, 2);
    recommendationResult(value.old, value.complete, 1);
    assert.deepEqual(value.first, value.old);
    for (const candidate of value.first.candidates) assert.ok(value.second.candidates.some((item: any) => item.id === candidate.id));
  }
});

test('목적별 비교는 C 게시 후에도 A·B 버전을 복원하며 조회가 생성을 실행하지 않는다', { timeout: 15_000 }, async t => {
  const f = await fixture(t);
  const published = async (purpose: string) => {
    const created = await f.request('/jobs', 'POST', { ...defaults, purpose });
    assert.equal(created.status, 202);
    const { job } = await created.json(); f.complete(job.id);
    const response = await f.request(`/jobs/${job.id}/result?version=1`); assert.equal(response.status, 200);
    return { jobId: job.id, resultVersion: 1 };
  };
  const empty = await (await f.request('/comparison')).json();
  assert.deepEqual(empty, { sourceUploadId: f.source().uploadId, version: 0, groups: [] });
  const a = await published('데 브라위너 동점골'), b = await published('쿠르투아 선방');
  const body = { sourceUploadId: f.source().uploadId, version: 0, groups: [a, b] };
  const saved = await f.request('/comparison', 'PUT', body); assert.equal(saved.status, 200);
  const comparison = await saved.json(); assert.deepEqual(comparison.groups, [a, b]); assert.equal(comparison.version, 1);
  const retry = await f.request('/comparison', 'PUT', body); assert.equal(retry.status, 200);
  assert.equal((await retry.json()).version, 1);
  const c = await published('동점골 직전 빌드업');
  const before = f.calls.length;
  const restored = await (await f.request('/comparison')).json();
  assert.deepEqual(restored, comparison);
  const history = await (await f.request('/jobs/history')).json();
  assert.deepEqual(history.jobs.map((job: any) => job.id), [c.jobId, b.jobId, a.jobId]);
  assert.deepEqual(history.jobs.map((job: any) => job.input.purpose), ['동점골 직전 빌드업', '쿠르투아 선방', '데 브라위너 동점골']);
  assert.equal(f.calls.length, before, '저장 조합과 이력의 복원은 공급자를 호출하지 않는다.');
  for (const ref of restored.groups) assert.equal((await f.request(`/jobs/${ref.jobId}/result?version=${ref.resultVersion}`)).status, 200);
  assert.ok(f.calls.slice(before).every(call => ['status', 'result'].includes(call.action)), '그룹 결과 조회는 생성·실행·재개 요청을 하지 않는다.');
});

test('서로 다른 분석 범위의 목적 그룹은 C 진행 중에도 각 v2 평가·원본 근거·채택을 복원한다', { timeout: 15_000 }, async t => {
  const f = await fixture(t);
  let corruptJob = '';
  f.mutateResult(value => ({ ...value, candidates: value.candidates.map((candidate: any) => corruptJob === value.jobId
    ? { ...candidate, evidence: [{ ...candidate.evidence[0], start: 162, end: 162.5 }] } : candidate), schemaVersion: 2, evaluation: {
    policyVersion: 'purpose-evidence-v1', inputHash: 'e'.repeat(64), purpose: f.jobs.get(value.jobId).input.purpose, state: 'completed',
    coverage: { total: 1, evaluated: 1, unevaluated: 0, duplicates: 0, targetLimited: 0, pairsConsidered: 0, pairsEvaluated: 0, truncatedPairs: false },
    assessments: [{ candidateId: value.candidates[0].id, status: 'evaluated', score: 90, rank: 1,
      ratings: { purpose: 4, evidence: 3, clarity: 3 }, reason: '각 그룹 원본 근거', evidenceIds: ['frame-42'] }],
  } }));
  const aRange = { startSeconds: 150, endSeconds: 200 }, bRange = { startSeconds: 300, endSeconds: 360 };
  const { job: a } = await (await f.request('/jobs', 'POST', { ...defaults, purpose: '동점골', analysisRange: aRange })).json();
  f.complete(a.id);
  const aResponse = await f.request(`/jobs/${a.id}/result?version=1`); assert.equal(aResponse.status, 200);
  const aResult = await aResponse.json(), candidate = aResult.candidates[0];
  const mapped = { id: candidate.id, title: candidate.title, summary: candidate.summary, reason: candidate.reason,
    start: candidate.startSeconds, end: candidate.endSeconds, score: 90, evidenceKind: 'scene',
    evidenceIds: candidate.evidence.map((item: any) => item.id), evidence: candidate.evidence, warnings: candidate.warnings,
    recommendationRef: { jobId: a.id, resultVersion: 1, candidateId: candidate.id, inputHash: aResult.inputHash,
      sourceUploadId: f.source().uploadId, sourceSha256: aResult.sourceSha256 } };
  const generated = addProjectClip(f.project as any, randomUUID(), mapped as any);
  assert.equal((await f.api('/api/workspace/projects', 'PUT', { ownerId: f.owner, changes: [{ project: generated, revision: 0 }], deletes: [] })).status, 200);
  const { job: b } = await (await f.request('/jobs', 'POST', { ...defaults, purpose: '선방', analysisRange: bRange })).json();
  f.complete(b.id); corruptJob = b.id;
  assert.equal((await f.request(`/jobs/${b.id}/result?version=1`)).status, 502, 'A 근거를 B 범위의 결과에 섞어 게시할 수 없다.');
  assert.equal(f.db.prepare('SELECT COUNT(*) AS count FROM recommendation_manifests WHERE job_id=?').get(b.id)!.count, 0);
  corruptJob = '';
  assert.equal((await f.request(`/jobs/${b.id}/result?version=1`)).status, 200);
  const groups = [{ jobId: a.id, resultVersion: 1 }, { jobId: b.id, resultVersion: 1 }];
  assert.equal((await f.request('/comparison', 'PUT', { sourceUploadId: f.source().uploadId, version: 0, groups })).status, 200);
  const { job: c } = await (await f.request('/jobs', 'POST', { ...defaults, purpose: '다른 목적', analysisRange: { startSeconds: 450, endSeconds: 500 } })).json();
  assert.equal(f.jobs.get(c.id).state, 'running');
  const before = f.calls.length;
  assert.deepEqual((await (await f.request('/comparison')).json()).groups, groups);
  for (const [index, reference] of groups.entries()) {
    const { job } = await (await f.request(`/jobs/${reference.jobId}`)).json();
    assert.deepEqual(job.input.analysisRange, [aRange, bRange][index]);
    const result = await (await f.request(`/jobs/${reference.jobId}/result?version=1`)).json();
    assert.equal(result.evaluation.purpose, ['동점골', '선방'][index]);
    assert.equal(result.evaluation.assessments[0].rank, 1);
    assert.equal(result.candidates[0].startSeconds, [150, 300][index]);
    assert.equal(result.candidates[0].evidence[0].start, [162, 312][index]);
  }
  const restored = (await (await f.api('/api/workspace')).json()).projects[0].clips[0];
  assert.equal(restored.edit.start, 150); assert.equal(restored.edit.end, 195);
  assert.deepEqual(restored.recommendationCandidate, generated.clips![0]!.recommendationCandidate);
  assert.deepEqual(restored.recommendationRef, generated.clips![0]!.recommendationRef);
  assert.ok(f.calls.slice(before).every(call => ['status', 'result'].includes(call.action)), '복원 중 생성·실행·재개 호출은 0건이다.');
});

test('실패·취소한 새 목적은 저장한 그룹과 채택한 클립을 변경하지 않는다', { timeout: 15_000 }, async t => {
  const f = await fixture(t);
  const { job: a } = await (await f.request('/jobs', 'POST', { ...defaults, purpose: '동점골' })).json(); f.complete(a.id);
  const result = await (await f.request(`/jobs/${a.id}/result?version=1`)).json();
  const ref = { jobId: a.id, resultVersion: 1 };
  assert.equal((await f.request('/comparison', 'PUT', { sourceUploadId: f.source().uploadId, version: 0, groups: [ref] })).status, 200);
  const candidate = result.candidates[0];
  const mapped = { id: candidate.id, title: candidate.title, summary: candidate.summary, reason: candidate.reason,
    start: candidate.startSeconds, end: candidate.endSeconds, score: null, evidenceKind: 'scene',
    evidenceIds: candidate.evidence.map((item: any) => item.id), evidence: candidate.evidence, warnings: candidate.warnings,
    recommendationRef: { jobId: a.id, resultVersion: 1, candidateId: candidate.id, inputHash: result.inputHash,
      sourceUploadId: f.source().uploadId, sourceSha256: result.sourceSha256 } };
  const generated = addProjectClip(f.project as any, randomUUID(), mapped as any);
  assert.equal((await f.api('/api/workspace/projects', 'PUT', { ownerId: f.owner, changes: [{ project: generated, revision: 0 }], deletes: [] })).status, 200);
  const snapshot = generated.clips![0]!;
  const { job: failed } = await (await f.request('/jobs', 'POST', { ...defaults, purpose: '실패할 선방' })).json();
  Object.assign(f.jobs.get(failed.id), { state: 'failed', error: { code: 'PROVIDER_RETRYABLE', message: '시험 공급자 실패' } });
  assert.equal((await (await f.request('/jobs/latest')).json()).job.state, 'failed');
  assert.deepEqual((await (await f.request('/comparison')).json()).groups, [ref]);
  const { job: cancelled } = await (await f.request('/jobs', 'POST', { ...defaults, purpose: '취소할 선방' })).json();
  assert.equal((await f.request(`/jobs/${cancelled.id}/cancel`, 'POST', {})).status, 200);
  assert.equal((await (await f.request('/jobs/latest')).json()).job.state, 'cancelled');
  assert.deepEqual((await (await f.request('/comparison')).json()).groups, [ref]);
  const workspace = await (await f.api('/api/workspace')).json();
  assert.deepEqual(workspace.projects[0].clips[0].recommendationRef, snapshot.recommendationRef);
  assert.deepEqual(workspace.projects[0].clips[0].recommendationCandidate, snapshot.recommendationCandidate);
});

test('그룹 저장은 권한·CSRF·게시 버전·중복 참조와 동시 저장 충돌을 검증한다', { timeout: 15_000 }, async t => {
  const f = await fixture(t), { job } = await (await f.request('/jobs', 'POST', defaults)).json(); f.complete(job.id);
  await f.request(`/jobs/${job.id}/result?version=1`);
  const ref = { jobId: job.id, resultVersion: 1 }, body = { sourceUploadId: f.source().uploadId, version: 0, groups: [ref] };
  assert.equal((await f.request('/comparison', 'GET', undefined, '')).status, 401);
  assert.equal((await f.request('/comparison', 'GET', undefined, f.otherSession)).status, 404);
  assert.equal((await f.request('/jobs/history', 'GET', undefined, f.otherSession)).status, 404);
  assert.equal((await f.request('/comparison', 'PUT', body, f.session, false)).status, 403);
  assert.equal((await f.request('/comparison', 'PUT', { ...body, groups: [{ ...ref, resultVersion: 2 }] })).status, 409);
  assert.equal((await f.request('/comparison', 'PUT', { ...body, groups: [ref, ref] })).status, 422);
  assert.equal((await f.request('/comparison', 'PUT', { ...body, groups: [{ jobId: randomUUID(), resultVersion: 1 }] })).status, 404);
  assert.equal((await f.request('/comparison', 'PUT', { ...body, sourceUploadId: randomUUID() })).status, 409);
  assert.equal((await f.request('/comparison', 'PUT', body)).status, 200);
  assert.equal((await f.request('/comparison', 'PUT', { ...body, version: 1, groups: [] })).status, 200);
  assert.equal((await f.request('/comparison', 'PUT', body)).status, 409);
  assert.deepEqual((await (await f.request('/comparison')).json()).groups, []);
});

test('그룹 저장 대기 중 원본 교체와 다른 프로젝트 참조를 차단한다', { timeout: 15_000 }, async t => {
  const f = await fixture(t), { job } = await (await f.request('/jobs', 'POST', defaults)).json(); f.complete(job.id);
  await f.request(`/jobs/${job.id}/result?version=1`);
  const ref = { jobId: job.id, resultVersion: 1 }, body = { sourceUploadId: f.source().uploadId, version: 0, groups: [ref] };
  const otherProjectId = randomUUID(), uploadId = randomUUID();
  const project = { ...f.project, id: otherProjectId };
  f.db.prepare('INSERT INTO projects(owner_id,id,document) VALUES(?,?,?)').run(f.owner, otherProjectId, JSON.stringify(project));
  const otherSource = { ...f.source(), uploadId, objectKey: `originals/${f.owner}/${otherProjectId}/${uploadId}` };
  f.db.prepare('INSERT INTO project_source_uploads VALUES(?,?,?,?,?,?,?,?,?,?,?)')
    .run(f.owner, otherProjectId, uploadId, revision(project), project.sourceName, project.fileSize, 'video/mp4', '{}', JSON.stringify(otherSource), now(), now());
  assert.equal((await f.api(`/api/recommendations/projects/${otherProjectId}/comparison`, 'PUT', { ...body, sourceUploadId: uploadId })).status, 404);
  f.after(action => { if (action === 'result') f.replaceSource(); });
  assert.equal((await f.request('/comparison', 'PUT', body)).status, 409);
  assert.equal(f.db.prepare('SELECT 1 FROM recommendation_comparisons WHERE owner_id=? AND project_id=?').get(f.owner, f.projectId), undefined);
  assert.deepEqual((await (await f.request('/jobs/history')).json()).jobs, []);
});

test('Python 지정 범위 결과를 TS 계약으로 읽고 원본 시각·정확한 30초를 보존한다', {
  timeout: 30_000, skip: !process.env.RECOMMENDATION_CONTRACT_PYTHON && 'RECOMMENDATION_CONTRACT_PYTHON 실행기 미지정',
}, () => {
  const script = `
import json, os, uuid
import recommendation_job as jobs
from recommendation_model import validated_candidates
from test_recommendation_job import collect
from test_full_tracking_job import MemoryStore, source
config = {'model':'unit-test-model','maxCalls':50,'maxCostUsd':1,'deadlineSeconds':100,'framesPerWindow':12,'capabilities':['images'],'audioSeconds':20}
jobs.configuration = lambda: config
os.environ['RECOMMENDATION_ANALYSIS_RANGE_ENABLED'] = 'true'
outputs = []
for left, right in ((150, 200), (2.001, 32.001), (1.048, 31.048), (0.548, 30.548)):
    store, identity = MemoryStore(), str(uuid.uuid4())
    selected = {'startSeconds':left,'endSeconds':right}
    initial = jobs.create_job(store,identity,source(262.757007),{'purpose':'실제 플레이','analysisRange':selected})
    observed = []
    def bounded_collect(store, original, start, end, configuration, heartbeat):
        observed.append({'start':start,'end':end,'analysisRange':configuration['analysisRange']})
        return collect(store,original,start,end,configuration,heartbeat)
    def recommend(store, plan, pack, start, end, heartbeat):
        heartbeat()
        duration = min(35,round(end-start,9))
        payload = {'candidates':[{'startSeconds':max(start,end-35),'durationSeconds':duration,
            'title':'시험 후보','reason':'시험 근거','evidenceIds':[pack['evidence'][0]['id']],'claimKind':'observable'}]}
        return validated_candidates(payload,pack['evidence'],plan['source'],identity,start,end,analysis_range=selected)
    complete = jobs.run_job(store,identity,collect=bounded_collect,recommend=recommend)
    result = jobs.read_result(store,identity,1)
    outputs.append({'initial':initial,'complete':complete,'result':result,'observed':observed,
        'rangeVersion':jobs.plan_for(store,identity)['configuration']['analysisRangeVersion']})
print(json.dumps(outputs,ensure_ascii=False))
`;
  const aiDirectory = resolve('..', 'ai-server');
  const run = spawnSync(process.env.RECOMMENDATION_CONTRACT_PYTHON!, ['-c', script], { encoding: 'utf8', timeout: 20_000,
    env: { ...process.env, PYTHONIOENCODING: 'utf-8', PYTHONPATH: [aiDirectory, resolve(aiDirectory, 'tests')].join(delimiter) } });
  assert.equal(run.status, 0, run.stderr);
  for (const value of JSON.parse(run.stdout)) {
    const job = recommendationJob(value.complete, value.complete.id, value.complete.source);
    recommendationJob(value.initial, job.id, job.source);
    const selected = job.input.analysisRange!;
    const result = recommendationResult(value.result, job, 1);
    assert.equal(job.state, 'completed');
    assert.equal(job.duration, 262.757007);
    assert.equal(job.processedSeconds, selected.endSeconds - selected.startSeconds);
    assert.equal(value.rangeVersion, 1);
    assert.deepEqual(value.observed, [{ start: selected.startSeconds, end: selected.endSeconds, analysisRange: selected }]);
    assert.deepEqual(job.scanRanges, [{ start: selected.startSeconds, end: selected.endSeconds }]);
    assert.deepEqual(job.analyzedRanges, job.scanRanges);
    assert.deepEqual(job.failedRanges, []);
    assert.equal(result.candidates.length, 1);
    assert.ok(result.candidates[0]!.startSeconds >= selected.startSeconds);
    assert.equal(result.candidates[0]!.endSeconds, selected.endSeconds);
  }
});

test('구간 지정 미지원 API는 등록·dispatch 전에 거부하고 전체 원본은 유지한다', { timeout: 15_000 }, async t => {
  const f = await fixture(t);
  f.rangeVersion(undefined);
  assert.deepEqual(await (await f.request('/config')).json(), { configured: true, reason: null, analysisRangeVersion: 0 });
  const response = await f.request('/jobs', 'POST', { ...defaults, analysisRange: { startSeconds: 150, endSeconds: 200 } });
  assert.equal(response.status, 503);
  assert.equal((await response.json()).code, 'RECOMMENDATION_RANGE_UNSUPPORTED');
  assert.equal(f.calls.filter(call => call.action === 'create' || call.action === 'dispatch').length, 0);
  assert.equal(f.db.prepare('SELECT COUNT(*) AS count FROM recommendation_jobs').get()!.count, 0);
  const whole = await f.request('/jobs', 'POST', defaults);
  assert.equal(whole.status, 202);
  assert.equal(Object.hasOwn((await whole.json()).job.input, 'analysisRange'), false);
});

test('잘못된 범위는 DB 등록·분석 서버 create보다 먼저 거부한다', { timeout: 15_000 }, async t => {
  const f = await fixture(t);
  for (const analysisRange of [null, {}, { startSeconds: 0, endSeconds: 0 }, { startSeconds: 150, endSeconds: 170 },
    { startSeconds: 200, endSeconds: 150 }, { startSeconds: -1, endSeconds: 50 }, { startSeconds: 590, endSeconds: 630 },
    { startSeconds: NaN, endSeconds: 200 }, { startSeconds: 150, endSeconds: Infinity }]) {
    assert.equal((await f.request('/jobs', 'POST', { ...defaults, analysisRange })).status, 422);
  }
  assert.equal(f.calls.length, 0, '유효하지 않은 구간은 설정 조회조차 필요하지 않습니다.');
  assert.equal(f.db.prepare('SELECT COUNT(*) AS count FROM recommendation_jobs').get()!.count, 0);
});

test('범위·요청 키를 고정하고 같은 활성 요청만 합류시킨다', { timeout: 15_000 }, async t => {
  const f = await fixture(t), idempotencyKey = randomUUID(), retryKey = randomUUID();
  const input = { ...defaults, analysisRange: { startSeconds: 150, endSeconds: 200 } };
  const first = await f.request('/jobs', 'POST', { ...input, idempotencyKey });
  assert.equal(first.status, 202);
  const { job } = await first.json();
  assert.equal(job.duration, 600);
  assert.equal(job.totalChunks, 1);
  assert.deepEqual(job.input.analysisRange, input.analysisRange);
  const joined = await f.request('/jobs', 'POST', { ...input, idempotencyKey: retryKey });
  assert.equal((await joined.json()).job.id, job.id);
  const changed = { ...defaults, analysisRange: { startSeconds: 350, endSeconds: 400 } };
  for (const key of [idempotencyKey, retryKey]) {
    const conflict = await f.request('/jobs', 'POST', { ...changed, idempotencyKey: key });
    assert.equal(conflict.status, 409);
    assert.equal((await conflict.json()).code, 'IDEMPOTENCY_CONFLICT');
  }
  const busy = await f.request('/jobs', 'POST', { ...changed, idempotencyKey: randomUUID() });
  assert.equal(busy.status, 409);
  assert.equal((await busy.json()).code, 'RECOMMENDATION_IN_PROGRESS');
  assert.equal(f.calls.filter(call => call.action === 'create').length, 1);
  f.complete(job.id);
  const completed = await (await f.request(`/jobs/${job.id}`)).json();
  assert.equal(completed.job.processedSeconds, 50);
  assert.deepEqual(completed.job.analyzedRanges, [{ start: 150, end: 200 }]);
  const separate = await f.request('/jobs', 'POST', { ...changed, idempotencyKey: randomUUID() });
  assert.equal(separate.status, 202);
  assert.notEqual((await separate.json()).job.id, job.id);
  assert.equal(f.calls.filter(call => call.action === 'create').length, 2);
});

test('지원 여부 확인 중 원본이 교체되면 구간 작업을 등록하지 않는다', { timeout: 15_000 }, async t => {
  const f = await fixture(t);
  f.after(action => { if (action === 'config') f.replaceSource(); });
  const response = await f.request('/jobs', 'POST', { ...defaults, analysisRange: { startSeconds: 150, endSeconds: 200 } });
  assert.equal(response.status, 409);
  assert.equal(f.calls.filter(call => call.action === 'create' || call.action === 'dispatch').length, 0);
  assert.equal(f.db.prepare('SELECT COUNT(*) AS count FROM recommendation_jobs').get()!.count, 0);
});

test('범위를 무시한 서비스 응답은 실행기로 dispatch하지 않는다', { timeout: 15_000 }, async t => {
  const f = await fixture(t);
  f.after((action, input) => {
    if (action === 'create') {
      const job = f.jobs.get(input.jobId);
      delete job.input.analysisRange;
      job.totalChunks = 2;
    }
  });
  const response = await f.request('/jobs', 'POST', { ...defaults, analysisRange: { startSeconds: 150, endSeconds: 200 } });
  assert.equal(response.status, 502);
  assert.equal(f.calls.filter(call => call.action === 'dispatch').length, 0);
});

test('구간 재개도 지원 게이트를 통과해야 하며 외부 근거를 게시하지 않는다', { timeout: 15_000 }, async t => {
  const f = await fixture(t), input = { ...defaults, analysisRange: { startSeconds: 150, endSeconds: 200 } };
  const { job } = await (await f.request('/jobs', 'POST', input)).json();
  await f.request(`/jobs/${job.id}/cancel`, 'POST', {});
  f.rangeVersion(0);
  assert.equal((await f.request(`/jobs/${job.id}/resume`, 'POST', {})).status, 503);
  assert.equal(f.calls.filter(call => call.action === 'resume').length, 0);
  f.rangeVersion(1);
  assert.equal((await f.request(`/jobs/${job.id}/resume`, 'POST', {})).status, 202);
  f.complete(job.id);
  f.mutateResult(value => ({ ...value, candidates: [{ ...value.candidates[0], evidence: [{
    ...value.candidates[0].evidence[0], start: 149,
  }] }] }));
  assert.equal((await f.request(`/jobs/${job.id}/result`)).status, 502);
  assert.equal(f.db.prepare('SELECT COUNT(*) AS count FROM recommendation_manifests').get()!.count, 0);
});

test('구간 후보의 원본 시각·근거·편집을 서버 저장 후 복원한다', { timeout: 15_000 }, async t => {
  const f = await fixture(t), input = { ...defaults, analysisRange: { startSeconds: 150, endSeconds: 200 } };
  const { job } = await (await f.request('/jobs', 'POST', input)).json();
  f.complete(job.id);
  const response = await f.request(`/jobs/${job.id}/result?version=1`);
  assert.equal(response.status, 200);
  const result = await response.json(), candidate = result.candidates[0];
  assert.equal(candidate.startSeconds, 150);
  assert.equal(candidate.endSeconds, 195);
  const mapped = { id: candidate.id, title: candidate.title, summary: candidate.summary, reason: candidate.reason,
    start: candidate.startSeconds, end: candidate.endSeconds, score: null, evidenceKind: 'scene',
    evidenceIds: candidate.evidence.map((item: any) => item.id), evidence: candidate.evidence, warnings: candidate.warnings,
    recommendationRef: { jobId: job.id, resultVersion: result.resultVersion, candidateId: candidate.id, inputHash: result.inputHash,
      sourceUploadId: job.source.uploadId, sourceSha256: result.sourceSha256 } };
  const generated = addProjectClip(f.project as any, randomUUID(), mapped as any);
  const saved = await f.api('/api/workspace/projects', 'PUT', { ownerId: f.owner, changes: [{ project: generated, revision: 0 }], deletes: [] });
  assert.equal(saved.status, 200);
  const restored = (await (await f.api('/api/workspace')).json()).projects[0].clips[0];
  assert.equal(restored.edit.start, 150);
  assert.equal(restored.edit.end, 195);
  assert.deepEqual(restored.recommendationCandidate, generated.clips![0]!.recommendationCandidate);
  assert.deepEqual(restored.recommendationRef, generated.clips![0]!.recommendationRef);
});
