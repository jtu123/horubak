import { randomUUID } from 'node:crypto';
import type { Express } from 'express';
import { revision, type ProjectSource } from './analysis.js';
import type { Database } from './database-contract.js';
import { validateRecommendationClips } from './recommendations.js';
import { HttpError, type createSecurity } from './security.js';
import { project as validateProject, object } from './validation.js';

const MAX_VERSIONS = 100;
const MAX_VERSION_BYTES = 2 * 1024 * 1024;
type Security = ReturnType<typeof createSecurity>;
type DocumentRow = { document: string };
const missing = () => new HttpError(404, 'NOT_FOUND', '프로젝트 또는 버전을 찾을 수 없습니다.');

export function historyProject(db: Database, ownerId: string, projectId: string): DocumentRow {
  const row = db.prepare('SELECT document FROM projects WHERE owner_id=? AND id=? AND archived_at IS NULL').get(ownerId, projectId);
  if (typeof row?.document !== 'string') throw missing();
  return { document: row.document };
}

export function expectWorkspaceVersion(db: Database, ownerId: string, version: unknown) {
  if (!Number.isSafeInteger(version) || db.prepare('SELECT workspace_version FROM users WHERE id=?').get(ownerId)?.workspace_version !== version) {
    throw new HttpError(409, 'VERSION_CONFLICT', '서버에 저장된 최신 작업공간을 확인해 주세요.');
  }
}

export function insertProjectVersion(db: Database, ownerId: string, projectId: string, document: string, label: string) {
  const limits = db.prepare('SELECT COUNT(*) AS count, COALESCE(MAX(version_number),0) AS latest FROM project_versions WHERE owner_id=? AND project_id=?').get(ownerId, projectId);
  if (Number(limits?.count) >= MAX_VERSIONS || Buffer.byteLength(document, 'utf8') > MAX_VERSION_BYTES) {
    throw new HttpError(409, 'PROJECT_VERSION_LIMIT', '이 프로젝트에 더 이상 버전을 저장할 수 없어요.');
  }
  const entry = { id: randomUUID(), versionNumber: Number(limits?.latest) + 1, label, createdAt: new Date().toISOString() };
  db.prepare('INSERT INTO project_versions(id,owner_id,project_id,version_number,label,document,created_at) VALUES(?,?,?,?,?,?,?)')
    .run(entry.id, ownerId, projectId, entry.versionNumber, label, document, entry.createdAt);
  return entry;
}

export function mountProjectHistory(app: Express, db: Database, security: Security) {
  app.get('/api/projects/:id/versions', (req, res) => {
    const ownerId = security.user(req).id;
    const projectId = String(req.params.id);
    historyProject(db, ownerId, projectId);
    const versions = db.prepare('SELECT id,version_number AS versionNumber,label,created_at AS createdAt FROM project_versions WHERE owner_id=? AND project_id=? ORDER BY version_number DESC LIMIT 100').all(ownerId, projectId);
    res.json({ versions });
  });
  app.post('/api/projects/:id/versions', (req, res) => {
    const ownerId = security.user(req).id;
    const projectId = String(req.params.id);
    const body = object(req.body);
    const label = typeof body.label === 'string' ? body.label.trim().slice(0, 100) : '';
    const version = db.transaction(() => {
      expectWorkspaceVersion(db, ownerId, body.version);
      const { document } = historyProject(db, ownerId, projectId);
      return insertProjectVersion(db, ownerId, projectId, document, label);
    });
    res.status(201).json({ version });
  });
  app.post('/api/projects/:id/versions/:versionId/restore', (req, res) => {
    const ownerId = security.user(req).id;
    const projectId = String(req.params.id);
    const body = object(req.body);
    const result = db.transaction(() => {
      expectWorkspaceVersion(db, ownerId, body.version);
      const current = JSON.parse(historyProject(db, ownerId, projectId).document);
      const row = db.prepare('SELECT document FROM project_versions WHERE owner_id=? AND project_id=? AND id=?')
        .get(ownerId, projectId, String(req.params.versionId));
      if (typeof row?.document !== 'string') throw missing();
      const saved = validateProject(JSON.parse(row.document), current);
      if (saved.id !== projectId || revision(current) !== revision(saved as unknown as ProjectSource)) {
        throw new HttpError(409, 'SOURCE_CHANGED', '원본이 다른 작업 버전은 복원할 수 없어요.');
      }
      // 보관 원본은 현재 서버 상태를 따라간다.
      const restored = { ...saved, sourceUploaded: current.sourceUploaded };
      validateRecommendationClips(db, ownerId, projectId, restored);
      db.prepare('UPDATE projects SET document=?, revision=revision+1 WHERE owner_id=? AND id=? AND archived_at IS NULL').run(JSON.stringify(restored), ownerId, projectId);
      db.prepare('UPDATE users SET workspace_version=workspace_version+1 WHERE id=?').run(ownerId);
      return { project: restored, version: Number(body.version) + 1 };
    });
    res.json(result);
  });
}
