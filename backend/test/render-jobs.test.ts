import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { createServer } from 'node:http';
import { test, type TestContext } from 'node:test';
import { openDatabase } from '../src/database.js';
import { createApp } from '../src/server.js';
import { revision } from '../src/analysis.js';

const config = { protocol: 'mp4-v1', enabled: true, mode: 'cloud', maxClipSeconds: 60, maxOutputBytes: 134217728, processingTimeoutSeconds: 120, totalTimeoutSeconds: 180,
  layouts: ['full', 'speaker'], renderJobVersion: 1 };
const OUTPUT = Buffer.alloc(4096, 9);

type Remote = { state: string; stage: string; progress: number; error: { code: string; message: string } | null; outputBytes: number | null; request: any; kind: string; discarded?: boolean };

/** 출력 서버의 작업 API를 흉내 낸다: 상태는 테스트가 직접 바꾼다. */
async function fixture(t: TestContext) {
  const db = openDatabase(':memory:');
  const jobs = new Map<string, Remote>();
  const settings: { config: unknown; createFailure?: { status: number; detail: unknown }; calls: string[] } = { config, calls: [] };
  const upstream = createServer(async (req, res) => {
    if (req.headers.authorization !== 'Bearer ' + 'q'.repeat(32)) { res.writeHead(401).end(); return; }
    settings.calls.push(req.url!);
    const json = (status: number, value: unknown) => { res.writeHead(status, { 'Content-Type': 'application/json' }).end(JSON.stringify(value)); };
    if (req.url === '/api/media/config') { json(200, settings.config); return; }
    let text = ''; for await (const chunk of req) text += chunk;
    const body = text ? JSON.parse(text) : {};
    const view = (id: string) => { const job = jobs.get(id)!; return { jobId: id, kind: job.kind, state: job.state, stage: job.stage, progress: job.progress, error: job.error,
      outputBytes: job.outputBytes, createdAt: 'x', updatedAt: 'x' }; };
    if (req.url === '/api/media/render-jobs') {
      if (settings.createFailure) { json(settings.createFailure.status, { detail: settings.createFailure.detail }); return; }
      if (!jobs.has(body.jobId)) jobs.set(body.jobId, { state: 'queued', stage: 'queued', progress: 0, error: null, outputBytes: null, request: body.request, kind: body.kind });
      json(200, view(body.jobId)); return;
    }
    const job = jobs.get(body.jobId);
    if (!job) { json(404, { detail: { code: 'RENDER_JOB_NOT_FOUND', message: '출력 작업을 찾을 수 없습니다.' } }); return; }
    if (req.url === '/api/media/render-jobs/status') { json(200, view(body.jobId)); return; }
    if (req.url === '/api/media/render-jobs/cancel') { Object.assign(job, { state: 'cancelled', stage: 'cancelled' }); json(200, view(body.jobId)); return; }
    if (req.url === '/api/media/render-jobs/discard') { job.discarded = true; json(200, { jobId: body.jobId, discarded: true }); return; }
    if (req.url === '/api/media/render-jobs/output') {
      if (job.state !== 'completed' || job.discarded) { json(409, { detail: { code: 'RENDER_OUTPUT_UNAVAILABLE', message: '완료된 출력 영상이 없습니다.' } }); return; }
      res.writeHead(200, { 'Content-Type': 'video/mp4', 'X-Horubak-Render-Protocol': 'mp4-v1', 'X-Horubak-Render-Bytes': String(OUTPUT.length) }).end(OUTPUT); return;
    }
    res.writeHead(500).end('unexpected');
  });
  upstream.listen(0, '127.0.0.1'); await once(upstream, 'listening');
  const address = upstream.address(); assert.ok(address && typeof address !== 'string');
  const app = await createApp(db, { origin: 'http://127.0.0.1:5173', secureCookies: false, rateLimit: 300,
    analysis: { baseUrl: 'http://127.0.0.1:' + address.port, serviceToken: 'q'.repeat(32), fullTrackingEnabled: true } });
  const server = createServer(app); server.listen(0, '127.0.0.1'); await once(server, 'listening');
  const publicAddress = server.address(); assert.ok(publicAddress && typeof publicAddress !== 'string');
  const base = 'http://127.0.0.1:' + publicAddress.port;
  t.after(async () => { server.closeAllConnections(); upstream.closeAllConnections();
    await Promise.all([new Promise<void>(done => server.close(() => done())), new Promise<void>(done => upstream.close(() => done()))]); db.close(); });
  const csrf = await fetch(base + '/api/auth/csrf');
  const signup = await fetch(base + '/api/auth/username/signup', { method: 'POST', headers: {
    Origin: 'http://127.0.0.1:5173', Cookie: csrf.headers.getSetCookie()[0]!.split(';')[0]!, 'X-CSRF-Token': (await csrf.json()).csrfToken, 'Content-Type': 'application/json',
  }, body: JSON.stringify({ email: randomUUID() + '@example.invalid', username: 'jobowner', name: 'QA', password: randomUUID().replaceAll('-', '').slice(0, 12) }) });
  assert.equal(signup.status, 201);
  const { user, csrfToken } = await signup.json();
  const headers = { Origin: 'http://127.0.0.1:5173', Cookie: signup.headers.getSetCookie()[0]!.split(';')[0]!, 'X-CSRF-Token': csrfToken, 'Content-Type': 'application/json' };
  const id = randomUUID(), uploadId = randomUUID(), clipId = randomUUID();
  const edit: any = { candidateId: 'manual', start: 10, end: 40, subtitle: '수동 문구', subtitleSize: 26, subtitleColor: '#ffffff', subtitleVisible: false, subtitleHighlightKeywords: [],
    subtitleHighlightColor: '#ffe18b', subtitleBold: true, subtitlePosition: 'bottom', cropX: 50, cropY: 50, scale: 1, contextApplied: false, layout: 'full', aspectRatio: '9:16' };
  const project: any = { id, source: 'file', sourceName: 'qa.mp4', duration: 120, fileSize: 1024, clips: [{ id: clipId, title: 'QA', edit }] };
  const source = { uploadId, filename: 'qa.mp4', size: 1024, duration: 120, width: 1920, height: 1080, objectKey: `originals/${user.id}/${id}/${uploadId}`, generation: '123', checksum: 'crc32-12345678' };
  db.prepare('INSERT INTO projects(owner_id,id,document) VALUES(?,?,?)').run(user.id, id, JSON.stringify(project));
  const now = new Date().toISOString();
  db.prepare('INSERT INTO project_source_uploads(owner_id,project_id,upload_id,source_revision,filename,size,content_type,session_json,source_json,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?,?,?,?)')
    .run(user.id, id, uploadId, revision(project), 'qa.mp4', 1024, 'video/mp4', '{}', JSON.stringify(source), now, now);
  const input = { kind: 'single', clipId, sourceUploadId: uploadId, sourceGeneration: '123', edit };
  const jobsUrl = base + '/api/projects/' + id + '/render-jobs';
  return { db, base, headers, settings, jobs, input, project, user, jobsUrl,
    save: () => db.prepare('UPDATE projects SET document=? WHERE owner_id=? AND id=?').run(JSON.stringify(project), user.id, id),
    create: (body: unknown = input) => fetch(jobsUrl, { method: 'POST', headers, body: JSON.stringify(body) }),
    status: async (jobId: string) => (await (await fetch(jobsUrl + '/' + jobId, { headers })).json()).job,
    results: async () => (await (await fetch(base + '/api/projects/' + id + '/render-results', { headers })).json()).results as any[] };
}

