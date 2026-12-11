import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';
import { validateSceneSelection } from '../src/scene-selection.js';
import { project as validateProject } from '../src/validation.js';
import { openDatabase } from '../src/database.js';
import { createApp } from '../src/server.js';

const stamp = '2026-12-10T00:00:00Z';
const source = { uploadId: '00000000-0000-4000-8000-000000000001', generation: '123', checksum: 'local-checksum', size: 5000, duration: 180 };
const selection = () => ({ schemaVersion: 1, source: { ...source }, clipIds: ['B', 'A'] });
const project = () => ({ id: 'project-1', title: '두 장면', genre: 'general', status: 'ready', duration: 180,
  progress: 100, favorite: false, source: 'file', sourceName: 'scenes.mp4', fileSize: 5000, createdAt: stamp, updatedAt: stamp,
  clips: [{ id: 'A', title: '첫 장면', edit: { candidateId: 'manual', start: 10, end: 40, subtitle: '' }, createdAt: stamp, updatedAt: stamp },
    { id: 'B', title: '두 번째 장면', edit: { candidateId: 'manual', start: 90, end: 135, subtitle: '' }, createdAt: stamp, updatedAt: stamp }] });

test('scene selection is additive, source-bound metadata and survives the project allow-list', () => {
  const original = project();
  assert.equal(Object.hasOwn(validateProject(original), 'sceneSelection'), false);
  const value = selection();
  assert.deepEqual(validateSceneSelection(value, original), value);
  assert.deepEqual(validateProject({ ...original, sceneSelection: value }).sceneSelection, value);
});

test('scene selection rejects malformed versions, fields, source metadata and clip references', () => {
  const value = selection();
  for (const changed of [null, {}, { ...value, schemaVersion: 2 }, { ...value, clipIds: [] },
    { ...value, clipIds: ['A', 'A'] }, { ...value, clipIds: ['unknown'] },
    { ...value, clipIds: Array.from({ length: 21 }, (_, index) => 'c' + index) },
    { ...value, url: 'https://example.test/file' }, { ...value, source: { ...source, objectKey: 'private/unknown' } },
    { ...value, source: { ...source, generation: 123 } }, { ...value, source: { ...source, uploadId: '' } },
    { ...value, source: { ...source, checksum: '\ninvalid' } }, { ...value, source: { ...source, size: 5001 } },
    { ...value, source: { ...source, duration: 170 } }, { ...value, source: { ...source, duration: Infinity } }]) {
    assert.throws(() => validateProject({ ...project(), sceneSelection: changed }), { code: 'INVALID_SCENE_SELECTION' });
  }
  assert.throws(() => validateProject({ ...project(), source: 'sample', sceneSelection: value }), { code: 'INVALID_SCENE_SELECTION' });
  const duplicated = project(); duplicated.clips.push({ ...duplicated.clips[0] });
  assert.throws(() => validateProject({ ...duplicated, sceneSelection: value }), { code: 'INVALID_SCENE_SELECTION' });
});

test('stored selection does not turn temporarily invalid draft edits into renderable clips', () => {
  const changed = project(); changed.clips[0].edit.start = 35;
  // Draft saves remain compatible; select/export actions separately enforce 30–60 seconds.
  assert.deepEqual(validateProject({ ...changed, sceneSelection: selection() }).sceneSelection, selection());
});

test('selected recommendation references must agree with their clip and the declared original', () => {
  const original = project();
  const recommended = original.clips.map((clip, index) => ({ ...clip,
    recommendationRef: { jobId: '00000000-0000-4000-8000-000000000002', resultVersion: 1, candidateId: 'event-' + index,
      inputHash: 'a'.repeat(64), sourceUploadId: source.uploadId, sourceSha256: 'b'.repeat(64) },
    edit: { ...clip.edit, candidateId: 'event-' + index },
    recommendationCandidate: { id: 'event-' + index, title: clip.title, summary: '고정 응답', reason: '계약 검증',
      start: clip.edit.start, end: clip.edit.end, score: null, evidenceKind: 'scene', evidenceIds: [], evidence: [], warnings: [] } }));
  const selected = { ...original, clips: recommended, sceneSelection: selection() };
  assert.deepEqual(validateProject(selected).sceneSelection, selection());
  for (const patch of [{ sourceUploadId: '00000000-0000-4000-8000-000000000003' },
    { candidateId: 'different' }, { sourceSha256: 'c'.repeat(64) }]) {
    const changed = structuredClone(selected); Object.assign(changed.clips[0].recommendationRef, patch);
    assert.throws(() => validateProject(changed), { code: 'INVALID_SCENE_SELECTION' });
  }
});

