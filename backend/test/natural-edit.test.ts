import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { createServer } from 'node:http';
import { test } from 'node:test';
import type { TestContext } from 'node:test';
import { openDatabase } from '../src/database.js';
import { createApp } from '../src/server.js';

const COMMAND = { target: 'subtitle', property: 'position', value: 'top', summary: '자막을 위로 옮겼어요.', needsConfirmation: false };
const ORIGIN = 'http://127.0.0.1:5173';

async function fixture(t: TestContext) {
  const seen: { path: string; authorization: string | undefined; body: unknown }[] = [];
  const upstream = { status: 200, payload: COMMAND as unknown, retryAfter: '' };
  const service = createServer(async (req, res) => {
    let body = ''; for await (const chunk of req) body += chunk;
    seen.push({ path: req.url!, authorization: req.headers.authorization, body: JSON.parse(body) });
    res.writeHead(upstream.status, { 'Content-Type': 'application/json', ...(upstream.retryAfter && { 'Retry-After': upstream.retryAfter }) });
    res.end(JSON.stringify(upstream.payload));
  });
  await new Promise<void>(resolve => service.listen(0, '127.0.0.1', resolve));
  const address = service.address(); assert.ok(address && typeof address !== 'string');
  const db = openDatabase(':memory:'); const userId = randomUUID(); const session = 'b'.repeat(64); const csrf = 'c'.repeat(64);
  db.prepare('INSERT INTO users(id,name,email,password_hash,created_at) VALUES(?,?,?,?,?)')
    .run(userId, 'editor', userId + '@example.test', 'unused', new Date().toISOString());
  db.prepare('INSERT INTO sessions VALUES(?,?,?,?)').run(createHash('sha256').update(session).digest('hex'), userId, csrf, Date.now() + 60000);
  const app = await createApp(db, { origin: ORIGIN, secureCookies: false,
    analysis: { baseUrl: `http://127.0.0.1:${address.port}`, serviceToken: 'd'.repeat(32) } });
  const server = app.listen(0, '127.0.0.1'); await new Promise<void>(resolve => server.once('listening', resolve));
  const endpoint = server.address(); assert.ok(endpoint && typeof endpoint !== 'string');
  t.after(async () => {
    server.closeAllConnections(); service.closeAllConnections();
    await Promise.all([new Promise<void>(resolve => server.close(() => resolve())), new Promise<void>(resolve => service.close(() => resolve()))]); db.close();
  });
  const headers = { 'Content-Type': 'application/json', Origin: ORIGIN, Cookie: 'horubak_session=' + session, 'X-CSRF-Token': csrf };
  const post = (body: unknown = { instruction: '자막 위로' }, overrides: Record<string, string> = {}) => fetch(`http://127.0.0.1:${endpoint.port}/api/edit/interpret`,
    { method: 'POST', headers: { ...headers, ...overrides }, body: JSON.stringify(body) });
  return { post, seen, upstream };
}

test('natural edit authenticates and rejects unsafe or oversized input before contacting the service', async t => {
  const { post, seen } = await fixture(t);
  assert.equal((await post(undefined, { Cookie: '' })).status, 401);
  assert.equal((await post(undefined, { 'X-CSRF-Token': '' })).status, 403);
  assert.equal((await post(undefined, { Origin: 'https://other.invalid' })).status, 403);
  assert.equal((await post(undefined, { 'Content-Type': 'text/plain' })).status, 415);
  for (const body of [[], null, { instruction: ' ' }, { instruction: 'x'.repeat(2001) },
    { instruction: '위로', current: [] }, { instruction: '위로', current: { subtitles: ['PRIVATE-TEXT'] } },
    { instruction: '위로', current: { subtitleSize: '24' } }, { instruction: '위로', current: { start: 10, end: 5 } },
    { instruction: '위로', current: { sourceDuration: 30, end: 40 } }]) {
    assert.equal((await post(body)).status, 400);
  }
  assert.equal((await post({ instruction: '위로', current: { ignored: '가'.repeat(6000) } })).status, 413);
  assert.equal(seen.length, 0);
});

