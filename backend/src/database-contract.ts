import { randomUUID } from 'node:crypto';

export interface UserRow {
  id: string; name: string; email: string; password_hash: string;
  role: 'user' | 'admin'; status: 'active' | 'suspended';
  created_at: string; last_login_at: string | null; workspace_version: number;
}

export type SqlValue = string | number | null;
type SqlRow = Record<string, unknown>;

export interface Database {
  prepare(sql: string): {
    get(...values: SqlValue[]): SqlRow | undefined;
    all(...values: SqlValue[]): SqlRow[];
    run(...values: SqlValue[]): void;
  };
  transaction<T>(run: () => T): T;
}

export function audit(db: Database, actor: string | null, action: string, target: string, reason = '') {
  db.prepare('INSERT INTO audit_log(id,actor_id,action,target_id,reason,created_at) VALUES(?,?,?,?,?,?)')
    .run(randomUUID(), actor, action, target, reason, new Date().toISOString());
}

export function publicUser(row: UserRow, username?: string) {
  return { id: row.id, name: row.name, email: row.email, role: row.role, guest: false as const, ...(username && { username }) };
}

const tableExists = (db: Database, name: string) =>
  !!db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?").get(name);

/** Run before DATABASE_SCHEMA. Every step is idempotent so old and new stores converge. */
export function migrateDatabase(db: Database) {
  // 원본 보관 테이블은 추적 전용이 아니라 전사·추천·정보 분석·출력이 함께 쓰는 단일 원본 저장소다.
  if (tableExists(db, 'tracking_source_uploads')) {
    if (!tableExists(db, 'project_source_uploads')) db.prepare('ALTER TABLE tracking_source_uploads RENAME TO project_source_uploads').run();
    else {
      // 새 스키마가 먼저 빈 테이블을 만든 경우: 기존 행을 옮긴 뒤 옛 테이블을 지운다.
      db.prepare(`INSERT OR IGNORE INTO project_source_uploads(owner_id,project_id,upload_id,source_revision,filename,size,content_type,session_json,source_json,created_at,updated_at)
        SELECT owner_id,project_id,upload_id,source_revision,filename,size,content_type,session_json,source_json,created_at,updated_at FROM tracking_source_uploads t
        WHERE EXISTS(SELECT 1 FROM projects p WHERE p.owner_id=t.owner_id AND p.id=t.project_id)`).run();
      db.prepare('DROP TABLE tracking_source_uploads').run();
    }
  }
  db.prepare('DROP INDEX IF EXISTS tracking_sources_project').run();
  // 출력 결과는 PC마다 다른 절대경로 대신 보관 폴더 안의 파일 이름만 저장한다.
  if (tableExists(db, 'render_results')) {
    const rows = db.prepare("SELECT id, filename FROM render_results WHERE instr(filename,'/')>0 OR instr(filename,'\\')>0").all();
    for (const row of rows) {
      const name = String(row.filename).split(/[\\/]/).pop() ?? '';
      db.prepare('UPDATE render_results SET filename=? WHERE id=?').run(name, String(row.id));
    }
  }
}