test('a background render is created once, reports progress, and records a downloadable result', async t => {
  const f = await fixture(t);
  const created = await f.create();
  assert.equal(created.status, 202);
  const { job, reused } = await created.json();
  assert.equal(reused, false); assert.equal(job.state, 'queued'); assert.equal(job.downloadUrl, null);
  const remote = f.jobs.get(job.id)!;
  assert.equal(remote.kind, 'single'); assert.equal(remote.request.clipId, f.input.clipId); assert.equal(remote.request.edit.layout, 'full');

  // 같은 입력은 진행 중인 작업을 다시 쓴다(중복 출력 방지).
  const again = await (await f.create()).json();
  assert.equal(again.reused, true); assert.equal(again.job.id, job.id); assert.equal(f.jobs.size, 1);

  Object.assign(remote, { state: 'running', stage: 'encoding', progress: 0.4 });
  const running = await f.status(job.id);
  assert.equal(running.stage, 'encoding'); assert.equal(running.progress, 0.4);

  // 편집이 바뀌어도 요청 시점의 작업은 계속된다.
  f.input.edit.subtitleSize = 30; f.save();
  Object.assign(remote, { state: 'completed', stage: 'completed', progress: 1, outputBytes: OUTPUT.length });
  const done = await f.status(job.id);
  assert.equal(done.state, 'completed'); assert.ok(done.resultId); assert.match(done.downloadUrl, /render-results\/.+\/download$/);
  const results = await f.results();
  assert.equal(results.length, 1); assert.equal(results[0].status, 'completed'); assert.equal(results[0].downloadUrl, done.downloadUrl);
  assert.ok(results[0].versionId, 'a completed job keeps the request-time document as a render version');
  // 상태를 여러 번 조회해도 결과는 한 번만 기록된다.
  await f.status(job.id);
  assert.equal((await f.results()).length, 1);

  const download = await fetch(f.base + done.downloadUrl, { headers: f.headers });
  assert.equal(download.status, 200); assert.equal(download.headers.get('content-type'), 'video/mp4');
  assert.match(String(download.headers.get('content-disposition')), /attachment/);
  assert.deepEqual(Buffer.from(await download.arrayBuffer()), OUTPUT);

  // 바뀐 편집은 새 작업이 되고, 끝난 같은 입력은 결과를 다시 쓴다.
  const changed = await (await f.create()).json();
  assert.equal(changed.reused, false); assert.notEqual(changed.job.id, job.id);
  f.input.edit.subtitleSize = 26; f.save();
  const same = await (await f.create()).json();
  assert.equal(same.reused, true); assert.equal(same.job.id, job.id); assert.equal(same.job.state, 'completed');
});

