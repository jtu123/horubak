import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { createServer, type ServerResponse } from 'node:http';
import { test, type TestContext } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { openDatabase } from '../src/database.js';
import { createApp } from '../src/server.js';
import { revision } from '../src/analysis.js';
import { renderEdit } from '../src/media-render-contract.js';

const config = { protocol: 'mp4-v1', enabled: true, mode: 'cloud', maxClipSeconds: 60, maxOutputBytes: 134217728, processingTimeoutSeconds: 120, totalTimeoutSeconds: 180, layouts: ['full', 'speaker'] };

test('decimal 30/60 second clips remain valid without admitting out-of-source endpoints', () => {
  for (const end of [44.001, 74.001]) assert.equal(renderEdit({ start: 14.001, end }, 120).endSeconds, end);
  assert.throws(() => renderEdit({ start: 14.001, end: 74.001000001 }, 120));
  assert.throws(() => renderEdit({ start: 14.001, end: 44.000999999 }, 120));
  assert.throws(() => renderEdit({ start: 14.001, end: 44.001 }, 44.000999999));
});
async function fixture(t: TestContext) {
  const db = openDatabase(':memory:');
  const received: any[] = [];
  const settings: { config: unknown; bytes: number; declared?: number; before?: () => void; beforeChunk?: () => void; hold?: boolean; closed: boolean } = { config, bytes: 64, closed: false };
  const upstream = createServer(async (req, res) => {
    if (req.headers.authorization !== 'Bearer ' + 'q'.repeat(32)) { res.writeHead(401).end(); return; }
    if (req.url === '/api/media/config') { res.setHeader('Content-Type', 'application/json'); res.end(JSON.stringify(settings.config)); return; }
    if (req.url !== '/api/media/render') { res.writeHead(500).end('unexpected model/job request'); return; }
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
    analysis: { baseUrl: 'http://127.0.0.1:' + address.port, serviceToken: 'q'.repeat(32), fullTrackingEnabled: true } });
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
  const edit = { candidateId: 'manual', start: 10, end: 40, subtitle: '수동 문구', subtitleSize: 26, subtitleColor: '#ffffff', subtitleVisible: false, subtitleHighlightKeywords: [], subtitleHighlightColor: '#ffe18b', subtitleBold: true, subtitlePosition: 'bottom', cropX: 50, cropY: 50, scale: 1, contextApplied: false, layout: 'full', aspectRatio: '9:16' };
  const project = { id, source: 'file', sourceName: 'qa.mp4', duration: 120, fileSize: 1024, clips: [{ id: clipId, title: 'QA', edit }] };
  const source = { uploadId, filename: 'qa.mp4', size: 1024, duration: 120, width: 1920, height: 1080, objectKey: `originals/${user.id}/${id}/${uploadId}`, generation: '123', checksum: 'crc32-12345678' };
  db.prepare('INSERT INTO projects(owner_id,id,document) VALUES(?,?,?)').run(user.id, id, JSON.stringify(project));
  const now = new Date().toISOString();
  db.prepare('INSERT INTO tracking_source_uploads(owner_id,project_id,upload_id,source_revision,filename,size,content_type,session_json,source_json,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?,?,?,?)')
    .run(user.id, id, uploadId, revision(project), 'qa.mp4', 1024, 'video/mp4', '{}', JSON.stringify(source), now, now);
  const input = { clipId, sourceUploadId: uploadId, sourceGeneration: '123', edit };
  const url = base + '/api/projects/' + id + '/render';
  return { db, base, headers, settings, received, input, project, source, user,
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
