import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import { openDatabase } from '../src/database.js';
import { createApp } from '../src/server.js';

const origin = 'http://127.0.0.1:5173';
const stamp = '2026-12-11T00:00:00Z';
const project = (title: string) => ({ id: randomUUID(), title, genre: 'general', status: 'ready', duration: 60, progress: 100,
  favorite: false, source: 'file', sourceName: 'local.mp4', createdAt: stamp, updatedAt: stamp, clips: [] });

async function fixture(t: { after: (fn: () => Promise<void> | void) => void }) {
  const db = openDatabase(':memory:');
  const app = await createApp(db, { origin, secureCookies: false, rateLimit: 50 });
  const server = app.listen(0, '127.0.0.1');
  await new Promise<void>(resolve => server.once('listening', resolve));
  t.after(async () => { await new Promise<void>(resolve => server.close(() => resolve())); db.close(); });
  const address = server.address(); assert.ok(address && typeof address !== 'string');
  const base = 'http://127.0.0.1:' + address.port;
  let cookie = ''; let csrf = '';
  const send = async (path: string, method = 'GET', body?: unknown) => {
    const response = await fetch(base + path, {
      method, headers: { Cookie: cookie, Origin: origin, ...(method !== 'GET' ? { 'Content-Type': 'application/json', 'X-CSRF-Token': csrf } : {}) },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    const set = response.headers.get('set-cookie'); if (set) cookie = set.split(';')[0]!;
    const data = await response.json() as any; if (data.csrfToken) csrf = data.csrfToken;
    return { status: response.status, data };
  };
  await send('/api/auth/csrf');
  const signup = await send('/api/auth/username/signup', 'POST', { username: 'syncowner', email: 'sync@test.example', name: '동기화', password: 'Test' + randomUUID().replaceAll('-', '').slice(0, 11) });
  assert.equal(signup.status, 201);
  const ownerId = signup.data.user.id as string;
  const save = (changes: unknown[], deletes: unknown[] = []) => send('/api/workspace/projects', 'PUT', { ownerId, changes, deletes });
  return { db, send, save, ownerId };
}

test('두 창이 서로 다른 프로젝트를 저장해도 충돌하지 않고, 목록에서 빠진 프로젝트는 지워지지 않는다', async t => {
  const { save, send } = await fixture(t);
  const a = project('A'), b = project('B');
  assert.deepEqual((await save([{ project: a, revision: null }, { project: b, revision: null }])).data.conflicts, []);
  // 창 1은 A만, 창 2는 B만 고친다. 둘 다 처음 불러온 revision 0을 기준으로 저장한다.
  const first = await save([{ project: { ...a, title: 'A 수정' }, revision: 0 }]);
  const second = await save([{ project: { ...b, title: 'B 수정' }, revision: 0 }]);
  assert.deepEqual(first.data.conflicts, []); assert.deepEqual(second.data.conflicts, []);
  assert.equal(second.data.version, first.data.version + 1);
  const workspace = (await send('/api/workspace')).data;
  assert.deepEqual(workspace.projects.map((item: { title: string }) => item.title).sort(), ['A 수정', 'B 수정']);
  assert.deepEqual(workspace.revisions, { [a.id]: 1, [b.id]: 1 });
});

test('같은 프로젝트를 늦게 저장한 창은 그 프로젝트만 충돌하고 나머지 변경은 저장된다', async t => {
  const { save, send } = await fixture(t);
  const a = project('A'), b = project('B'), c = project('C');
  await save([{ project: a, revision: null }, { project: b, revision: null }, { project: c, revision: null }]);
  await save([{ project: { ...a, title: '다른 창의 A' }, revision: 0 }]);
  const late = await save([{ project: { ...a, title: '늦은 A' }, revision: 0 }, { project: { ...b, title: '새 B' }, revision: 0 }], [{ id: c.id, revision: 0 }]);
  assert.deepEqual(late.data.conflicts, [{ id: a.id, reason: 'changed' }]);
  assert.deepEqual(late.data.revisions, { [b.id]: 1 });
  const workspace = (await send('/api/workspace')).data;
  assert.deepEqual(workspace.projects.map((item: { title: string }) => item.title).sort(), ['다른 창의 A', '새 B']);
  assert.equal(workspace.projects.some((item: { id: string }) => item.id === c.id), false, '명시적으로 삭제한 프로젝트만 지운다');
  // 이미 지워진 프로젝트를 다시 지우는 요청은 그대로 성공한다.
  assert.deepEqual((await save([], [{ id: c.id, revision: 0 }])).data.conflicts, []);
});

test('브랜드 키트는 계정에 저장되고 형식을 검증한다', async t => {
  const { send } = await fixture(t);
  assert.deepEqual((await send('/api/preferences/brand')).data, { brand: null });
  const saved = await send('/api/preferences/brand', 'PUT', { name: '  호루박  ', color: '#1D6B53', caption: 'bold' });
  assert.deepEqual(saved, { status: 200, data: { brand: { name: '호루박', color: '#1d6b53', caption: 'bold' } } });
  assert.deepEqual((await send('/api/preferences/brand')).data.brand, { name: '호루박', color: '#1d6b53', caption: 'bold' });
  for (const invalid of [{ name: '', color: '#ffffff', caption: 'clean' }, { name: 'x', color: 'red', caption: 'clean' },
    { name: 'x', color: '#ffffff', caption: 'fancy' }, { name: 'x'.repeat(41), color: '#ffffff', caption: 'clean' }]) {
    assert.equal((await send('/api/preferences/brand', 'PUT', invalid)).status, 400);
  }
});

test('기존 DB의 프로젝트에 revision 열이 추가된다', t => {
  const directory = mkdtempSync(join(tmpdir(), 'horubak-revision-'));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const path = join(directory, 'old.sqlite');
  const old = new DatabaseSync(path);
  old.exec(`CREATE TABLE users (id TEXT PRIMARY KEY, name TEXT NOT NULL, email TEXT NOT NULL UNIQUE, password_hash TEXT NOT NULL,
      role TEXT NOT NULL DEFAULT 'user', status TEXT NOT NULL DEFAULT 'active', created_at TEXT NOT NULL, last_login_at TEXT, workspace_version INTEGER NOT NULL DEFAULT 0);
    CREATE TABLE projects (owner_id TEXT NOT NULL, id TEXT NOT NULL, document TEXT NOT NULL, archived_at TEXT, PRIMARY KEY(owner_id,id));
    INSERT INTO users(id,name,email,password_hash,created_at) VALUES('u1','QA','qa@example.invalid','x','t');
    INSERT INTO projects VALUES('u1','p1','{"id":"p1"}',NULL);`);
  old.close();
  const db = openDatabase(path);
  assert.equal(db.prepare('SELECT revision FROM projects WHERE id=?').get('p1')?.revision, 0);
  assert.equal(db.prepare('SELECT purge_started_at FROM projects WHERE id=?').get('p1')?.purge_started_at, null);
  db.prepare('UPDATE projects SET archived_at=?, purge_started_at=? WHERE id=?').run(stamp, stamp, 'p1');
  db.close();
  const reopened = openDatabase(path);
  assert.equal(reopened.prepare('SELECT purge_started_at FROM projects WHERE id=?').get('p1')?.purge_started_at, stamp,
    'an interrupted purge remains irreversible after reopening the database');
  reopened.close();
});
