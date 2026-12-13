import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { createServer, type ServerResponse } from 'node:http';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { mountProjectSources } from '../src/project-sources.js';
import { join } from 'node:path';
import { test, type TestContext } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { openDatabase } from '../src/database.js';
import { createApp, type ServerOptions } from '../src/server.js';
import { revision } from '../src/analysis.js';
import { assemblyCapability, checkedMediaConfig, renderEdit } from '../src/media-render-contract.js';
import { captionsForClip, decimalDifference } from '../src/render-transcript.js';

const config = { protocol: 'mp4-v1', enabled: true, mode: 'cloud', maxClipSeconds: 60, maxOutputBytes: 134217728, processingTimeoutSeconds: 120, totalTimeoutSeconds: 180, layouts: ['full', 'speaker'] };

test('decimal 30/60 second clips remain valid without admitting out-of-source endpoints', () => {
  for (const end of [44.001, 74.001]) assert.equal(renderEdit({ start: 14.001, end }, 120).endSeconds, end);
  assert.throws(() => renderEdit({ start: 14.001, end: 74.001000001 }, 120));
  assert.throws(() => renderEdit({ start: 14.001, end: 44.000999999 }, 120));
  assert.throws(() => renderEdit({ start: 14.001, end: 44.001 }, 44.000999999));
});
async function fixture(t: TestContext, duration = 120, extra: Partial<ServerOptions> | ((db: ReturnType<typeof openDatabase>) => Partial<ServerOptions>) = {}) {
  const db = openDatabase(':memory:');
  const received: any[] = [];
  const settings: { config: unknown; bytes: number; declared?: number; before?: () => void; beforeChunk?: () => void; hold?: boolean; closed: boolean;
    window?: (start: number) => unknown; beforeWindow?: () => void; trackingStatus?: any; trackingWindow?: (start:number)=>unknown; beforeTrackingWindow?:()=>void; beforeConfig?: () => void; requests: string[] } = { config, bytes: 64, closed: false, requests: [] };
  const upstream = createServer(async (req, res) => {
    if (req.headers.authorization !== 'Bearer ' + 'q'.repeat(32)) { res.writeHead(401).end(); return; }
    settings.requests.push(req.url!);
    if (req.url === '/api/media/config') { settings.beforeConfig?.(); res.setHeader('Content-Type', 'application/json'); res.end(JSON.stringify(settings.config)); return; }
    if (req.url === '/api/full-tracking/jobs/status') { res.setHeader('Content-Type','application/json'); res.end(JSON.stringify(settings.trackingStatus)); return; }
    if (req.url === '/api/full-tracking/jobs/window') {
      let json=''; for await(const chunk of req) json+=chunk;
      const {start}=JSON.parse(json); settings.beforeTrackingWindow?.(); res.setHeader('Content-Type','application/json'); res.end(JSON.stringify({result:settings.trackingWindow?.(start)??null})); return;
    }
    if (req.url === '/api/transcripts/full/jobs/window') {
      let json = ''; for await (const chunk of req) json += chunk;
      const { start } = JSON.parse(json); settings.beforeWindow?.();
      res.setHeader('Content-Type', 'application/json'); res.end(JSON.stringify(settings.window?.(start))); return;
    }
    if (!['/api/media/render', '/api/media/render-assembly'].includes(req.url!)) { res.writeHead(500).end('unexpected model/job request'); return; }
    let json = ''; for await (const chunk of req) json += chunk;
    received.push(JSON.parse(json));
    if (settings.hold) { res.on('close', () => { settings.closed = true; }); return; }
    settings.before?.();
    res.writeHead(200, { 'Content-Type': 'video/mp4', 'X-Horubak-Render-Protocol': 'mp4-v1', 'X-Horubak-Render-Bytes': String(settings.declared ?? settings.bytes) });
    if (settings.beforeChunk) { res.flushHeaders(); await delay(30); settings.beforeChunk(); }
    try {
      let sent = 0;
      while (sent < settings.bytes) { const size = Math.min(65536, settings.bytes - sent); sent += size; if (!res.write(Buffer.alloc(size, 7))) await once(res, 'drain'); }
      res.end();
    } catch { /* Client cancelled the fixture stream. */ }
  });
  upstream.listen(0, '127.0.0.1'); await once(upstream, 'listening');
  const address = upstream.address(); assert.ok(address && typeof address !== 'string');
  const app = await createApp(db, { origin: 'http://127.0.0.1:5173', secureCookies: false, rateLimit: 300,
    analysis: { baseUrl: 'http://127.0.0.1:' + address.port, serviceToken: 'q'.repeat(32), fullTrackingEnabled: true }, ...(typeof extra === 'function' ? extra(db) : extra) });
  const server = createServer(app); server.listen(0, '127.0.0.1'); await once(server, 'listening');
  const publicAddress = server.address(); assert.ok(publicAddress && typeof publicAddress !== 'string');
  const base = 'http://127.0.0.1:' + publicAddress.port;
  t.after(async () => { server.closeAllConnections(); upstream.closeAllConnections(); await Promise.all([new Promise<void>(done => server.close(() => done())), new Promise<void>(done => upstream.close(() => done()))]); db.close(); });
  const csrf = await fetch(base + '/api/auth/csrf');
  const signup = await fetch(base + '/api/auth/username/signup', { method: 'POST', headers: {
    Origin: 'http://127.0.0.1:5173', Cookie: csrf.headers.getSetCookie()[0].split(';')[0], 'X-CSRF-Token': (await csrf.json()).csrfToken, 'Content-Type': 'application/json',
  }, body: JSON.stringify({ email: randomUUID() + '@example.invalid', username: 'cloudowner', name: 'QA', password: randomUUID().replaceAll('-', '').slice(0, 12) }) });
  assert.equal(signup.status, 201);
  const { user, csrfToken } = await signup.json();
  const headers = { Origin: 'http://127.0.0.1:5173', Cookie: signup.headers.getSetCookie()[0].split(';')[0], 'X-CSRF-Token': csrfToken, 'Content-Type': 'application/json' };
  const id = randomUUID(), uploadId = randomUUID(), clipId = randomUUID();
  const edit: any = { candidateId: 'manual', start: 10, end: 40, subtitle: '수동 문구', subtitleSize: 26, subtitleColor: '#ffffff', subtitleVisible: false, subtitleHighlightKeywords: [], subtitleHighlightColor: '#ffe18b', subtitleBold: true, subtitlePosition: 'bottom', cropX: 50, cropY: 50, scale: 1, contextApplied: false, layout: 'full', aspectRatio: '9:16' };
  const project: any = { id, source: 'file', sourceName: 'qa.mp4', duration, fileSize: 1024, clips: [{ id: clipId, title: 'QA', edit }] };
  const source = { uploadId, filename: 'qa.mp4', size: 1024, duration, width: 1920, height: 1080, objectKey: `originals/${user.id}/${id}/${uploadId}`, generation: '123', checksum: 'crc32-12345678' };
  db.prepare('INSERT INTO projects(owner_id,id,document) VALUES(?,?,?)').run(user.id, id, JSON.stringify(project));
  const now = new Date().toISOString();
  db.prepare('INSERT INTO project_source_uploads(owner_id,project_id,upload_id,source_revision,filename,size,content_type,session_json,source_json,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?,?,?,?)')
    .run(user.id, id, uploadId, revision(project), 'qa.mp4', 1024, 'video/mp4', '{}', JSON.stringify(source), now, now);
  const input = { clipId, sourceUploadId: uploadId, sourceGeneration: '123', edit };
  const url = base + '/api/projects/' + id + '/render';
  return { db, base, headers, settings, received, input, project, source, user,
    save: () => db.prepare('UPDATE projects SET document=? WHERE owner_id=? AND id=?').run(JSON.stringify(project), user.id, id),
    assembly: (body: unknown, signal?: AbortSignal) => fetch(url + '-assembly', { method: 'POST', headers, body: JSON.stringify(body), signal }),
    send: (body: unknown = input, signal?: AbortSignal) => fetch(url, { method: 'POST', headers, body: JSON.stringify(body), signal }), url };
}

