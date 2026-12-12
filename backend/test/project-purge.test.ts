import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { openDatabase } from '../src/database.js';
import { purgeArchivedProjects, retentionDays } from '../src/project-purge.js';
import { createApp } from '../src/server.js';

const NOW = new Date('2026-12-11T00:00:00.000Z');
const daysAgo = (days: number) => new Date(NOW.getTime() - days * 86_400_000).toISOString();
const OWNER = '11111111-1111-4111-8111-111111111111';
const project = (n: number) => `22222222-2222-4222-8222-00000000000${n}`;
const job = (state: string) => JSON.stringify({ state });

function fixture(t: { after: (fn: () => void) => void }) {
  const directory = mkdtempSync(join(tmpdir(), 'horubak-purge-'));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const db = openDatabase(':memory:');
  db.prepare('INSERT INTO users(id,name,email,password_hash,created_at) VALUES(?,?,?,?,?)').run(OWNER, 'QA', 'qa@example.invalid', 'x', 't');
  const add = (id: string, archivedAt: string | null) =>
    db.prepare('INSERT INTO projects(owner_id,id,document,archived_at) VALUES(?,?,?,?)').run(OWNER, id, JSON.stringify({ id }), archivedAt);
  for (const name of ['files', 'render-history', 'rendered']) mkdirSync(join(directory, name));
  const file = (folder: string, name: string) => { const path = join(directory, folder, name); writeFileSync(path, 'x'); return path; };
  return { db, add, file, directory };
}

function addCloudData(db: ReturnType<typeof openDatabase>, projectId: string, upload: string, transcript: string, state = 'completed') {
  db.prepare(`INSERT INTO project_source_uploads(owner_id,project_id,upload_id,source_revision,filename,size,content_type,session_json,source_json,created_at,updated_at)
    VALUES(?,?,?,?,?,?,?,?,?,?,?)`).run(OWNER, projectId, upload, 'r1', 'a.mp4', 1, 'video/mp4', '{}', null, 't', 't');
  db.prepare(`INSERT INTO transcript_full_jobs(id,owner_id,project_id,source_revision,upload_id,source_json,job_json,created_at,updated_at)
    VALUES(?,?,?,?,?,?,?,?,?)`).run(transcript, OWNER, projectId, 'r1', upload, '{}', job(state), 't', 't');
}

async function aiServer(t: { after: (fn: () => void) => void }, status = 200) {
  const requests: Array<{ path: string; body: any }> = [];
  const server = createServer((req, res) => {
    let body = '';
    req.on('data', chunk => { body += chunk; });
    req.on('end', () => {
      requests.push({ path: req.url ?? '', body: JSON.parse(body) });
      res.writeHead(status, { 'Content-Type': 'application/json' }).end(JSON.stringify(status === 200 ? { deleted: 1 } : { detail: 'x' }));
    });
  });
  await new Promise<void>(done => server.listen(0, '127.0.0.1', done));
  t.after(() => server.close());
  const analysis = { baseUrl: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, serviceToken: 'test-service-token-0123456789abcdef', fullTrackingEnabled: true };
  return { requests, analysis };
}

test('retention defaults to seven days and 0 turns purging off', () => {
  assert.equal(retentionDays(undefined), 7);
  assert.equal(retentionDays(''), 7);
  assert.equal(retentionDays('30'), 30);
  assert.equal(retentionDays('0'), 0);
  assert.equal(retentionDays('-1'), 7);
  assert.equal(retentionDays('abc'), 7);
});

