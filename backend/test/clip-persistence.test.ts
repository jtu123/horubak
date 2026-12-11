import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { test } from 'node:test';
import { openDatabase } from '../src/database.js';
import { createApp } from '../src/server.js';

const origin = 'http://127.0.0.1:5173';

test('EXT-002 실제 로컬 API: 두 클립 이름·순서·편집·추천 참조의 재접속 복원', async t => {
  const db = openDatabase(':memory:');
  const app = await createApp(db, { origin, secureCookies: false, rateLimit: 50 });
  const server = app.listen(0, '127.0.0.1');
  await new Promise<void>(resolve => server.once('listening', resolve));
  const address = server.address(); assert.ok(address && typeof address !== 'string');
  const base = 'http://127.0.0.1:' + address.port;
  const password = 'Test' + randomUUID().replaceAll('-', '').slice(0, 11);
  class Client {
    cookie = ''; csrf = '';
    async send(path: string, method = 'GET', body?: unknown) {
      const response = await fetch(base + path, {
        method, headers: { Cookie: this.cookie, Origin: origin,
          ...(method !== 'GET' ? { 'Content-Type': 'application/json', 'X-CSRF-Token': this.csrf } : {}) },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      });
      const cookie = response.headers.get('set-cookie');
      if (cookie) this.cookie = cookie.split(';')[0]!;
      const data = await response.json() as any;
      if (data.csrfToken) this.csrf = data.csrfToken;
      return { status: response.status, data };
    }
    async signup(username: string) {
      await this.send('/api/auth/csrf');
      return this.send('/api/auth/username/signup', 'POST', { username, email: username + '@test.example', name: '클립 검증', password });
    }
  }
  try {
    const owner = new Client(), stranger = new Client();
    const signup = await owner.signup('clipowner'); assert.equal(signup.status, 201);
    const ownerId = signup.data.user.id;
    assert.equal((await stranger.signup('clipother')).status, 201);
    const timestamp = '2026-12-04T00:00:00Z';
    const projectId = randomUUID(), firstId = randomUUID(), secondId = randomUUID();
    const clip = (id: string, start: number, end: number, subtitle: string, subtitleSize: number) => ({
      id, title: '새 클립', createdAt: timestamp, updatedAt: timestamp,
      edit: { candidateId: 'manual', start, end, subtitle, subtitleSize, cropX: start, layout: 'full' },
    });
    const first = clip(firstId, 10, 50, '첫 장면 자막', 22);
    const second = clip(secondId, 70, 110, '두 번째 장면 자막', 36);
    const project = { id: projectId, title: '원본 하나의 두 장면', genre: 'general', status: 'ready',
      duration: 120, progress: 100, favorite: false, source: 'file', sourceName: 'local-scenes.mp4',
      createdAt: timestamp, updatedAt: timestamp, clips: [first, second], activeClipId: secondId, edit: second.edit };
    await t.test('같은 원본의 두 클립을 서로 다른 ID와 편집값으로 저장한다', async () => {
      assert.deepEqual((await owner.send('/api/workspace')).data, { ownerId, version: 0, projects: [], revisions: {} });
      const saved = await owner.send('/api/workspace/projects', 'PUT', { ownerId, changes: [{ project, revision: null }], deletes: [] });
      assert.deepEqual(saved, { status: 200, data: { version: 1, revisions: { [projectId]: 0 }, conflicts: [] } });
      assert.deepEqual((await owner.send('/api/workspace')).data.projects, [project]);
    });

    // Fixed local adoption data tests persistence only; no provider or media analysis is invoked.
    // Keys are canonical (lexicographic), matching the existing snapshot-integrity contract.
    const evidence = { description: '로컬 고정 장면', end: 85, id: 'scene-84', kind: 'scene', start: 84 };
    const snapshot = { end: 110, evidence: [evidence], evidenceIds: ['scene-84'], evidenceKind: 'scene',
      id: 'fixed-candidate', reason: '저장 왕복 검증용', score: null, start: 70,
      summary: '합성된 후보 입력', title: '고정된 두 번째 장면', warnings: [] };
    const jobId = randomUUID(), uploadId = randomUUID(), inputHash = 'a'.repeat(64), sourceSha256 = 'b'.repeat(64);
    db.prepare(`INSERT INTO recommendation_jobs(id,owner_id,project_id,source_revision,upload_id,source_json,job_json,request_key,created_at,updated_at)
      VALUES(?,?,?,?,?,?,?,?,?,?)`).run(jobId, ownerId, projectId, 'local-fixed-source', uploadId, '{}',
      JSON.stringify({ inputHash, sourceSha256, transcript: null }), 'local-fixed-request', timestamp, timestamp);
    db.prepare('INSERT INTO recommendation_adoptions VALUES(?,?,?,?)').run(jobId, 1, snapshot.id,
      createHash('sha256').update(JSON.stringify(snapshot)).digest('hex'));
    const adopted = { ...second, title: '문제 풀이', recommendationCandidate: snapshot,
      recommendationRef: { jobId, resultVersion: 1, candidateId: snapshot.id, inputHash, sourceUploadId: uploadId, sourceSha256 } };
    const changed = { ...project, clips: [adopted, { ...first, title: '개념 설명' }], updatedAt: '2026-12-04T01:00:00Z' };
    await t.test('이름·순서를 바꾼 뒤 새 HTTP 클라이언트의 실제 로그인으로 복원한다', async () => {
      const saved = await owner.send('/api/workspace/projects', 'PUT', { ownerId, changes: [{ project: changed, revision: 0 }], deletes: [] });
      assert.deepEqual(saved, { status: 200, data: { version: 2, revisions: { [projectId]: 1 }, conflicts: [] } });
      const reconnected = new Client();
      await reconnected.send('/api/auth/csrf');
      assert.equal((await reconnected.send('/api/auth/username/login', 'POST', { username: 'clipowner', password })).status, 200);
      const restored = await reconnected.send('/api/workspace');
      assert.deepEqual(restored.data, { ownerId, version: 2, projects: [changed], revisions: { [projectId]: 1 } });
      assert.deepEqual(restored.data.projects[0].clips.map((item: { id: string }) => item.id), [secondId, firstId]);
      assert.deepEqual(restored.data.projects[0].clips[0].edit, second.edit);
      assert.deepEqual(restored.data.projects[0].clips[1].edit, first.edit);
      assert.equal(restored.data.projects[0].activeClipId, secondId);
      assert.deepEqual(restored.data.projects[0].edit, second.edit);
      assert.deepEqual(restored.data.projects[0].clips[0].recommendationRef, adopted.recommendationRef);
      assert.deepEqual(restored.data.projects[0].clips[0].recommendationCandidate, snapshot);
    });
    await t.test('다른 소유자·이전 버전의 저장이 두 클립을 덮어쓰지 못한다', async () => {
      const wrongOwner = await stranger.send('/api/workspace/projects', 'PUT', { ownerId, changes: [{ project: changed, revision: 1 }], deletes: [] });
      assert.equal(wrongOwner.status, 409); assert.equal(wrongOwner.data.code, 'WORKSPACE_ACCOUNT_CHANGED');
      // 이전 revision을 가진 창은 프로젝트를 덮어쓰거나 삭제하지 못하고 충돌만 받는다.
      const outdated = await owner.send('/api/workspace/projects', 'PUT', { ownerId, changes: [{ project, revision: 0 }], deletes: [] });
      assert.deepEqual(outdated.data, { version: 2, revisions: {}, conflicts: [{ id: projectId, reason: 'changed' }] });
      const outdatedDelete = await owner.send('/api/workspace/projects', 'PUT', { ownerId, changes: [], deletes: [{ id: projectId, revision: 0 }] });
      assert.deepEqual(outdatedDelete.data.conflicts, [{ id: projectId, reason: 'changed' }]);
      assert.deepEqual((await stranger.send('/api/workspace')).data.projects, []);
      assert.equal((await stranger.send('/api/projects/' + projectId)).status, 404);
      assert.deepEqual((await owner.send('/api/workspace')).data, { ownerId, version: 2, projects: [changed], revisions: { [projectId]: 1 } });
    });
  } finally {
    await new Promise<void>(resolve => server.close(() => resolve()));
    db.close();
  }
});