test('cloud capability is authenticated, strict, and independent from Node multipart registration', async t => {
  const f = await fixture(t);
  assert.equal((await fetch(f.base + '/api/media/config')).status, 401);
  const health = await (await fetch(f.base + '/api/health')).json();
  assert.equal(health.resumableSourceUploads, true); assert.equal(health.sourceUploads, undefined);
  assert.deepEqual(await (await fetch(f.base + '/api/media/config', { headers: f.headers })).json(), config);
  f.settings.config = { ...config, enabled: false };
  assert.equal((await (await fetch(f.base + '/api/media/config', { headers: f.headers })).json()).enabled, false);
  f.settings.config = { ...config, protocol: 'old-v0' };
  assert.equal((await fetch(f.base + '/api/media/config', { headers: f.headers })).status, 502);
});

test('cloud render rejects anonymous, CSRF, wrong owner, draft, stale edit/source before provider', async t => {
  const f = await fixture(t);
  assert.equal((await fetch(f.url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' })).status, 401);
  assert.equal((await fetch(f.url, { method: 'POST', headers: { ...f.headers, 'X-CSRF-Token': '' }, body: JSON.stringify(f.input) })).status, 403);
  assert.equal((await fetch(f.url.replace(f.project.id, randomUUID()), { method: 'POST', headers: f.headers, body: JSON.stringify(f.input) })).status, 404);
  assert.equal((await f.send({ ...f.input, sourceGeneration: 'old' })).status, 409);
  assert.equal((await f.send({ ...f.input, clipId: randomUUID() })).status, 404);
  assert.equal((await f.send({ ...f.input, edit: { ...f.input.edit, end: 41 } })).status, 409);
  f.project.clips[0].edit.end = 140;
  f.db.prepare('UPDATE projects SET document=? WHERE owner_id=? AND id=?').run(JSON.stringify(f.project), f.user.id, f.project.id);
  assert.equal((await f.send(f.input)).status, 422);
  assert.equal(f.received.length, 0);
});

test('subtitle OFF renders the saved clip without any transcript or analysis job', async t => {
  const f = await fixture(t); const response = await f.send();
  assert.equal(response.status, 200); assert.equal(response.headers.get('content-type'), 'video/mp4');
  assert.equal(response.headers.get('X-Horubak-Render-Bytes'), '64');
  assert.equal((await response.arrayBuffer()).byteLength, 64);
  assert.equal(f.received.length, 1); assert.equal(f.received[0].source.generation, '123');
  assert.equal(f.received[0].edit.startSeconds, 10); assert.equal(f.received[0].edit.subtitleSrt, '');
  assert.equal(f.received[0].edit.subtitleHighlightColor, undefined);
  assert.equal(f.received[0].edit.subtitle, undefined);
  assert.equal(f.db.prepare('SELECT COUNT(*) AS n FROM tracking_full_jobs').get()!.n, 0);
});

test('saved manual caption and timed SRT are validated without executing a model', async t => {
  const f = await fixture(t); f.input.edit.subtitleVisible = true;
  f.db.prepare('UPDATE projects SET document=? WHERE owner_id=? AND id=?').run(JSON.stringify(f.project), f.user.id, f.project.id);
  const response = await f.send(); assert.equal(response.status, 200); await response.arrayBuffer();
  assert.match(f.received[0].edit.subtitleSrt, /수동 문구/);
  const invalid = await f.send({ ...f.input, subtitleSrt: '1\n00:00:00,000 --> 00:00:31,000\n넘침\n' });
  assert.equal(invalid.status, 422); assert.equal(f.received.length, 1);
});

test('source/edit change while private renderer runs is rejected before download bytes', async t => {
  const f = await fixture(t); f.settings.before = () => {
    f.project.clips[0].edit.end = 41;
    f.db.prepare('UPDATE projects SET document=? WHERE owner_id=? AND id=?').run(JSON.stringify(f.project), f.user.id, f.project.id);
  };
  const response = await f.send(); assert.equal(response.status, 409); assert.match(response.headers.get('content-type')!, /json/);
});

test('edit change after private headers but before the first chunk is still rejected as JSON', async t => {
  const f = await fixture(t); f.settings.beforeChunk = () => {
    f.project.clips[0].edit.end = 41;
    f.db.prepare('UPDATE projects SET document=? WHERE owner_id=? AND id=?').run(JSON.stringify(f.project), f.user.id, f.project.id);
  };
  const response = await f.send(); assert.equal(response.status, 409); assert.match(response.headers.get('content-type')!, /json/);
});

test('33 MiB transport is streamed through the proxy to a slow reader', async t => {
  const f = await fixture(t); f.settings.bytes = 33 * 1024 * 1024;
  const response = await f.send(); assert.equal(response.status, 200);
  assert.equal(response.headers.get('content-length'), null);
  const reader = response.body!.getReader(); let bytes = 0;
  while (true) { const item = await reader.read(); if (item.done) break; bytes += item.value.byteLength; await delay(1); }
  assert.equal(bytes, f.settings.bytes);
});

test('a truncated private stream never completes as a successful download', async t => {
  const f = await fixture(t); f.settings.declared = 128;
  try { const response = await f.send(); await assert.rejects(response.arrayBuffer()); }
  catch (error) { assert.ok(error instanceof TypeError); }
});

test('an oversized first chunk returns a JSON error before video headers', async t => {
  const f = await fixture(t); f.settings.declared = 32;
  const response = await f.send(); assert.equal(response.status, 502); assert.match(response.headers.get('content-type')!, /json/);
});

test('client cancellation before private headers aborts the upstream request', async t => {
  const f = await fixture(t); f.settings.hold = true;
  const abort = new AbortController(); const pending = f.send(f.input, abort.signal);
  for (let n = 0; n < 100 && !f.received.length; n++) await delay(10);
  assert.equal(f.received.length, 1); abort.abort(); await assert.rejects(pending);
  for (let n = 0; n < 100 && !f.settings.closed; n++) await delay(10);
  assert.equal(f.settings.closed, true);
});

function assemblyInput(f: Awaited<ReturnType<typeof fixture>>) {
  const second = { id: randomUUID(), title: 'B', edit: { ...f.input.edit, start: 80, end: 110 } };
  f.project.clips.push(second);
  f.project.sceneSelection = { schemaVersion: 1, source: { uploadId: f.source.uploadId, generation: '123', checksum: f.source.checksum, size: 1024, duration: f.source.duration }, clipIds: [second.id, f.input.clipId] };
  f.save(); f.settings.config = { ...config, wordHighlightVersion: 1, assembly: assemblyCapability };
  return { workspaceVersion: 0, sourceUploadId: f.source.uploadId, sourceGeneration: '123', clipIds: [...f.project.sceneSelection.clipIds], aspectRatio: '16:9', transcript: null };
}
function transcriptFixture(f: Awaited<ReturnType<typeof fixture>>, segments: any[]) {
  const id = randomUUID(), hash = 'a'.repeat(64), now = new Date().toISOString(), total = Math.ceil(f.source.duration / 300);
  const job = { id, state: 'completed', source: f.source, duration: f.source.duration, processedSeconds: f.source.duration, chunkSeconds: 300,
    completedChunks: total, totalChunks: total, segmentCount: segments.length, sourceSha256: hash, error: null, createdAt: now, updatedAt: now };
  f.db.prepare('INSERT INTO transcript_full_jobs(id,owner_id,project_id,source_revision,upload_id,source_json,job_json,provisioned,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?,?,?)')
    .run(id, f.user.id, f.project.id, revision(f.project), f.source.uploadId, JSON.stringify(f.source), JSON.stringify(job), 1, now, now);
  f.settings.window = start => ({ state: 'ready', window: { jobId: id, index: start / 300, start, end: Math.min(start + 300, f.source.duration), source: f.source, sourceSha256: hash,
    segments: segments.filter(segment => segment.startSeconds >= start && segment.startSeconds < start + 300) } });
  return { jobId: id, sourceSha256: hash };
}

test('extension capabilities are additive, absent stays off, declared v1 limits are strict', () => {
  assert.equal(checkedMediaConfig(config).assembly, undefined);
  assert.deepEqual(checkedMediaConfig({ ...config, wordHighlightVersion: 1, assembly: assemblyCapability }).assembly, assemblyCapability);
  for (const value of [null, false, { ...assemblyCapability, maxClips: 21 }]) assert.throws(() => checkedMediaConfig({ ...config, assembly: value }), { status: 502 });
  assert.throws(() => checkedMediaConfig({ ...config, wordHighlightVersion: 2 }), { status: 502 });
  assert.throws(() => renderEdit({ start: 0, end: 30, subtitleWordHighlight: 'true' }, 120, true));
});

test('assembly executes only saved ordered clips and source, without changing stored ratios or reading transcript', async t => {
  const f = await fixture(t), body = assemblyInput(f);
  const response = await f.assembly({ ...body, source: { objectKey: 'evil' }, clips: [{ edit: { startSeconds: 0 } }], words: ['fake'] });
  assert.equal(response.status, 200); await response.arrayBuffer();
  assert.deepEqual(f.received[0].clips.map((clip: any) => clip.clipId), body.clipIds);
  assert.deepEqual(f.received[0].clips.map((clip: any) => clip.edit.startSeconds), [80, 10]);
  assert.equal(f.received[0].source.objectKey, f.source.objectKey); assert.equal(f.received[0].aspectRatio, '16:9');
  assert.equal(f.received[0].clips[0].edit.aspectRatio, '9:16'); assert.equal(f.project.clips[0].edit.aspectRatio, '9:16');
  for (const clip of f.received[0].clips) {
    assert.equal(clip.edit.subtitleWordHighlight, false);
    assert.equal(Object.hasOwn(clip.edit, 'captionVersion'), false);
    assert.equal(Object.hasOwn(clip.edit, 'captionSegments'), false);
  }
  assert.deepEqual(f.settings.requests, ['/api/media/config', '/api/media/render-assembly']);
});

test('assembly omits saved analysis references in either order without losing supported caption edits', async t => {
  const f = await fixture(t, 263), body = assemblyInput(f);
  const informationAnalysisId = randomUUID();
  Object.assign(f.project.clips[0].edit, { start: 160, end: 200, layout: 'full', informationAnalysisId,
    subtitleVisible: true, subtitleWordHighlight: true, subtitleHighlightKeywords: ['슈팅'] });
  Object.assign(f.project.clips[1].edit, { start: 40, end: 70, layout: 'full', subtitleVisible: true, subtitlePosition: 'center' });
  f.settings.config = { ...config, wordHighlightVersion: 1, assembly: assemblyCapability };
  const transcript = transcriptFixture(f, [
    { segmentIndex: 0, startSeconds: 51, endSeconds: 52, text: '전반' },
    { segmentIndex: 1, startSeconds: 178, endSeconds: 179, text: '슈팅', words: [{ startSeconds: 178, endSeconds: 179, text: '슈팅' }] },
  ]);
  for (const clipIds of [body.clipIds, [...body.clipIds].reverse()]) {
    f.project.sceneSelection.clipIds = clipIds;
    f.save();
    const response = await f.assembly({ ...body, clipIds, transcript, aspectRatio: '9:16' });
    assert.equal(response.status, 200);
    await response.arrayBuffer();
    const { clips } = f.received.at(-1);
    assert.deepEqual(clips.map((clip: any) => clip.clipId), clipIds);
    const a = clips[clipIds.indexOf(f.input.clipId)].edit;
    assert.equal(Object.hasOwn(a, 'informationAnalysisId'), false);
    assert.deepEqual([a.cropX, a.scale, a.subtitleWordHighlight, a.captionSegments[0].words[0].startSeconds], [50, 1, true, 18]);
    assert.equal(clips[1 - clipIds.indexOf(f.input.clipId)].edit.subtitlePosition, 'center');
    const saved = f.db.prepare('SELECT document FROM projects WHERE id=?').get(f.project.id);
    assert.equal(JSON.parse(String(saved!.document)).clips[0].edit.informationAnalysisId, informationAnalysisId);
  }
  f.project.clips[0].edit.cropX = 51;
  f.save();
  assert.equal((await f.assembly({ ...body, clipIds: f.project.sceneSelection.clipIds, transcript })).status, 422);
});

test('assembly rejects stale versions, changed source fields/order and old executors before rendering', async t => {
  const f = await fixture(t), body = assemblyInput(f);
  for (const patch of [{ workspaceVersion: 1 }, { clipIds: [...body.clipIds].reverse() }, { sourceGeneration: 'old' }]) assert.equal((await f.assembly({ ...body, ...patch })).status, 409);
  f.settings.config = config; assert.equal((await f.assembly(body)).status, 422); assert.equal(f.received.length, 0);
  f.settings.config = { ...config, assembly: assemblyCapability };
  f.project.sceneSelection.source.checksum = 'changed'; f.save();
  assert.equal((await f.assembly(body)).status, 409);
});

test('unrelated workspace save and source/edit changes during config/render wait reject before first media byte', async t => {
  const f = await fixture(t), body = assemblyInput(f);
  f.settings.beforeConfig = () => f.db.prepare('UPDATE users SET workspace_version=workspace_version+1 WHERE id=?').run(f.user.id);
  assert.equal((await f.assembly(body)).status, 409); assert.equal(f.received.length, 0);
  f.settings.beforeConfig = undefined; body.workspaceVersion = 1;
  f.settings.beforeChunk = () => { f.project.sceneSelection.clipIds.reverse(); f.save(); };
  assert.equal((await f.assembly(body)).status, 409);
});

test('styled captions read each needed 300 second window once, clip exact decimals, and reverify semantic content', async t => {
  const f = await fixture(t, 600); f.input.edit.start = 295.001; f.input.edit.end = 325.001; f.input.edit.subtitleVisible = true; f.input.edit.subtitleWordHighlight = true; f.save();
  f.settings.config = { ...config, wordHighlightVersion: 1 };
  const transcript = transcriptFixture(f, [
    { segmentIndex: 0, startSeconds: 295, endSeconds: 300, text: '첫 문구', words: [{ startSeconds: 295, endSeconds: 296.001, text: '첫' }] },
    { segmentIndex: 1, startSeconds: 300, endSeconds: 326, text: '다음 문구', words: [{ startSeconds: 300, endSeconds: 301, text: '다음' }] },
  ]);
  const response = await f.send({ ...f.input, workspaceVersion: 0, transcript, subtitleSrt: 'client fake', captionSegments: ['fake'] });
  assert.equal(response.status, 200); await response.arrayBuffer();
  const edit = f.received[0].edit;
  assert.equal(edit.captionVersion, 1); assert.equal(edit.captionSegments[0].startSeconds, 0); assert.equal(edit.captionSegments[0].words[0].endSeconds, 1);
  assert.equal(edit.captionSegments[1].endSeconds, 30); assert.equal(edit.subtitleSrt, undefined);
  assert.equal(f.settings.requests.filter(path => path === '/api/transcripts/full/jobs/window').length, 4);
  assert.ok(f.settings.requests.every(path => ['/api/media/config', '/api/transcripts/full/jobs/window', '/api/media/render'].includes(path)));
});

test('changed transcript semantics at final re-read cannot begin a successful MP4', async t => {
  const f = await fixture(t); f.input.edit.subtitleVisible = true; f.input.edit.subtitleWordHighlight = true; f.save(); f.settings.config = { ...config, wordHighlightVersion: 1 };
  const segments = [{ segmentIndex: 0, startSeconds: 10, endSeconds: 12, text: '원문', words: [{ startSeconds: 10, endSeconds: 11, text: '원문' }] }];
  const transcript = transcriptFixture(f, segments); f.settings.beforeChunk = () => { segments[0].text = 'changed'; };
  const response = await f.send({ ...f.input, workspaceVersion: 0, transcript });
  assert.equal(response.status, 409); assert.match(response.headers.get('content-type')!, /json/);
});

test('wordless transcript preserves base captions; actual silence never becomes a manual caption', async t => {
  const f = await fixture(t); f.input.edit.subtitleVisible = true; f.input.edit.subtitleHighlightKeywords = ['문구']; f.save(); f.settings.config = { ...config, wordHighlightVersion: 1 };
  const segments = [{ segmentIndex: 0, startSeconds: 10, endSeconds: 12, text: '전사 문구' }];
  const transcript = transcriptFixture(f, segments);
  let response = await f.send({ ...f.input, workspaceVersion: 0, transcript }); assert.equal(response.status, 200); await response.arrayBuffer();
  assert.equal(f.received[0].edit.captionSegments[0].text, '전사 문구'); assert.equal(f.received[0].edit.captionSegments[0].words, undefined);
  f.input.edit.subtitleWordHighlight = true; f.save();
  response = await f.send({ ...f.input, workspaceVersion: 0, transcript }); assert.equal(response.status, 422); assert.equal(f.received.length, 1);
  f.input.edit.subtitleWordHighlight = false; f.save(); segments.length = 0;
  response = await f.send({ ...f.input, workspaceVersion: 0, transcript }); assert.equal(response.status, 200); await response.arrayBuffer();
  assert.deepEqual(f.received[1].edit.captionSegments, []);
});

test('manual keyword style is preserved only without a transcript job and requires extension ACK/capability', async t => {
  const f = await fixture(t); f.input.edit.subtitleVisible = true; f.input.edit.subtitleHighlightKeywords = ['수동']; f.save(); f.settings.config = { ...config, wordHighlightVersion: 1 };
  assert.equal((await f.send({ ...f.input, transcript: null })).status, 409);
  let response = await f.send({ ...f.input, workspaceVersion: 0, transcript: null }); assert.equal(response.status, 200); await response.arrayBuffer();
  assert.deepEqual(f.received[0].edit.captionSegments, [{ startSeconds: 0, endSeconds: 30, text: '수동 문구' }]);
  transcriptFixture(f, []);
  response = await f.send({ ...f.input, workspaceVersion: 0, transcript: null }); assert.equal(response.status, 409);
  assert.equal(f.received.length, 1);
});

test('clip caption boundaries use decimal subtraction and never extend source or actual word timing', () => {
  assert.equal(decimalDifference(49.001, 14.001), 35);
  const window: any = { segments: [{ startSeconds: 14, endSeconds: 49.001, text: '경계', words: [{ startSeconds: 14, endSeconds: 14.101, text: '경계' }] }] };
  assert.deepEqual(captionsForClip([window], 14.001, 44.001), [{ startSeconds: 0, endSeconds: 30, text: '경계', words: [{ startSeconds: 0, endSeconds: .1, text: '경계' }] }]);
  const crowded: any = { segments: Array.from({ length: 1001 }, () => ({ startSeconds: 10, endSeconds: 11, text: 'A' })) };
  assert.throws(() => captionsForClip([crowded], 10, 40), { status: 413 });
});

test('assembly range drafts and combined caption/word/JSON limits fail before private rendering', async t => {
  const f = await fixture(t); const body = assemblyInput(f);
  for (const edit of [{ start: 10, end: 39.999 }, { start: 40, end: 10 }, { start: 100, end: 130 }]) {
    Object.assign(f.project.clips[0].edit, edit); f.save(); assert.equal((await f.assembly(body)).status, 422);
  }
  Object.assign(f.project.clips[0].edit, { start: 10, end: 40, subtitleVisible: true });
  f.project.clips = Array.from({ length: 20 }, (_, index) => ({ id: String(index), title: 'Clip', edit: { ...f.input.edit, start: 10, end: 40, subtitleVisible: true } }));
  f.project.sceneSelection.clipIds = f.project.clips.map((clip: any) => clip.id); body.clipIds = [...f.project.sceneSelection.clipIds]; f.save();
  const segments = Array.from({ length: 100 }, (_, index) => ({ segmentIndex: index, startSeconds: 10 + index / 10, endSeconds: 10.1 + index / 10, text: '가'.repeat(1900) }));
  const transcript = transcriptFixture(f, segments);
  assert.equal((await f.assembly({ ...body, transcript })).status, 413); assert.equal(f.received.length, 0);
  // Keep the provider window under 512 KiB but exceed the aggregate word count.
  segments.splice(0, segments.length, ...Array.from({ length: 100 }, (_, index) => ({ segmentIndex: index, startSeconds: 10 + index / 10, endSeconds: 10.1 + index / 10, text: '가',
    words: Array.from({ length: 11 }, () => ({ startSeconds: 10 + index / 10, endSeconds: 10.1 + index / 10, text: '가' })) })));
  assert.equal((await f.assembly({ ...body, transcript })).status, 413); assert.equal(f.received.length, 0);
  segments.splice(0, segments.length, ...Array.from({ length: 201 }, (_, index) => ({ segmentIndex: index, startSeconds: 10 + index / 10, endSeconds: 10.1 + index / 10, text: '가' })));
  // Stored job segmentCount must describe the new fixture window.
  const jobRow = f.db.prepare('SELECT job_json FROM transcript_full_jobs WHERE id=?').get(transcript.jobId)!;
  const job = JSON.parse(String(jobRow.job_json)); job.segmentCount = 201;
  f.db.prepare('UPDATE transcript_full_jobs SET job_json=? WHERE id=?').run(JSON.stringify(job), transcript.jobId);
  assert.equal((await f.assembly({ ...body, transcript })).status, 413); assert.equal(f.received.length, 0);
});

test('assembly window reads deduplicate shared windows and keep captions ordered for clips crossing 300 seconds', async t => {
  const f = await fixture(t, 600), body = assemblyInput(f);
  f.project.clips[0].edit = { ...f.input.edit, start: 295, end: 325, subtitleVisible: true };
  f.project.clips[1].edit = { ...f.input.edit, start: 310, end: 340, subtitleVisible: true }; f.save();
  const transcript = transcriptFixture(f, [
    { segmentIndex: 0, startSeconds: 296, endSeconds: 298, text: '이전' },
    { segmentIndex: 1, startSeconds: 312, endSeconds: 315, text: '이후' },
  ]);
  const response = await f.assembly({ ...body, transcript }); assert.equal(response.status, 200); await response.arrayBuffer();
  assert.deepEqual(f.received[0].clips[1].edit.captionSegments.map((segment: any) => segment.text), ['이전', '이후']);
  assert.equal(f.settings.requests.filter(path => path.endsWith('/window')).length, 4);
});

test('assembly rejects excessive declared output and truncated streams', async t => {
  const f = await fixture(t), body = assemblyInput(f);
  f.settings.declared = 134217729;
  assert.equal((await f.assembly(body)).status, 502);
  f.settings.declared = 128;
  try { const response = await f.assembly(body); await assert.rejects(response.arrayBuffer()); }
  catch (error) { assert.ok(error instanceof TypeError); }
});

test('assembly total deadline remains 960 seconds and aborts a private render that does not finish', async t => {
  const f = await fixture(t), body = assemblyInput(f); f.settings.hold = true;
  const original = globalThis.setTimeout;
  const observed: number[] = [];
  t.mock.method(globalThis, 'setTimeout', ((fn: any, ms: number, ...args: any[]) => { if (ms === 960000) observed.push(ms); return original(fn, ms === 960000 ? 60 : ms, ...args); }) as typeof setTimeout);
  const response = await f.assembly(body); assert.equal(response.status, 504); assert.deepEqual(observed, [960000]);
  for (let n = 0; n < 100 && !f.settings.closed; n++) await delay(10);
  assert.equal(f.settings.closed, true);
});

test('styled single refuses an old provider and stale transcript identity without rendering or model calls', async t => {
  const f = await fixture(t); f.input.edit.subtitleVisible = true; f.input.edit.subtitleWordHighlight = true; f.save();
  const transcript = transcriptFixture(f, [{ segmentIndex: 0, startSeconds: 10, endSeconds: 12, text: '원문', words: [{ startSeconds: 10, endSeconds: 11, text: '원문' }] }]);
  assert.equal((await f.send({ ...f.input, workspaceVersion: 0, transcript })).status, 422);
  assert.deepEqual(f.settings.requests, ['/api/media/config']);
  f.settings.config = { ...config, wordHighlightVersion: 1 };
  assert.equal((await f.send({ ...f.input, workspaceVersion: 0, transcript: { ...transcript, sourceSha256: 'b'.repeat(64) } })).status, 409);
  f.settings.beforeWindow = () => f.db.prepare("UPDATE transcript_full_jobs SET job_json=json_set(job_json,'$.state','failed') WHERE id=?").run(transcript.jobId);
  assert.equal((await f.send({ ...f.input, workspaceVersion: 0, transcript })).status, 409);
  assert.equal(f.received.length, 0);
});

test('the exact 128 MiB MP4 envelope streams without buffering a whole output in the proxy', async t => {
  const f = await fixture(t); f.settings.bytes = 134217728;
  const response = await f.send(); assert.equal(response.status, 200);
  const reader = response.body!.getReader(); let received = 0;
  while (true) { const item = await reader.read(); if (item.done) break; received += item.value.byteLength; }
  assert.equal(received, 134217728);
});

test('actual Node assembly JSON is accepted by Python for OFF, mixed ON/OFF, and saved former word ON',
  { skip: !process.env.HORUBAK_RENDER_PYTHON && 'Set HORUBAK_RENDER_PYTHON to a Python with the engine dependencies for the cross-service contract check.' }, async t => {
  const f = await fixture(t), body = assemblyInput(f);
  const captured: unknown[] = [];
  const capture = async (input: unknown) => {
    const response = await f.assembly(input); assert.equal(response.status, 200); await response.arrayBuffer();
    captured.push(f.received.at(-1));
  };
  await capture(body);
  // Returning to a plain layout preserves this reference in storage, never on the wire.
  f.project.clips[0].edit.informationAnalysisId = randomUUID();
  for (const clip of f.project.clips) clip.edit.subtitleWordHighlight = true;
  f.save(); await capture(body);
  for (const clip of f.received.at(-1).clips) {
    assert.equal(clip.edit.subtitleWordHighlight, false); assert.equal(Object.hasOwn(clip.edit, 'captionVersion'), false);
  }
  f.project.clips[0].edit.subtitleVisible = true; f.save();
  const transcript = transcriptFixture(f, [{ segmentIndex: 0, startSeconds: 10, endSeconds: 12, text: '고정 발화',
    words: [{ startSeconds: 10, endSeconds: 11, text: '고정' }, { startSeconds: 11, endSeconds: 12, text: '발화' }] }]);
  await capture({ ...body, transcript });
  if (process.env.HORUBAK_RENDER_CONTRACT_ARTIFACT_DIR) writeFileSync(join(process.env.HORUBAK_RENDER_CONTRACT_ARTIFACT_DIR, 'node-python-accepted-payloads.json'), JSON.stringify(captured, null, 2));
  const code = [
    'import json, sys, socket', 'def reject_network(*args, **kwargs): raise RuntimeError("Network disabled in render contract validation")',
    'socket.socket.connect = reject_network', 'socket.create_connection = reject_network',
    'sys.path.insert(0, sys.argv[1])', 'from media_render import validate_request, validate_assembly',
    'bodies = json.load(sys.stdin)', 'for body in bodies:', '    validate_assembly(body)',
    '    for clip in body["clips"]:', '        validate_request({"ownerId": body["ownerId"], "projectId": body["projectId"], "source": body["source"], **clip})',
    'print(json.dumps({"assemblies": len(bodies), "clips": sum(len(body["clips"]) for body in bodies), "accepted": True}))',
  ].join('\n');
  const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !/API_KEY|TOKEN|SECRET|PASSWORD|CREDENTIAL/i.test(key)));
  const result = spawnSync(process.env.HORUBAK_RENDER_PYTHON!, ['-B', '-c', code, fileURLToPath(new URL('../../ai-server/', import.meta.url))],
    { input: JSON.stringify(captured), encoding: 'utf8', timeout: 15000, env: { ...env, PYTHONDONTWRITEBYTECODE: '1' } });
  assert.equal(result.status, 0, result.stderr || result.error?.message);
  assert.deepEqual(JSON.parse(result.stdout), { assemblies: 3, clips: 6, accepted: true });
});


function cropFixture(f: Awaited<ReturnType<typeof fixture>>) {
  const jobId=randomUUID(), now=new Date().toISOString();
  const job={id:jobId,state:'completed',source:f.source,processedSeconds:120,duration:120,sampleFps:2,chunkSeconds:60,completedChunks:2,totalChunks:2,sourceSha256:'a'.repeat(64),error:null,createdAt:now,updatedAt:now};
  f.settings.trackingStatus=job; f.settings.config={...config,autoCropVersion:1};
  f.input.edit.autoCrop={version:1,jobId}; f.input.edit.layout='speaker'; f.save();
  f.db.prepare('INSERT INTO tracking_full_jobs(id,owner_id,project_id,source_revision,upload_id,source_json,job_json,provisioned,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?,?,?)').run(jobId,f.user.id,f.project.id,revision(f.project),f.source.uploadId,JSON.stringify(f.source),JSON.stringify(job),1,now,now);
  f.settings.trackingWindow=(start:number)=>({schemaVersion:1,sourceSha256:'a'.repeat(64),source:{width:1920,height:1080,duration:120},range:{start,end:start+60,sampleFps:2},model:{name:'fixture',version:'1',sha256:'b'.repeat(64)},scenes:[{id:'scene',start,end:start+60}],tracks:[{id:'target',sceneId:'scene',classId:0,label:'person',start,end:start+59.5,meanConfidence:.9,observations:Array.from({length:120},(_,n)=>({time:start+n/2,bbox:[.1,.2,.1,.6],confidence:.9})),gaps:[]}],recommendations:[{sceneId:'scene',trackId:'target',reason:'fixture'}],warnings:[]});
  const input={...f.input,workspaceVersion:0,transcript:null};
  const plan=(body:unknown=input)=>fetch(f.base+'/api/projects/'+f.project.id+'/crop-plan',{method:'POST',headers:f.headers,body:JSON.stringify(body)});
  const select=(track:string)=>f.db.prepare('INSERT INTO tracking_full_selections(job_id,scene_id,track_id,updated_at) VALUES(?,?,?,?) ON CONFLICT(job_id,scene_id) DO UPDATE SET track_id=excluded.track_id').run(jobId,'scene',track,now);
  return {jobId,input,plan,select};
}
test('auto crop returns a deterministic authenticated saved plan, renders exact plan, and does no model work',async t=>{
  const f=await fixture(t), c=cropFixture(f);
  assert.equal((await fetch(f.base+'/api/projects/'+f.project.id+'/crop-plan',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(c.input)})).status,401);
  assert.equal((await c.plan({...c.input,workspaceVersion:1})).status,409);
  const response=await c.plan(); assert.equal(response.status,200); const crop=await response.json();
  assert.equal(crop.plan.frames.length,900); assert.ok(crop.plan.frames.every((r:any)=>r.mode==='crop'));
  assert.deepEqual(await (await c.plan()).json(),crop);
  assert.equal((await f.send(c.input)).status,409);
  const out=await f.send({...c.input,cropPlanFingerprint:crop.fingerprint}); assert.equal(out.status,200); await out.arrayBuffer();
  assert.deepEqual(f.received[0].cropPlan,crop.plan); assert.equal(f.received[0].edit.autoCrop.jobId,c.jobId);
  assert.ok(f.settings.requests.every(path=>['/api/media/config','/api/media/render','/api/full-tracking/jobs/status','/api/full-tracking/jobs/window'].includes(path)));
});
test('explicit absent subject stays full; changing selections or semantic windows invalidates old plan',async t=>{
  const f=await fixture(t), c=cropFixture(f); const first=await(await c.plan()).json();
  c.select('absent'); const full=await(await c.plan()).json(); assert.ok(full.plan.frames.every((r:any)=>r.mode==='full'&&r.reason==='missing_subject'));
  assert.notEqual(full.fingerprint,first.fingerprint); assert.equal((await f.send({...c.input,cropPlanFingerprint:first.fingerprint})).status,409); assert.equal(f.received.length,0);
  c.select('target'); const accepted=await(await c.plan()).json(); const original=f.settings.trackingWindow!;
  f.settings.before=()=>{f.settings.trackingWindow=(start:number)=>{const w:any=original(start); w.tracks[0].observations[0].bbox[0]=.11; return w;};};
  const changed=await f.send({...c.input,cropPlanFingerprint:accepted.fingerprint}); assert.equal(changed.status,409); assert.match(changed.headers.get('content-type')! , /json/);
});
test('auto crop rejects mixed selection reads, missing windows, old renderer, and assembly before MP4 bytes',async t=>{
  const f=await fixture(t), c=cropFixture(f); f.settings.beforeTrackingWindow=()=>c.select('absent');
  assert.equal((await c.plan()).status,409); f.settings.beforeTrackingWindow=undefined;
  f.settings.trackingWindow=()=>null; assert.equal((await c.plan()).status,409);
  f.settings.config=config; assert.equal((await f.send({...c.input,cropPlanFingerprint:'a'.repeat(64)})).status,422);
  const assembly=assemblyInput(f); assert.equal((await f.assembly(assembly)).status,422); assert.equal(f.received.length,0);
});
test('selection change after private headers is rejected before first MP4 byte',async t=>{
  const f=await fixture(t), c=cropFixture(f); const plan=await(await c.plan()).json();
  f.settings.beforeChunk=()=>c.select('absent');
  const response=await f.send({...c.input,cropPlanFingerprint:plan.fingerprint}); assert.equal(response.status,409); assert.match(response.headers.get('content-type')!,/json/);
});