test('only projects archived past the retention period lose their rows and local files', async t => {
  const { db, add, file, directory } = fixture(t);
  add(project(1), daysAgo(8)); add(project(2), daysAgo(3)); add(project(3), null);
  db.prepare('INSERT INTO project_sources(owner_id,project_id,filename) VALUES(?,?,?)').run(OWNER, project(1), 'old.mp4');
  db.prepare('INSERT INTO project_sources(owner_id,project_id,filename) VALUES(?,?,?)').run(OWNER, project(2), 'recent.mp4');
  const original = file('files', 'old.mp4'); const recent = file('files', 'recent.mp4');
  const kept = file('render-history', 'aaaaaaaa-0000-4000-8000-000000000000.mp4');
  const legacy = file('rendered', `${project(1)}-1.mp4`);
  db.prepare(`INSERT INTO render_results(id,owner_id,project_id,filename,display_name,status,created_at) VALUES(?,?,?,?,?,?,?)`)
    .run('r1', OWNER, project(1), 'aaaaaaaa-0000-4000-8000-000000000000.mp4', 'a.mp4', 'completed', 't');
  db.prepare(`INSERT INTO render_results(id,owner_id,project_id,filename,display_name,status,created_at) VALUES(?,?,?,?,?,?,?)`)
    .run('r2', OWNER, project(1), `${project(1)}-1.mp4`, 'b.mp4', 'completed', 't');

  const result = await purgeArchivedProjects(db, { now: NOW, uploadDirectory: directory });
  assert.deepEqual(result, { purged: [project(1)], skipped: [] });
  assert.deepEqual(db.prepare('SELECT id FROM projects ORDER BY id').all().map(row => row.id), [project(2), project(3)]);
  assert.equal(db.prepare('SELECT count(*) AS n FROM render_results').get()?.n, 0);
  assert.equal(db.prepare("SELECT count(*) AS n FROM audit_log WHERE action='project.purge'").get()?.n, 1);
  assert.ok(!existsSync(original) && !existsSync(kept) && !existsSync(legacy));
  assert.ok(existsSync(recent));
  assert.deepEqual(await purgeArchivedProjects(db, { now: NOW, uploadDirectory: directory, retentionDays: 0 }), { purged: [], skipped: [] });
});

test('AI storage is purged first with every upload and job id of the project', async t => {
  const { db, add } = fixture(t);
  const { requests, analysis } = await aiServer(t);
  add(project(1), daysAgo(10));
  const upload = '33333333-3333-4333-8333-333333333333'; const transcript = '44444444-4444-4444-8444-444444444444';
  addCloudData(db, project(1), upload, transcript);
  const result = await purgeArchivedProjects(db, { now: NOW, analysis });
  assert.deepEqual(result.purged, [project(1)]);
  assert.equal(requests.length, 1);
  assert.equal(requests[0].path, '/api/full-tracking/projects/purge');
  assert.deepEqual(requests[0].body, { ownerId: OWNER, projectId: project(1), uploadIds: [upload],
    jobs: { tracking: [], transcript: [transcript], recommendation: [], information: [] } });
  assert.equal(db.prepare('SELECT count(*) AS n FROM transcript_full_jobs').get()?.n, 0);
  assert.equal(db.prepare('SELECT count(*) AS n FROM project_source_uploads').get()?.n, 0);
});

test('a project keeps its records while a job runs, storage fails or storage is not configured', async t => {
  const { db, add } = fixture(t);
  add(project(1), daysAgo(10)); add(project(2), daysAgo(10));
  addCloudData(db, project(1), '33333333-3333-4333-8333-333333333331', '44444444-4444-4444-8444-444444444441', 'running');
  addCloudData(db, project(2), '33333333-3333-4333-8333-333333333332', '44444444-4444-4444-8444-444444444442');
  const failing = await aiServer(t, 503);
  let result = await purgeArchivedProjects(db, { now: NOW, analysis: failing.analysis });
  assert.deepEqual(result, { purged: [], skipped: [{ id: project(1), reason: 'ACTIVE_JOB' }, { id: project(2), reason: 'STORAGE_PURGE_FAILED' }] });
  result = await purgeArchivedProjects(db, { now: NOW });
  assert.deepEqual(result.skipped.map(item => item.reason), ['ACTIVE_JOB', 'STORAGE_NOT_CONFIGURED']);
  assert.equal(db.prepare('SELECT count(*) AS n FROM projects').get()?.n, 2);
});

