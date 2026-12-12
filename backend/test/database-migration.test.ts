import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import { openDatabase } from '../src/database.js';

test('old stores rename the original table and keep only render file names', t => {
  const directory = mkdtempSync(join(tmpdir(), 'horubak-migration-'));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const path = join(directory, 'old.sqlite');
  const old = new DatabaseSync(path);
  old.exec(`CREATE TABLE tracking_source_uploads (owner_id TEXT NOT NULL, project_id TEXT NOT NULL, upload_id TEXT PRIMARY KEY NOT NULL,
      source_revision TEXT NOT NULL, filename TEXT NOT NULL, size INTEGER NOT NULL, content_type TEXT NOT NULL,
      session_json TEXT NOT NULL, source_json TEXT, created_at TEXT NOT NULL, updated_at TEXT NOT NULL);
    CREATE INDEX tracking_sources_project ON tracking_source_uploads(owner_id,project_id,source_revision);
    CREATE TABLE render_results (id TEXT PRIMARY KEY NOT NULL, owner_id TEXT NOT NULL, project_id TEXT NOT NULL, clip_id TEXT,
      version_id TEXT, filename TEXT NOT NULL, display_name TEXT NOT NULL, status TEXT NOT NULL, error_message TEXT, created_at TEXT NOT NULL);
    INSERT INTO tracking_source_uploads VALUES('u1','p1','up1','r','a.mp4',1,'video/mp4','{}',NULL,'t','t');
    INSERT INTO render_results VALUES('a','u1','p1',NULL,NULL,'D:\\capstone\\backend\\data\\originals\\rendered\\p1-123.mp4','a.mp4','completed',NULL,'t');
    INSERT INTO render_results VALUES('b','u1','p1',NULL,NULL,'/srv/data/rendered/p1-456.mp4','b.mp4','completed',NULL,'t');
    INSERT INTO render_results VALUES('c','u1','p1',NULL,NULL,'0f0e7c1a-0000-4000-8000-000000000000.mp4','c.mp4','completed',NULL,'t');`);
  old.close();
  for (let run = 0; run < 2; run++) {
    const db = openDatabase(path);
    const tables = db.prepare("SELECT name FROM sqlite_master WHERE type IN ('table','index')").all().map(row => row.name);
    assert.ok(tables.includes('project_source_uploads')); assert.ok(!tables.includes('tracking_source_uploads'));
    assert.ok(!tables.includes('tracking_sources_project')); assert.ok(tables.includes('project_source_uploads_project'));
    assert.equal(db.prepare('SELECT upload_id FROM project_source_uploads').get()?.upload_id, 'up1');
    assert.deepEqual(db.prepare('SELECT filename FROM render_results ORDER BY id').all().map(row => row.filename),
      ['p1-123.mp4', 'p1-456.mp4', '0f0e7c1a-0000-4000-8000-000000000000.mp4']);
    db.close();
  }
});

test('an empty new original table created early still receives the old rows', t => {
  const directory = mkdtempSync(join(tmpdir(), 'horubak-migration-'));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const path = join(directory, 'both.sqlite');
  openDatabase(path).close();
  const old = new DatabaseSync(path);
  // 마이그레이션 기록이 생기기 전, 새 스키마만 먼저 적용된 DB를 재현한다.
  old.exec(`DROP TABLE schema_migrations;
    CREATE TABLE tracking_source_uploads AS SELECT * FROM project_source_uploads WHERE 0;
    INSERT INTO users(id,name,email,password_hash,created_at) VALUES('u1','QA','qa@example.invalid','x','t');
    INSERT INTO projects(owner_id,id,document) VALUES('u1','p1','{}');
    INSERT INTO tracking_source_uploads VALUES('u1','p1','up1','r','a.mp4',1,'video/mp4','{}',NULL,'t','t');
    INSERT INTO tracking_source_uploads VALUES('u1','gone','up2','r','b.mp4',1,'video/mp4','{}',NULL,'t','t');`);
  old.close();
  const db = openDatabase(path);
  assert.equal(db.prepare('SELECT count(*) AS c FROM project_source_uploads').get()?.c, 1, 'rows of missing projects are not carried over');
  assert.equal(db.prepare("SELECT count(*) AS c FROM sqlite_master WHERE name='tracking_source_uploads'").get()?.c, 0);
  assert.equal(db.prepare('SELECT upload_id FROM project_source_uploads').get()?.upload_id, 'up1');
  db.close();
});

test('each migration runs once and legacy analysis tables are dropped', t => {
  const directory = mkdtempSync(join(tmpdir(), 'horubak-migration-'));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const path = join(directory, 'legacy.sqlite');
  const old = new DatabaseSync(path);
  old.exec(`CREATE TABLE project_transcripts (owner_id TEXT, project_id TEXT);
    CREATE TABLE project_tracking (owner_id TEXT, project_id TEXT);
    CREATE TABLE generated_clips (owner_id TEXT, filename TEXT);`);
  old.close();
  const db = openDatabase(path);
  const names = db.prepare("SELECT name FROM sqlite_master WHERE type='table'").all().map(row => row.name);
  for (const table of ['project_transcripts', 'project_tracking', 'generated_clips']) assert.ok(!names.includes(table), table);
  const applied = db.prepare('SELECT id FROM schema_migrations ORDER BY id').all().map(row => row.id);
  assert.deepEqual(applied, ['2026-12-11-drop-legacy-analysis', '2026-12-11-project-revision', '2026-12-11-project-source-uploads', '2026-12-11-render-file-names', '2026-12-12-project-purge-claim']);
  db.close();
  // 다시 열어도 같은 단계가 다시 실행되거나 기록이 늘지 않는다.
  const again = openDatabase(path);
  assert.equal(again.prepare('SELECT count(*) AS c FROM schema_migrations').get()?.c, 5);
  assert.ok(again.prepare('PRAGMA table_info(projects)').all().some(column => column.name === 'purge_started_at'));
  again.close();
});
