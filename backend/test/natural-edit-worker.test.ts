import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdtemp, realpath, rm } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { basename, dirname, join, resolve } from 'node:path';
import { test } from 'node:test';
import { promisify } from 'node:util';
import { Miniflare, convertV4MiniflareOptions } from 'miniflare';

test('natural edit uses the production Worker, session/CSRF and shared BFF route in local workerd', { timeout: 30000 }, async t => {
  const tempRoot = await realpath(tmpdir());
  const directory = await mkdtemp(join(tempRoot, 'horubak-natural-edit-worker-'));
  let mf: Miniflare | undefined;
  const calls: unknown[] = [];
  let payload: unknown = { target: 'subtitle', property: 'position', value: 'top', summary: '자막을 위로 옮겼어요.', needsConfirmation: false };
  const token = 'test-only-natural-edit-service-token-1234';
  const upstream = createServer(async (req, res) => {
    let body = ''; for await (const chunk of req) body += chunk;
    calls.push({ path: req.url, authenticated: req.headers.authorization === 'Bearer ' + token, body: JSON.parse(body) });
    res.writeHead(200, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(payload));
  });
  t.after(async () => {
    await mf?.dispose(); upstream.closeAllConnections();
    if (upstream.listening) await new Promise<void>(resolve => upstream.close(() => resolve()));
    const target = resolve(directory);
    assert.equal(dirname(target), tempRoot); assert.ok(basename(target).startsWith('horubak-natural-edit-worker-'));
    await rm(target, { recursive: true, force: true });
  });
  const cli = join(dirname(require.resolve('wrangler/package.json')), 'bin/wrangler.js');
  await promisify(execFile)(process.execPath, [cli, 'deploy', '--dry-run', '--config', join(__dirname, 'workers/natural-edit.toml'), '--outdir', directory], {
    cwd: resolve(__dirname, '..'), timeout: 15000,
    env: { ...process.env, WRANGLER_SEND_METRICS: 'false', WRANGLER_WRITE_LOGS: 'false' },
  });
  await new Promise<void>(resolve => upstream.listen(0, '127.0.0.1', resolve));
  const address = upstream.address(); assert.ok(address && typeof address !== 'string');
  const origin = 'http://natural-edit-test.invalid';
  mf = new Miniflare(convertV4MiniflareOptions({
    rootPath: directory, modules: true, scriptPath: join(directory, 'auth-worker.js'), compatibilityDate: '2026-11-10', compatibilityFlags: ['nodejs_compat'],
    bindings: { APP_ORIGIN: origin, ANALYSIS_BASE_URL: `http://127.0.0.1:${address.port}`, ANALYSIS_SERVICE_TOKEN: token },
    durableObjects: { AUTH_STORE: { className: 'HorubakAuthStore', useSQLite: true } },
  }));
  const anonymous = await mf.dispatchFetch(origin + '/api/edit/interpret', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' });
  assert.equal(anonymous.status, 401);
  const csrf = await mf.dispatchFetch(origin + '/api/auth/csrf');
  let cookie = csrf.headers.get('set-cookie')!.split(';')[0]!;
  let csrfToken = (await csrf.json() as { csrfToken: string }).csrfToken;
  const signup = await mf.dispatchFetch(origin + '/api/auth/username/signup', {
    method: 'POST', headers: { Cookie: cookie, Origin: origin, 'X-CSRF-Token': csrfToken, 'Content-Type': 'application/json' },
    body: JSON.stringify({ username: 'edittest', email: 'editor@example.test', name: 'editor', password: 'Testpass123' }),
  });
  assert.equal(signup.status, 201, await signup.clone().text());
  cookie = signup.headers.get('set-cookie')!.split(';')[0]!;
  csrfToken = (await signup.json() as { csrfToken: string }).csrfToken;
  const post = (body: unknown, csrfHeader = csrfToken) => mf!.dispatchFetch(origin + '/api/edit/interpret', {
    method: 'POST', headers: { Cookie: cookie, Origin: origin, 'X-CSRF-Token': csrfHeader, 'Content-Type': 'application/json' }, body: JSON.stringify(body),
  });
  assert.equal((await post({ instruction: '위로' }, '')).status, 403);
  assert.equal((await post({ instruction: '위로', current: { ignored: '가'.repeat(6000) } })).status, 413);
  assert.equal(calls.length, 0);
  const success = await post({ instruction: '  자막 위로  ', current: { subtitlePosition: 'bottom', subtitleText: 'PRIVATE-TEXT', sourceDuration: 180 } });
  assert.equal(success.status, 200); assert.equal((await success.json() as { value: string }).value, 'top');
  assert.deepEqual(calls, [{ path: '/api/edit/interpret', authenticated: true, body: { instruction: '자막 위로', current: { subtitlePosition: 'bottom', sourceDuration: 180 } } }]);
  payload = { target: 'clip', property: 'range', value: 'custom', startSeconds: 40, endSeconds: 80, summary: '구간 변경', needsConfirmation: false };
  const invalid = await post({ instruction: '구간 지정', current: { sourceDuration: 60 } });
  assert.equal(invalid.status, 502); assert.equal((await invalid.json() as { code: string }).code, 'EDIT_COMMAND_INVALID');
  assert.equal(calls.length, 2);
});