test('source reference is not permission: saved selection keeps owner/version boundaries on local HTTP round-trip', async () => {
  const db = openDatabase(':memory:');
  const origin = 'http://127.0.0.1:5173';
  const app = await createApp(db, { origin, secureCookies: false, rateLimit: 50 });
  const server = app.listen(0, '127.0.0.1');
  await new Promise<void>(resolve => server.once('listening', resolve));
  const address = server.address(); assert.ok(address && typeof address !== 'string');
  const base = 'http://127.0.0.1:' + address.port;
  const password = 'Test' + randomUUID().replaceAll('-', '').slice(0, 11);
  class Client {
    cookie = ''; csrf = '';
    async send(path: string, method = 'GET', body?: unknown) {
      const response = await fetch(base + path, { method, headers: { Cookie: this.cookie, Origin: origin,
        ...(method === 'GET' ? {} : { 'Content-Type': 'application/json', 'X-CSRF-Token': this.csrf }) },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
      const cookie = response.headers.get('set-cookie'); if (cookie) this.cookie = cookie.split(';')[0]!;
      const data = await response.json(); if (data.csrfToken) this.csrf = data.csrfToken;
      return { status: response.status, data };
    }
    async signup(username: string) {
      await this.send('/api/auth/csrf');
      return this.send('/api/auth/username/signup', 'POST', { username, password, name: '선택 검증', email: username + '@test.example' });
    }
  }
  try {
    const owner = new Client(), stranger = new Client();
    const signup = await owner.signup('sceneowner'); assert.equal(signup.status, 201);
    assert.equal((await stranger.signup('sceneother')).status, 201);
    const ownerId = signup.data.user.id;
    const saved = { ...project(), sceneSelection: selection() };
    assert.deepEqual(await owner.send('/api/workspace/projects', 'PUT', { ownerId, changes: [{ project: saved, revision: null }], deletes: [] }), { status: 200, data: { version: 1, revisions: { [saved.id]: 0 }, conflicts: [] } });
    const reconnected = new Client(); await reconnected.send('/api/auth/csrf');
    assert.equal((await reconnected.send('/api/auth/username/login', 'POST', { username: 'sceneowner', password })).status, 200);
    assert.deepEqual((await reconnected.send('/api/workspace')).data, { ownerId, version: 1, projects: [saved], revisions: { [saved.id]: 0 } });
    assert.equal((await stranger.send('/api/projects/' + saved.id + '/source')).status, 404);
    const replacement = { ...saved, sceneSelection: { ...selection(), clipIds: ['A', 'B'] } };
    assert.equal((await stranger.send('/api/workspace/projects', 'PUT', { ownerId, changes: [{ project: replacement, revision: 0 }], deletes: [] })).status, 409);
    assert.deepEqual((await owner.send('/api/workspace/projects', 'PUT', { ownerId, changes: [{ project: replacement, revision: null }], deletes: [] })).data.conflicts, [{ id: saved.id, reason: 'exists' }]);
    assert.equal((await owner.send('/api/workspace/projects', 'PUT', { ownerId, changes: [{ project: { ...saved, sceneSelection: { ...selection(), clipIds: ['missing'] } }, revision: 0 }], deletes: [] })).status, 400);
    assert.deepEqual((await owner.send('/api/workspace')).data, { ownerId, version: 1, projects: [saved], revisions: { [saved.id]: 0 } });
  } finally {
    await new Promise<void>(resolve => server.close(() => resolve()));
    db.close();
  }
});