test('cloud renders keep the streamed MP4 and record completed and failed outputs', async t => {
  const directory = mkdtempSync(join(tmpdir(), 'horubak-cloud-render-'));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const f = await fixture(t, 120, { renderDirectory: directory });
  const response = await f.send(); assert.equal(response.status, 200); assert.equal((await response.arrayBuffer()).byteLength, 64);
  const list = async () => (await (await fetch(f.base + '/api/projects/' + f.project.id + '/render-results', { headers: f.headers })).json()).results;
  const [done] = await list();
  assert.equal(done.status, 'completed'); assert.equal(done.clipId, f.input.clipId); assert.equal(done.displayName, 'QA.mp4');
  assert.ok(done.versionId, 'a successful output is saved as a project version');
  const download = await fetch(f.base + done.downloadUrl, { headers: f.headers });
  assert.equal(download.status, 200); assert.equal((await download.arrayBuffer()).byteLength, 64);
  assert.deepEqual(readdirSync(join(directory, 'render-history')).filter(name => name.endsWith('.partial')), []);
  f.settings.declared = 128;
  try { await (await f.send()).arrayBuffer(); } catch { /* truncated stream */ }
  await delay(50);
  const [failed] = await list();
  assert.equal(failed.status, 'failed'); assert.equal(failed.downloadUrl, null); assert.ok(failed.errorMessage);
  assert.equal(readdirSync(join(directory, 'render-history')).length, 1, 'failed output files are not kept');
  const metrics = (await (await fetch(f.base + '/api/projects/' + f.project.id + '/render-metrics', { headers: f.headers })).json()).metrics;
  assert.deepEqual(metrics.map((item: { status: string }) => item.status).sort(), ['completed', 'failed']);
});