test('a failed render keeps its cause in the job and in the render history', async t => {
  const f = await fixture(t);
  const { job } = await (await f.create()).json();
  Object.assign(f.jobs.get(job.id)!, { state: 'failed', stage: 'failed', error: { code: 'SOURCE_NOT_FOUND', message: '원본 영상을 찾을 수 없습니다.' } });
  const failed = await f.status(job.id);
  assert.equal(failed.state, 'failed'); assert.deepEqual(failed.error, { code: 'SOURCE_NOT_FOUND', message: '원본 영상을 찾을 수 없습니다.' });
  assert.equal(failed.downloadUrl, null);
  const [result] = await f.results();
  assert.equal(result.status, 'failed'); assert.equal(result.errorMessage, '원본 영상을 찾을 수 없습니다.'); assert.equal(result.downloadUrl, null);
  // 실패한 작업은 다시 요청하면 새로 만든다.
  assert.equal((await (await f.create()).json()).reused, false);
});

test('creation failures from the media server are returned with their reason and recorded', async t => {
  const f = await fixture(t);
  f.settings.createFailure = { status: 503, detail: { code: 'RENDER_QUEUE_FULL', message: '출력 대기열이 가득 찼습니다. 잠시 후 다시 시도해 주세요.' } };
  const response = await f.create();
  assert.equal(response.status, 503);
  assert.deepEqual(await response.json().then(body => [body.code, body.message]), ['RENDER_QUEUE_FULL', '출력 대기열이 가득 찼습니다. 잠시 후 다시 시도해 주세요.']);
  const [result] = await f.results();
  assert.equal(result.status, 'failed'); assert.match(result.errorMessage, /대기열/);
});

test('a renderer without background jobs is rejected with how to fix it, before any job exists', async t => {
  const f = await fixture(t);
  const { renderJobVersion: _version, ...old } = config;
  f.settings.config = old;
  const response = await f.create();
  assert.equal(response.status, 422);
  const body = await response.json();
  assert.equal(body.code, 'UNSUPPORTED_RENDER_CAPABILITY'); assert.match(body.message, /AI 서버를 업데이트/);
  assert.equal(f.jobs.size, 0);
  assert.equal(Number(f.db.prepare('SELECT count(*) AS count FROM render_jobs').get()!.count), 0);
});

test('cancel stops an active job and a lost media-server job becomes a visible failure', async t => {
  const f = await fixture(t);
  const { job } = await (await f.create()).json();
  const cancel = await fetch(f.jobsUrl + '/' + job.id + '/cancel', { method: 'POST', headers: f.headers });
  assert.equal(cancel.status, 200); assert.equal((await cancel.json()).job.state, 'cancelled');
  assert.equal((await f.results()).length, 0, 'a cancelled job is not an output failure');

  f.input.edit.subtitleSize = 28; f.save();
  const second = (await (await f.create()).json()).job;
  f.jobs.delete(second.id);
  const lost = await f.status(second.id);
  assert.equal(lost.state, 'failed'); assert.equal(lost.error.code, 'RENDER_JOB_NOT_FOUND'); assert.match(lost.error.message, /다시 출력/);
});

test('only the latest three outputs per clip stay on the media server', async t => {
  const f = await fixture(t);
  const ids: string[] = [];
  for (const size of [20, 21, 22, 23]) {
    f.input.edit.subtitleSize = size; f.save();
    const { job } = await (await f.create()).json();
    Object.assign(f.jobs.get(job.id)!, { state: 'completed', stage: 'completed', progress: 1, outputBytes: OUTPUT.length });
    await f.status(job.id);
    ids.push(job.id);
  }
  assert.equal(f.jobs.get(ids[0]!)!.discarded, true);
  assert.deepEqual(ids.slice(1).map(id => f.jobs.get(id)!.discarded ?? false), [false, false, false]);
  const results = await f.results();
  assert.equal(results.length, 4);
  assert.equal(results.filter(item => item.downloadUrl).length, 3, 'the discarded output stays in history without a download link');
  const list = await (await fetch(f.jobsUrl, { headers: f.headers })).json();
  assert.equal(list.jobs.length, 4);
  assert.equal(list.jobs.find((item: any) => item.id === ids[0]).downloadUrl, null);
});

test('render jobs are private to their owner', async t => {
  const f = await fixture(t);
  const { job } = await (await f.create()).json();
  const anonymous = await fetch(f.jobsUrl + '/' + job.id);
  assert.equal(anonymous.status, 401);
  const csrfless = await fetch(f.jobsUrl, { method: 'POST', headers: { ...f.headers, 'X-CSRF-Token': 'wrong' }, body: JSON.stringify(f.input) });
  assert.equal(csrfless.status, 403);
  const missing = await fetch(f.jobsUrl + '/' + randomUUID(), { headers: f.headers });
  assert.equal(missing.status, 404); assert.equal((await missing.json()).code, 'RENDER_JOB_NOT_FOUND');
});