test('natural edit forwards only trimmed instruction and scalar context and projects validated command', async t => {
  const { post, seen, upstream } = await fixture(t);
  const response = await post({ instruction: '  자막 위로  ', current: {
    subtitlePosition: 'bottom', subtitleSize: 24, aspectRatio: '9:16', start: 10, end: 40, sourceDuration: 180,
    subtitleText: 'PRIVATE-TEXT', projectId: 'PRIVATE-ID' } });
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), COMMAND);
  assert.deepEqual(seen, [{ path: '/api/edit/interpret', authorization: 'Bearer ' + 'd'.repeat(32), body: {
    instruction: '자막 위로', current: { subtitlePosition: 'bottom', subtitleSize: 24, aspectRatio: '9:16', start: 10, end: 40, sourceDuration: 180 } } }]);
  upstream.payload = { ...COMMAND, needsConfirmation: true, clarification: '어떤 변경인지 알려 주세요.' };
  const clarification = await post();
  assert.equal(clarification.status, 200);
  assert.equal((await clarification.json()).needsConfirmation, true);
});

test('natural edit rejects invalid command combinations, nonfinite ranges and source overruns', async t => {
  const { post, upstream } = await fixture(t);
  const invalid = [[], { ...COMMAND, target: 'clip' }, { ...COMMAND, property: 'size' }, { ...COMMAND, value: 'left' },
    { ...COMMAND, summary: ' ' }, { ...COMMAND, summary: 'x'.repeat(201) }, { ...COMMAND, needsConfirmation: 'false' },
    { ...COMMAND, needsConfirmation: true, clarification: '' }, { ...COMMAND, private: 'unsafe' }, { ...COMMAND, startSeconds: 0 },
    ...[[0, 29], [0, 61], [-1, 40], [20, 20], [40, 80], [null, 40], [0, 'Infinity']].map(([startSeconds, endSeconds]) =>
      ({ ...COMMAND, target: 'clip', property: 'range', value: 'custom', startSeconds, endSeconds }))];
  for (const payload of invalid) {
    upstream.payload = payload;
    const failure = await post({ instruction: '구간 지정', current: { sourceDuration: 60 } });
    assert.equal(failure.status, 502, JSON.stringify(payload));
    assert.equal((await failure.json()).code, Array.isArray(payload) ? 'ANALYSIS_RESPONSE_INVALID' : 'EDIT_COMMAND_INVALID');
  }
  upstream.payload = { ...COMMAND, target: 'clip', property: 'range', value: 'custom', startSeconds: 10, endSeconds: 40 };
  const range = await post({ instruction: '10~40초', current: { sourceDuration: 60 } });
  assert.equal(range.status, 200); assert.equal((await range.json()).endSeconds, 40);
});

test('natural edit preserves bounded upstream error handling and dedicated busy signal', async t => {
  const { post, upstream } = await fixture(t);
  upstream.payload = { ...COMMAND, summary: '가'.repeat(12000) };
  const large = await post(); assert.equal(large.status, 502);
  assert.equal((await large.json()).code, 'ANALYSIS_RESPONSE_TOO_LARGE');
  upstream.status = 503; upstream.retryAfter = '5';
  upstream.payload = { detail: { code: 'EDIT_INTERPRET_BUSY', message: 'PRIVATE-PROVIDER' } };
  const busy = await post(); assert.equal(busy.status, 503); assert.equal(busy.headers.get('retry-after'), '5');
  const body = await busy.json(); assert.equal(body.code, 'EDIT_INTERPRET_BUSY'); assert.doesNotMatch(JSON.stringify(body), /PRIVATE-/);
  upstream.status = 502; upstream.retryAfter = ''; upstream.payload = { detail: { code: 'EDIT_PROVIDER_FAILED', message: 'PRIVATE-PROVIDER' } };
  const failure = await post(); assert.equal(failure.status, 502); assert.doesNotMatch(await failure.text(), /PRIVATE-/);
});

test('natural edit compares serialized decimal endpoints without accepting sub-30 or over-60 ranges', async t => {
  const { post, upstream } = await fixture(t);
  for (const [startSeconds, endSeconds, accepted] of [
    [2.3, 32.3, true], [2.3, 62.3, true], [1.048, 31.048, true],
    [0, 29.99999999999999, false], [0, 60.00000000000001, false],
    [2.3, 32.29999999999999, false], [2.3, 62.300000000000004, false],
    [5e-324, 30, false], [1e-7, 30.0000001, true], [1e-7, 60.0000001, true],
  ] as const) {
    upstream.payload = { ...COMMAND, target: 'clip', property: 'range', value: 'custom', startSeconds, endSeconds };
    const response = await post({ instruction: '구간 지정', current: { sourceDuration: 100 } });
    assert.equal(response.status, accepted ? 200 : 502, `${startSeconds}..${endSeconds}`);
  }
});
