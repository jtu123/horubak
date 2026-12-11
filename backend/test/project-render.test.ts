import assert from 'node:assert/strict';
import express from 'express';
import { randomUUID } from 'node:crypto';
import { createServer } from 'node:http';
import { mkdtemp, readFile, readdir, rm, truncate, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { test, type TestContext } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { openDatabase } from '../src/database.js';
import { createApp } from '../src/server.js';
import { mountProjectSources, runSourceRender, type SourceRenderOptions } from '../src/project-sources.js';

async function fixture(t: TestContext, options: SourceRenderOptions = {}, hiddenAncestor = false) {
  const parent = await mkdtemp(join(tmpdir(), 'horubak-render-test-'));
  const directory = hiddenAncestor ? join(parent, '.cache', 'originals') : parent;
  const db = openDatabase(':memory:');
  const origin = 'http://127.0.0.1:5173';
  const calls: Array<{ args: string[]; cwd: string; captions: string }> = [];
  const app = await createApp(db, { origin, secureCookies: false, mountSources: mountProjectSources(db, directory, {
    run: async (args, settings) => { const captions = await readFile(join(settings.cwd, 'captions.ass'), 'utf8').catch(() => ''); calls.push({ args, cwd: settings.cwd, captions }); await writeFile(join(settings.cwd, 'output.mp4'), 'synthetic-mp4'); },
    ...options,
  }), renderDirectory: directory });
  const server = createServer(app);
  await new Promise<void>(done => server.listen(0, '127.0.0.1', done));
  t.after(async () => {
    server.closeAllConnections();
    await new Promise<void>(done => server.close(() => done()));
    db.close();
    assert.equal(dirname(resolve(parent)), resolve(tmpdir()));
    await rm(parent, { recursive: true, force: true });
  });
  const address = server.address(); assert.ok(address && typeof address !== 'string');
  const base = 'http://127.0.0.1:' + address.port;
  const csrfResponse = await fetch(base + '/api/auth/csrf');
  const signup = await fetch(base + '/api/auth/username/signup', { method: 'POST',
    headers: { Origin: origin, Cookie: csrfResponse.headers.getSetCookie()[0].split(';')[0], 'X-CSRF-Token': (await csrfResponse.json()).csrfToken, 'Content-Type': 'application/json' },
    body: JSON.stringify({ email: 'render@example.com', username: 'rendowner', name: '렌더 테스트', password: randomUUID().replaceAll('-', '').slice(0, 12) }),
  });
  assert.equal(signup.status, 201);
  const { user, csrfToken } = await signup.json();
  const headers = { Origin: origin, Cookie: signup.headers.getSetCookie()[0].split(';')[0], 'X-CSRF-Token': csrfToken, 'Content-Type': 'application/json' };
  const id = randomUUID(); const filename = randomUUID() + '.mp4';
  db.prepare('INSERT INTO projects(owner_id,id,document) VALUES(?,?,?)').run(user.id, id, JSON.stringify({ id, duration: 120 }));
  db.prepare('INSERT INTO project_sources(owner_id,project_id,filename) VALUES(?,?,?)').run(user.id, id, filename);
  await writeFile(join(directory, 'files', filename), 'synthetic-original');
  const url = base + '/api/projects/' + id + '/render';
  const input = { startSeconds: 10, endSeconds: 40, aspectRatio: '9:16', layout: 'full', cropX: 50, cropY: 50, scale: 1, subtitleVisible: false, subtitleSrt: '1\n00:00:00,000 --> 00:00:01,000\n안녕\n' };
  return { directory, calls, headers, url, db, id, user, origin, base, configUrl: base + '/api/media/config', input, send: (body: unknown, signal?: AbortSignal) => fetch(url, { method: 'POST', headers, body: JSON.stringify(body), signal }) };
}

async function eventually(check: () => Promise<boolean>) {
  for (let count = 0; count < 100; count++) { if (await check()) return; await delay(20); }
  assert.fail('Expected condition was not reached');
}

test('렌더는 인증·CSRF와 원본 범위·지원 편집값을 실행 전에 검증한다', async t => {
  const f = await fixture(t);
  assert.equal((await fetch(f.url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' })).status, 401);
  assert.equal((await fetch(f.url, { method: 'POST', headers: { ...f.headers, 'X-CSRF-Token': '' }, body: JSON.stringify(f.input) })).status, 403);
  for (const update of [{ endSeconds: 121, startSeconds: 110 }, { startSeconds: '10' }, { cropX: -1 }, { scale: 2.1 }, { layout: 'split' }, { aspectRatio: 'bad' }, { aspectRatio: ['16:9'] }, { layout: ['full'] }, { subtitlePosition: ['top'] }, { subtitleVisible: true, subtitleHighlightKeywords: ['안녕'] }]) {
    assert.equal((await f.send({ ...f.input, ...update })).status, 400, JSON.stringify(update));
  }
  assert.equal(f.calls.length, 0);
});

test('숨김 상위 폴더의 렌더 결과도 고정 파일로 내려받고 임시 파일을 정리한다', async t => {
  const f = await fixture(t, {}, true);
  const response = await f.send(f.input);
  assert.equal(response.status, 200);
  assert.match(response.headers.get('content-type') ?? '', /^video\/mp4/);
  assert.match(response.headers.get('content-disposition') ?? '', /^attachment;/);
  assert.equal(await response.text(), 'synthetic-mp4');
  assert.equal(f.calls.length, 1);
  await eventually(async () => (await readdir(join(f.directory, 'rendered'))).length === 0);
});

test('로컬 렌더 capability는 로그인한 사용자에게만 기존 모드를 안내한다', async t => {
  const f = await fixture(t);
  assert.equal((await fetch(f.configUrl)).status, 401);
  const response = await fetch(f.configUrl, { headers: { Cookie: f.headers.Cookie } });
  assert.equal(response.status, 200);
  assert.equal(response.headers.get('cache-control'), 'no-store');
  assert.deepEqual(await response.json(), {
    protocol: 'mp4-v1', enabled: true, mode: 'local', maxClipSeconds: 60,
    maxOutputBytes: 134217728, processingTimeoutSeconds: 120, totalTimeoutSeconds: 180,
    layouts: ['full', 'speaker'],
  });
  assert.equal(f.calls.length, 0);
});

test('로컬 렌더는 decimal 구간 한계를 정확히 검사하고 기존 1초 계약을 유지한다', async t => {
  const f = await fixture(t);
  for (const [startSeconds, endSeconds] of [[14.001, 15.001], [14.001, 44.001], [14.001, 74.001]]) {
    const response = await f.send({ ...f.input, startSeconds, endSeconds });
    assert.equal(response.status, 200);
    await response.arrayBuffer();
    await eventually(async () => (await readdir(join(f.directory, 'rendered'))).length === 0);
  }
  for (const [startSeconds, endSeconds] of [[14.001, 15.00099999999999], [14.001, 74.00100000000002], [90, 120.00000000000001]]) {
    assert.equal((await f.send({ ...f.input, startSeconds, endSeconds })).status, 400);
  }
  assert.equal(f.calls.length, 3);
});

test('다운로드 헤더 전 deadline은 504로 끝나고 늦은 파일 전송이 성공하지 않는다', async t => {
  const original = express.response.download;
  const delayed: Array<Promise<void>> = [];
  express.response.download = function (...args: Parameters<typeof original>) {
    delayed.push(new Promise<void>(resolve => setTimeout(() => { original.apply(this, args); resolve(); }, 80)));
    return this;
  } as typeof original;
  t.after(async () => { express.response.download = original; await Promise.all(delayed); });
  const f = await fixture(t, { timeoutMs: 30 });
  const response = await f.send(f.input);
  assert.equal(response.status, 504);
  assert.equal((await response.json()).code, 'RENDER_TIMEOUT');
  await eventually(async () => (await readdir(join(f.directory, 'rendered'))).length === 0);
  await Promise.all(delayed);
  express.response.download = original;
  const recovered = await f.send(f.input);
  assert.equal(recovered.status, 200);
  await recovered.arrayBuffer();
});

test('자막 OFF는 SRT가 있어도 번인하지 않고 원본 전체 레이아웃을 유지한다', async t => {
  const f = await fixture(t);
  const response = await f.send(f.input); assert.equal(response.status, 200);
  assert.equal(await response.text(), 'synthetic-mp4');
  const filter = f.calls[0].args[f.calls[0].args.indexOf('-vf') + 1];
  assert.match(filter, /force_original_aspect_ratio=decrease/); assert.match(filter, /pad=1080:1920/);
  assert.doesNotMatch(filter, /subtitles/);
  await eventually(async () => (await readdir(join(f.directory, 'rendered'))).length === 0);
});

test('자막 기본 스타일과 중앙 채움은 안전한 FFmpeg 필터에 반영한다', async t => {
  const f = await fixture(t);
  const response = await f.send({ ...f.input, layout: 'speaker', subtitleVisible: true, subtitleSize: 30, subtitleColor: '#12ab34', subtitleBold: true, subtitlePosition: 'top', subtitleHighlightKeywords: [] });
  assert.equal(response.status, 200); await response.arrayBuffer();
  const filter = f.calls[0].args[f.calls[0].args.indexOf('-vf') + 1];
  assert.match(filter, /force_original_aspect_ratio=increase/); assert.match(filter, /crop=1080:1920/);
  assert.match(filter, /subtitles=filename=captions\.ass/);
  assert.match(f.calls[0].captions, /Style: Default,Noto Sans CJK KR,30,&H0034ab12,[^,]+,[^,]+,[^,]+,-1,0,0,0,100,100,0,0,1,1,0,8,/);
  assert.match(f.calls[0].captions, /\\an8\\pos\(\d+,40\)/);
  await eventually(async () => (await readdir(join(f.directory, 'rendered'))).length === 0);
});

for (const invalid of ['empty', 'oversized'] as const) test(`로컬 렌더는 빈 결과와 128MiB 초과 파일을 거부한다: ${invalid}`, async t => {
  let valid = false;
  const f = await fixture(t, { run: async (_args, settings) => {
    const path = join(settings.cwd, 'output.mp4');
    await writeFile(path, valid ? 'synthetic-mp4' : '');
    if (!valid && invalid === 'oversized') await truncate(path, 128 * 1024 * 1024 + 1);
  } });
  const response = await f.send(f.input);
  assert.equal(response.status, invalid === 'empty' ? 502 : 413);
  assert.equal((await response.json()).code, invalid === 'empty' ? 'RENDER_OUTPUT_INVALID' : 'RENDER_OUTPUT_TOO_LARGE');
  assert.doesNotMatch(response.headers.get('content-type') ?? '', /video\/mp4/);
  await eventually(async () => (await readdir(join(f.directory, 'rendered'))).length === 0);
  valid = true;
  const recovered = await f.send(f.input);
  assert.equal(recovered.status, 200);
  assert.equal(await recovered.text(), 'synthetic-mp4');
  // Response completion can precede the handler's asynchronous cleanup on Windows.
  await eventually(async () => (await readdir(join(f.directory, 'rendered'))).length === 0);
});

test('실패한 렌더는 부분 MP4와 자막을 모두 정리하고 다음 요청을 허용한다', async t => {
  let fail = true;
  const f = await fixture(t, { run: async (_args, settings) => {
    await writeFile(join(settings.cwd, 'output.mp4'), 'partial');
    if (fail) throw new Error('Synthetic encoder failure');
  } });
  assert.equal((await f.send({ ...f.input, subtitleVisible: true })).status, 500);
  await eventually(async () => (await readdir(join(f.directory, 'rendered'))).length === 0);
  fail = false;
  const response = await f.send(f.input); assert.equal(response.status, 200); await response.arrayBuffer();
  await eventually(async () => (await readdir(join(f.directory, 'rendered'))).length === 0);
});

test('렌더는 동시 실행을 제한하고 클라이언트 취소 후 작업과 파일을 회수한다', async t => {
  let entered!: () => void; const started = new Promise<void>(done => { entered = done; });
  let aborted = false;
  const f = await fixture(t, { run: async (_args, settings) => {
    entered();
    await new Promise<void>((_done, fail) => settings.signal.addEventListener('abort', () => { aborted = true; fail(settings.signal.reason); }, { once: true }));
  } });
  const abort = new AbortController();
  const first = f.send(f.input, abort.signal); const rejected = assert.rejects(first);
  await started;
  assert.equal((await f.send(f.input)).status, 503);
  abort.abort(); await rejected;
  await eventually(async () => aborted && (await readdir(join(f.directory, 'rendered'))).length === 0);
});

test('렌더 시간 제한은 실행을 취소하고 임시 디렉터리를 정리한다', async t => {
  let aborted = false;
  const f = await fixture(t, { timeoutMs: 30, run: async (_args, settings) => {
    await writeFile(join(settings.cwd, 'output.mp4'), 'partial');
    await new Promise<void>((_done, fail) => settings.signal.addEventListener('abort', () => { aborted = true; fail(settings.signal.reason); }, { once: true }));
  } });
  const response = await f.send(f.input); assert.equal(response.status, 504);
  assert.equal((await response.json()).code, 'RENDER_TIMEOUT'); assert.equal(aborted, true);
  await eventually(async () => (await readdir(join(f.directory, 'rendered'))).length === 0);
});

test('프로세스 실행기는 취소·시간 제한에서 실제 자식 종료까지 기다린다', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'horubak-render-process-'));
  t.after(async () => { assert.equal(dirname(resolve(directory)), resolve(tmpdir())); await rm(directory, { recursive: true, force: true }); });
  for (const mode of ['abort', 'timeout']) {
    const marker = join(directory, mode + '.pid'); const abort = new AbortController();
    const operation = runSourceRender(process.execPath, ['-e', 'require("node:fs").writeFileSync(process.argv[1],String(process.pid)); setInterval(()=>{},1000)', marker], { cwd: directory, signal: abort.signal, timeoutMs: 2000 });
    const rejected = assert.rejects(operation);
    let pid = 0;
    await eventually(async () => { try { pid = Number(await readFile(marker, 'utf8')); return pid > 0; } catch { return false; } });
    if (mode === 'abort') abort.abort();
    await rejected;
    assert.throws(() => process.kill(pid, 0), (error: NodeJS.ErrnoException) => error.code === 'ESRCH');
  }
});

test('로컬 구형 출력은 자동 구도 요청을 정적 크롭으로 출력하지 않는다',async t=>{
  const f=await fixture(t);
  const response=await f.send({...f.input,autoCrop:{version:1,jobId:randomUUID()}});
  assert.equal(response.status,400); assert.equal((await response.json()).code,'UNSUPPORTED_RENDER_EDIT'); assert.equal(f.calls.length,0);
});

test('local crop and output history preserve the saved clip, MP4 and project version', async t => {
  const f = await fixture(t, {}, true);
  const clipId = randomUUID(), date = new Date().toISOString();
  const edit = { candidateId: 'manual', start: 10, end: 40, aspectRatio: '9:16', layout: 'speaker', cropX: 0, cropY: 65, scale: 1.35,
    subtitle: '안녕', subtitleVisible: true, subtitleSize: 30, subtitleColor: '#12ab34', subtitlePosition: 'top', subtitleBold: true };
  const project = { id: f.id, title: 'history fixture', status: 'ready', genre: 'general', source: 'file', sourceName: 'clip.mp4',
    sourceUploaded: true, duration: 120, createdAt: date, updatedAt: date, favorite: false, progress: 100, clips: [{ id: clipId, title: '저장 원본', edit, createdAt: date, updatedAt: date }] };
  f.db.prepare('UPDATE projects SET document=? WHERE owner_id=? AND id=?').run(JSON.stringify(project), f.user.id, f.id);
  const input = { ...f.input, clipId, workspaceVersion: 0, layout: edit.layout, cropX: edit.cropX, cropY: edit.cropY, scale: edit.scale,
    subtitleVisible: true, subtitleSize: edit.subtitleSize, subtitleColor: edit.subtitleColor, subtitlePosition: edit.subtitlePosition, subtitleBold: edit.subtitleBold };
  assert.equal((await f.send({ ...input, workspaceVersion: 1 })).status, 409);
  assert.equal((await f.send({ ...input, cropX: 10 })).status, 409);
  const output = await f.send(input);
  assert.equal(output.status, 200); assert.equal(await output.text(), 'synthetic-mp4');
  const filter = f.calls[0].args[f.calls[0].args.indexOf('-vf') + 1];
  assert.match(filter, /crop=1080:1920:\(iw-ow\)\*0:\(ih-oh\)\*0.65/);
  assert.match(f.calls[0].captions, /\\an8\\pos\(\d+,40\)/);
  const projectBase = f.url.slice(0, -'/render'.length);
  const read = (url: string) => fetch(url, { headers: f.headers });
  const results = (await (await read(projectBase + '/render-results')).json()).results;
  assert.equal(results.length, 1); assert.equal(results[0].clipId, clipId);
  const fileUrl = f.base + results[0].downloadUrl;
  assert.equal((await fetch(fileUrl)).status, 401);
  const redownload = await read(fileUrl);
  assert.equal(redownload.status, 200); assert.equal(await redownload.text(), 'synthetic-mp4');
  const versions = (await (await read(projectBase + '/versions')).json()).versions;
  assert.equal(versions.length, 1); assert.equal(versions[0].id, results[0].versionId);
  const post = (path: string, body: object, headers = f.headers) => fetch(projectBase + path, { method: 'POST', headers, body: JSON.stringify(body) });
  const snapshot = await post('/versions', { version: 0, label: '수동 버전' });
  assert.equal(snapshot.status, 201); assert.equal((await snapshot.json()).version.versionNumber, 2);
  const restorePath = '/versions/' + versions[0].id + '/restore';
  assert.equal((await post(restorePath, { version: 1 })).status, 409);
  assert.equal((await post(restorePath, { version: 0 }, { ...f.headers, 'X-CSRF-Token': 'invalid' })).status, 403);
  f.db.prepare('UPDATE projects SET document=? WHERE owner_id=? AND id=?').run(JSON.stringify({ ...project, title: '편집 후' }), f.user.id, f.id);
  const restore = await post(restorePath, { version: 0 });
  assert.equal(restore.status, 200);
  assert.equal((await restore.json()).project.title, project.title);
  assert.equal((await post(restorePath, { version: 0 })).status, 409);
  assert.equal((await read(projectBase + '/render-metrics')).status, 200);
  await eventually(async () => (await readdir(join(f.directory, 'rendered'))).length === 0);
});