export const DATABASE_SCHEMA = `
  CREATE TABLE IF NOT EXISTS information_full_jobs (
    id TEXT PRIMARY KEY, owner_id TEXT NOT NULL, project_id TEXT NOT NULL, source_revision TEXT NOT NULL,
    source_json TEXT NOT NULL CHECK(json_valid(source_json)), job_json TEXT NOT NULL CHECK(json_valid(job_json)),
    provisioned INTEGER NOT NULL DEFAULT 0, created_at TEXT NOT NULL, updated_at TEXT NOT NULL,
    FOREIGN KEY(owner_id,project_id) REFERENCES projects(owner_id,id) ON DELETE CASCADE
  );
  CREATE INDEX IF NOT EXISTS information_jobs_project ON information_full_jobs(owner_id,project_id,source_revision,created_at);
  CREATE TABLE IF NOT EXISTS information_window_digests (
    job_id TEXT NOT NULL REFERENCES information_full_jobs(id) ON DELETE CASCADE,
    start_seconds INTEGER NOT NULL, digest TEXT NOT NULL, PRIMARY KEY(job_id,start_seconds)
  );
  CREATE TABLE IF NOT EXISTS information_analysis_origins (
    analysis_id TEXT PRIMARY KEY REFERENCES information_analyses(id) ON DELETE CASCADE,
    job_id TEXT NOT NULL REFERENCES information_full_jobs(id) ON DELETE CASCADE,
    windows_json TEXT NOT NULL CHECK(json_valid(windows_json))
  );
  CREATE TABLE IF NOT EXISTS information_analyses (
    id TEXT PRIMARY KEY, owner_id TEXT NOT NULL, project_id TEXT NOT NULL, clip_id TEXT NOT NULL,
    fingerprint TEXT NOT NULL, result_json TEXT NOT NULL CHECK(json_valid(result_json)), created_at TEXT NOT NULL,
    FOREIGN KEY(owner_id, project_id) REFERENCES projects(owner_id,id) ON DELETE CASCADE,
    UNIQUE(owner_id,project_id,clip_id,fingerprint)
  );
  CREATE TABLE IF NOT EXISTS users (
    id TEXT PRIMARY KEY, name TEXT NOT NULL, email TEXT NOT NULL UNIQUE COLLATE NOCASE,
    password_hash TEXT NOT NULL, role TEXT NOT NULL DEFAULT 'user' CHECK(role IN ('user','admin')),
    status TEXT NOT NULL DEFAULT 'active' CHECK(status IN ('active','suspended')),
    created_at TEXT NOT NULL, last_login_at TEXT, workspace_version INTEGER NOT NULL DEFAULT 0
  );
  CREATE TABLE IF NOT EXISTS password_usernames (
    user_id TEXT PRIMARY KEY NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    username TEXT NOT NULL UNIQUE COLLATE NOCASE,
    CHECK(length(username) BETWEEN 3 AND 24 AND username GLOB '[a-z0-9]*' AND username NOT GLOB '*[^a-z0-9_]*')
  );
  CREATE TABLE IF NOT EXISTS sessions (
    token_hash TEXT PRIMARY KEY, user_id TEXT REFERENCES users(id) ON DELETE CASCADE,
    csrf TEXT NOT NULL, expires_at INTEGER NOT NULL
  );
  CREATE INDEX IF NOT EXISTS sessions_user ON sessions(user_id);
  CREATE INDEX IF NOT EXISTS sessions_expiry ON sessions(expires_at);
  CREATE TABLE IF NOT EXISTS social_identities (
    provider TEXT NOT NULL, client_id TEXT NOT NULL, subject TEXT NOT NULL,
    user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    PRIMARY KEY(provider, client_id, subject)
  );
  CREATE TABLE IF NOT EXISTS social_login_flows (
    state_hash TEXT PRIMARY KEY, provider TEXT NOT NULL, browser_hash TEXT NOT NULL,
    session_hash TEXT NOT NULL REFERENCES sessions(token_hash) ON DELETE CASCADE,
    nonce TEXT NOT NULL, verifier TEXT NOT NULL, expires_at INTEGER NOT NULL
  );
  CREATE INDEX IF NOT EXISTS social_login_flows_session ON social_login_flows(session_hash, provider);
  CREATE INDEX IF NOT EXISTS social_login_flows_expiry ON social_login_flows(expires_at);
  CREATE TABLE IF NOT EXISTS projects (
    owner_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    id TEXT NOT NULL, document TEXT NOT NULL CHECK(json_valid(document)),
    archived_at TEXT, PRIMARY KEY(owner_id,id)
  );
  CREATE TABLE IF NOT EXISTS project_sources (
    owner_id TEXT NOT NULL, project_id TEXT NOT NULL, filename TEXT NOT NULL,
    PRIMARY KEY(owner_id, project_id),
    FOREIGN KEY(owner_id, project_id) REFERENCES projects(owner_id, id) ON DELETE CASCADE
  );
  CREATE TABLE IF NOT EXISTS project_transcripts (
    owner_id TEXT NOT NULL, project_id TEXT NOT NULL, source_revision TEXT NOT NULL,
    source_sha256 TEXT NOT NULL, segments TEXT NOT NULL CHECK(json_valid(segments)),
    updated_at TEXT NOT NULL, PRIMARY KEY(owner_id, project_id),
    FOREIGN KEY(owner_id, project_id) REFERENCES projects(owner_id, id) ON DELETE CASCADE
  );
  CREATE TABLE IF NOT EXISTS project_tracking (
    owner_id TEXT NOT NULL, project_id TEXT NOT NULL, analysis_id TEXT NOT NULL,
    source_revision TEXT NOT NULL, source_sha256 TEXT NOT NULL,
    result_json TEXT NOT NULL CHECK(json_valid(result_json)),
    selections_json TEXT NOT NULL CHECK(json_valid(selections_json)), updated_at TEXT NOT NULL,
    PRIMARY KEY(owner_id, project_id),
    FOREIGN KEY(owner_id, project_id) REFERENCES projects(owner_id, id) ON DELETE CASCADE
  );
  CREATE TABLE IF NOT EXISTS project_versions (
    id TEXT PRIMARY KEY NOT NULL, owner_id TEXT NOT NULL, project_id TEXT NOT NULL,
    version_number INTEGER NOT NULL, label TEXT NOT NULL DEFAULT '', document TEXT NOT NULL CHECK(json_valid(document)),
    created_at TEXT NOT NULL,
    UNIQUE(owner_id, project_id, version_number),
    FOREIGN KEY(owner_id, project_id) REFERENCES projects(owner_id, id) ON DELETE CASCADE
  );
  CREATE INDEX IF NOT EXISTS project_versions_project ON project_versions(owner_id,project_id,created_at);
  CREATE TABLE IF NOT EXISTS render_results (
    id TEXT PRIMARY KEY NOT NULL, owner_id TEXT NOT NULL, project_id TEXT NOT NULL, clip_id TEXT,
    version_id TEXT, filename TEXT NOT NULL, display_name TEXT NOT NULL, status TEXT NOT NULL,
    error_message TEXT, created_at TEXT NOT NULL,
    FOREIGN KEY(owner_id, project_id) REFERENCES projects(owner_id, id) ON DELETE CASCADE,
    FOREIGN KEY(version_id) REFERENCES project_versions(id) ON DELETE SET NULL
  );
    CREATE TABLE IF NOT EXISTS render_metrics (
    id TEXT PRIMARY KEY NOT NULL,
    owner_id TEXT NOT NULL,
    project_id TEXT NOT NULL,
    request_id TEXT NOT NULL,
    status TEXT NOT NULL,
    total_ms REAL NOT NULL DEFAULT 0,
    ffmpeg_ms REAL NOT NULL DEFAULT 0,
    error_message TEXT,
    created_at TEXT NOT NULL,
    FOREIGN KEY(owner_id, project_id)
      REFERENCES projects(owner_id, id)
      ON DELETE CASCADE
  );
  CREATE INDEX IF NOT EXISTS render_metrics_project
    ON render_metrics(owner_id, project_id, created_at);
  CREATE INDEX IF NOT EXISTS render_results_project ON render_results(owner_id,project_id,created_at);
  CREATE TABLE IF NOT EXISTS project_source_uploads (
    owner_id TEXT NOT NULL, project_id TEXT NOT NULL, upload_id TEXT PRIMARY KEY NOT NULL,
    source_revision TEXT NOT NULL, filename TEXT NOT NULL, size INTEGER NOT NULL, content_type TEXT NOT NULL,
    session_json TEXT NOT NULL CHECK(json_valid(session_json)), source_json TEXT CHECK(source_json IS NULL OR json_valid(source_json)),
    created_at TEXT NOT NULL, updated_at TEXT NOT NULL,
    FOREIGN KEY(owner_id, project_id) REFERENCES projects(owner_id, id) ON DELETE CASCADE
  );
  CREATE INDEX IF NOT EXISTS project_source_uploads_project ON project_source_uploads(owner_id,project_id,source_revision);
  CREATE TABLE IF NOT EXISTS tracking_full_jobs (
    id TEXT PRIMARY KEY NOT NULL, owner_id TEXT NOT NULL, project_id TEXT NOT NULL,
    source_revision TEXT NOT NULL, upload_id TEXT NOT NULL,
    source_json TEXT NOT NULL CHECK(json_valid(source_json)), job_json TEXT NOT NULL CHECK(json_valid(job_json)),
    provisioned INTEGER NOT NULL DEFAULT 0, created_at TEXT NOT NULL, updated_at TEXT NOT NULL,
    FOREIGN KEY(owner_id, project_id) REFERENCES projects(owner_id, id) ON DELETE CASCADE
  );
  CREATE INDEX IF NOT EXISTS tracking_jobs_project ON tracking_full_jobs(owner_id,project_id,created_at);
  CREATE TABLE IF NOT EXISTS transcript_full_jobs (
    id TEXT PRIMARY KEY NOT NULL, owner_id TEXT NOT NULL, project_id TEXT NOT NULL,
    source_revision TEXT NOT NULL, upload_id TEXT NOT NULL,
    source_json TEXT NOT NULL CHECK(json_valid(source_json)), job_json TEXT NOT NULL CHECK(json_valid(job_json)),
    provisioned INTEGER NOT NULL DEFAULT 0, created_at TEXT NOT NULL, updated_at TEXT NOT NULL,
    FOREIGN KEY(owner_id, project_id) REFERENCES projects(owner_id, id) ON DELETE CASCADE
  );
  CREATE INDEX IF NOT EXISTS transcript_jobs_project ON transcript_full_jobs(owner_id,project_id,created_at);
  CREATE TABLE IF NOT EXISTS recommendation_jobs (
    id TEXT PRIMARY KEY NOT NULL, owner_id TEXT NOT NULL, project_id TEXT NOT NULL,
    source_revision TEXT NOT NULL, upload_id TEXT NOT NULL,
    source_json TEXT NOT NULL CHECK(json_valid(source_json)), job_json TEXT NOT NULL CHECK(json_valid(job_json)),
    request_key TEXT NOT NULL, provisioned INTEGER NOT NULL DEFAULT 0, created_at TEXT NOT NULL, updated_at TEXT NOT NULL,
    FOREIGN KEY(owner_id, project_id) REFERENCES projects(owner_id, id) ON DELETE CASCADE,
    UNIQUE(owner_id,project_id,request_key)
  );
  CREATE INDEX IF NOT EXISTS recommendation_jobs_project ON recommendation_jobs(owner_id,project_id,created_at);
  CREATE TABLE IF NOT EXISTS recommendation_requests (
    owner_id TEXT NOT NULL, project_id TEXT NOT NULL, request_key TEXT NOT NULL,
    job_id TEXT NOT NULL REFERENCES recommendation_jobs(id) ON DELETE CASCADE,
    PRIMARY KEY(owner_id,project_id,request_key)
  );
  CREATE TABLE IF NOT EXISTS recommendation_adoptions (
    job_id TEXT NOT NULL REFERENCES recommendation_jobs(id) ON DELETE CASCADE,
    result_version INTEGER NOT NULL, candidate_id TEXT NOT NULL,
    snapshot_sha256 TEXT NOT NULL, PRIMARY KEY(job_id,result_version,candidate_id)
  );
  CREATE TABLE IF NOT EXISTS recommendation_manifests (
    job_id TEXT NOT NULL REFERENCES recommendation_jobs(id) ON DELETE CASCADE,
    result_version INTEGER NOT NULL, result_sha256 TEXT NOT NULL,
    PRIMARY KEY(job_id,result_version)
  );
  CREATE TABLE IF NOT EXISTS recommendation_comparisons (
    owner_id TEXT NOT NULL, project_id TEXT NOT NULL,
    source_revision TEXT NOT NULL, source_json TEXT NOT NULL CHECK(json_valid(source_json)),
    groups_json TEXT NOT NULL CHECK(json_valid(groups_json)), version INTEGER NOT NULL,
    updated_at TEXT NOT NULL, PRIMARY KEY(owner_id,project_id),
    FOREIGN KEY(owner_id,project_id) REFERENCES projects(owner_id,id) ON DELETE CASCADE
  );
  CREATE TABLE IF NOT EXISTS tracking_full_selections (
    job_id TEXT NOT NULL REFERENCES tracking_full_jobs(id) ON DELETE CASCADE,
    scene_id TEXT NOT NULL, track_id TEXT NOT NULL, updated_at TEXT NOT NULL,
    PRIMARY KEY(job_id,scene_id)
  );
  CREATE TABLE IF NOT EXISTS audit_log (
    id TEXT PRIMARY KEY, actor_id TEXT REFERENCES users(id), action TEXT NOT NULL,
    target_id TEXT NOT NULL, reason TEXT NOT NULL DEFAULT '', created_at TEXT NOT NULL
  );
  CREATE TABLE IF NOT EXISTS rate_limits (
    key TEXT PRIMARY KEY, attempts INTEGER NOT NULL, reset_at INTEGER NOT NULL
  );
`;