test('an in-flight or partially failed purge cannot restore a project whose source may already be deleted', async t => {
  const { db, add } = fixture(t);
  add(project(1), daysAgo(10)); add(project(2), daysAgo(3));
  addCloudData(db, project(1), '33333333-3333-4333-8333-333333333331', '44444444-4444-4444-8444-444444444441');
  const origin = 'http://127.0.0.1:5173';
  const server = (await createApp(db, { origin, secureCookies: false, rateLimit: 50 })).listen(0, '127.0.0.1');
  await new Promise<void>(done => server.once('listening', done));
  t.after(() => server.close());
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  let cookie = ''; let csrf = '';
  const send = async (path: string, method = 'GET', body?: unknown) => {
    const response = await fetch(base + path, { method, headers: { Origin: origin, Cookie: cookie,
      ...(method === 'GET' ? {} : { 'Content-Type': 'application/json', 'X-CSRF-Token': csrf }) },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
    if (response.headers.get('set-cookie')) cookie = response.headers.get('set-cookie')!.split(';')[0]!;
    const data = await response.json() as any;
    if (data.csrfToken) csrf = data.csrfToken;
    return { status: response.status, data };
  };
  await send('/api/auth/csrf');
  const admin = await send('/api/auth/username/signup', 'POST', {
    username: 'purgeadmin', email: 'purge-admin@example.invalid', name: 'QA', password: 'PurgeAdmin123',
  });
  assert.equal(admin.status, 201);
  db.prepare("UPDATE users SET role='admin' WHERE id=?").run(admin.data.user.id);
  const restore = (id: string) => send(`/api/admin/projects/${OWNER}/${id}`, 'PATCH', { archived: false, reason: '복원 경합 검증' });
  // A project still inside retention remains recoverable.
  assert.equal((await restore(project(2))).status, 200);

  let arrived!: () => void; let release!: () => void;
  const started = new Promise<void>(done => { arrived = done; });
  const released = new Promise<void>(done => { release = done; });
  const provider = createServer(async (req, res) => {
    req.resume(); arrived(); await released;
    res.writeHead(503, { 'Content-Type': 'application/json' }).end('{}');
  });
  await new Promise<void>(done => provider.listen(0, '127.0.0.1', done));
  t.after(() => { release(); provider.close(); });
  const analysis = { baseUrl: `http://127.0.0.1:${(provider.address() as AddressInfo).port}`,
    serviceToken: 'test-service-token-0123456789abcdef', fullTrackingEnabled: true };
  const pending = purgeArchivedProjects(db, { now: NOW, analysis });
  await started;
  const during = await restore(project(1));
  release();
  const result = await pending;
  assert.equal(during.status, 409); assert.equal(during.data.code, 'PROJECT_PURGING');
  assert.deepEqual(result.skipped, [{ id: project(1), reason: 'STORAGE_PURGE_FAILED' }]);
  assert.equal((await restore(project(1))).status, 409, 'partial deletion remains irreversible after a provider failure');
  assert.ok(db.prepare('SELECT purge_started_at FROM projects WHERE owner_id=? AND id=?').get(OWNER, project(1))?.purge_started_at);
  const working = await aiServer(t);
  assert.deepEqual((await purgeArchivedProjects(db, { now: NOW, analysis: working.analysis })).purged, [project(1)]);
});

test('a local deletion failure retains its claim and metadata for a safe retry', async t => {
  const { db, add, file, directory } = fixture(t);
  add(project(1), daysAgo(10));
  db.prepare('INSERT INTO project_sources(owner_id,project_id,filename) VALUES(?,?,?)').run(OWNER, project(1), 'blocked.mp4');
  const blocked = join(directory, 'files', 'blocked.mp4');
  mkdirSync(blocked); writeFileSync(join(blocked, 'child'), 'x');
  const failed = await purgeArchivedProjects(db, { now: NOW, uploadDirectory: directory });
  assert.deepEqual(failed.skipped, [{ id: project(1), reason: 'LOCAL_PURGE_FAILED' }]);
  assert.ok(db.prepare('SELECT purge_started_at FROM projects WHERE owner_id=? AND id=?').get(OWNER, project(1))?.purge_started_at);
  assert.equal(db.prepare('SELECT count(*) AS n FROM project_sources').get()?.n, 1);
  rmSync(blocked, { recursive: true }); file('files', 'blocked.mp4');
  assert.deepEqual((await purgeArchivedProjects(db, { now: NOW, uploadDirectory: directory })).purged, [project(1)]);
});