test('without a render directory cloud outputs are still recorded without a download', async t => {
  const f = await fixture(t);
  await (await f.send()).arrayBuffer();
  const [result] = (await (await fetch(f.base + '/api/projects/' + f.project.id + '/render-results', { headers: f.headers })).json()).results;
  assert.equal(result.status, 'completed'); assert.equal(result.downloadUrl, null);
});

test('with AI storage connected, originals and renders use it even when local uploads are enabled', async t => {
  const directory = mkdtempSync(join(tmpdir(), 'horubak-single-source-'));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const f = await fixture(t, 120, db => ({ mountSources: mountProjectSources(db, directory), renderDirectory: directory }));
  const health = await (await fetch(f.base + '/api/health')).json();
  assert.equal(health.resumableSourceUploads, true); assert.equal(health.sourceUploads, undefined);
  assert.equal((await (await fetch(f.base + '/api/media/config', { headers: f.headers })).json()).mode, 'cloud');
  const form = new FormData(); form.set('inputType', 'FILE');
  const { 'Content-Type': _json, ...plain } = f.headers;
  const multipart = await fetch(f.base + '/api/projects', { method: 'POST', headers: plain, body: form });
  // 업로드 라우터가 없으면 일반 JSON 전용 검사에 걸린다(로컬 디스크 등록 꺼짐).
  assert.equal(multipart.status, 415); assert.equal((await multipart.json()).code, 'JSON_REQUIRED');
  const response = await f.send(); assert.equal(response.status, 200); await response.arrayBuffer();
  assert.equal(f.received.length, 1, 'render goes to the AI server that holds the original');
});
