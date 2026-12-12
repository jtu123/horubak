import { rm } from 'node:fs/promises';
import { basename, join, resolve } from 'node:path';
import { audit, type Database } from './database-contract.js';
import { callService, type AnalysisOptions } from './analysis.js';
import { fullTrackingConfigured } from './full-tracking.js';
import { renderFiles } from './render-history.js';

/**
 * 삭제(보관)된 프로젝트는 PROJECT_RETENTION_DAYS 동안 복구할 수 있고, 그 뒤 영구 정리된다.
 * - AI 저장소: 원본, 업로드 기록, 전사·추적·추천·정보 분석 작업 결과
 * - 로컬 디스크: 로컬 원본과 출력 결과 파일
 * - DB: projects 행을 지우면 연결된 테이블은 ON DELETE CASCADE로 함께 지워진다.
 * 내용 기반 공유 캐시(source-events/)는 다른 프로젝트도 쓰므로 지우지 않는다.
 */
export const DEFAULT_PROJECT_RETENTION_DAYS = 7;
const PURGE_BATCH = 20;
const PURGE_INTERVAL_MS = 6 * 60 * 60 * 1000;
const ACTIVE_JOB_STATES = "('queued','running','cancelling')";
const JOB_TABLES = {
  tracking: 'tracking_full_jobs',
  transcript: 'transcript_full_jobs',
  recommendation: 'recommendation_jobs',
  information: 'information_full_jobs',
} as const;

export interface PurgeOptions {
  retentionDays?: number;
  analysis?: AnalysisOptions;
  /** 로컬 원본·출력 파일이 있는 UPLOAD_DIR. Worker처럼 로컬 파일이 없으면 생략한다. */
  uploadDirectory?: string;
  now?: Date;
}

export interface PurgeResult { purged: string[]; skipped: Array<{ id: string; reason: string }> }

export function retentionDays(value: string | undefined) {
  if (value === undefined || value.trim() === '') return DEFAULT_PROJECT_RETENTION_DAYS;
  const days = Number(value);
  // 0은 자동 영구 삭제를 끈다는 뜻이다.
  return Number.isInteger(days) && days >= 0 && days <= 3650 ? days : DEFAULT_PROJECT_RETENTION_DAYS;
}

type Row = Record<string, unknown>;
const ids = (rows: Row[], key: string) => rows.map(row => String(row[key]));

export async function purgeArchivedProjects(db: Database, options: PurgeOptions = {}): Promise<PurgeResult> {
  const days = options.retentionDays ?? DEFAULT_PROJECT_RETENTION_DAYS;
  const result: PurgeResult = { purged: [], skipped: [] };
  if (days <= 0) return result;
  const cutoff = new Date((options.now ?? new Date()).getTime() - days * 86_400_000).toISOString();
  const candidates = db.prepare(`SELECT owner_id, id, archived_at FROM projects
    WHERE archived_at IS NOT NULL AND archived_at < ? ORDER BY archived_at LIMIT ?`).all(cutoff, PURGE_BATCH) as Array<{ owner_id: string; id: string; archived_at: string }>;

  for (const project of candidates) {
    const owner = project.owner_id; const id = project.id;
    const skip = (reason: string) => { result.skipped.push({ id, reason }); };
    const active = Object.values(JOB_TABLES).some(table => db.prepare(`SELECT 1 FROM ${table}
      WHERE owner_id=? AND project_id=? AND json_extract(job_json,'$.state') IN ${ACTIVE_JOB_STATES} LIMIT 1`).get(owner, id));
    if (active) { skip('ACTIVE_JOB'); continue; }

    const uploadIds = ids(db.prepare('SELECT upload_id FROM project_source_uploads WHERE owner_id=? AND project_id=?').all(owner, id), 'upload_id');
    const jobs = Object.fromEntries(Object.entries(JOB_TABLES).map(([kind, table]) =>
      [kind, ids(db.prepare(`SELECT id FROM ${table} WHERE owner_id=? AND project_id=?`).all(owner, id), 'id')])) as Record<keyof typeof JOB_TABLES, string[]>;
    const cloudData = uploadIds.length > 0 || Object.values(jobs).some(list => list.length > 0);
    if (cloudData && !fullTrackingConfigured(options.analysis)) { skip('STORAGE_NOT_CONFIGURED'); continue; }
    // Commit the irreversible boundary before external I/O. A failed/partial purge
    // keeps this claim across restarts so an already-deleted source cannot be restored.
    const claimed = db.transaction(() => {
      const current = db.prepare('SELECT archived_at FROM projects WHERE owner_id=? AND id=?').get(owner, id);
      if (!current || current.archived_at !== project.archived_at) return false;
      db.prepare('UPDATE projects SET purge_started_at=COALESCE(purge_started_at,?) WHERE owner_id=? AND id=?')
        .run(new Date().toISOString(), owner, id);
      return true;
    });
    if (!claimed) { skip('RESTORED'); continue; }
    if (cloudData || fullTrackingConfigured(options.analysis)) {
      try {
        await callService(options.analysis, '/api/full-tracking/projects/purge', {
          method: 'POST', headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ ownerId: owner, projectId: id, uploadIds, jobs }),
        }, 120_000, 16 * 1024);
      } catch {
        // 저장소 정리가 실패하면 DB 기록을 남겨 다음 주기에 다시 시도한다.
        skip('STORAGE_PURGE_FAILED'); continue;
      }
    }

    const localFiles: string[] = [];
    if (options.uploadDirectory) {
      const root = resolve(options.uploadDirectory);
      const renders = renderFiles(root);
      const source = db.prepare('SELECT filename FROM project_sources WHERE owner_id=? AND project_id=?').get(owner, id) as { filename: string } | undefined;
      if (source) localFiles.push(join(root, 'files', basename(source.filename)));
      for (const name of ids(db.prepare('SELECT filename FROM render_results WHERE owner_id=? AND project_id=?').all(owner, id), 'filename')) {
        const file = basename(name);
        if (file) localFiles.push(join(renders.history, file), join(renders.legacy, file));
      }
    }

    // Keep the file names and claim for retry if any local deletion fails.
    try { await Promise.all(localFiles.map(file => rm(file, { force: true }))); }
    catch { skip('LOCAL_PURGE_FAILED'); continue; }
    const deleted = db.transaction(() => {
      const current = db.prepare('SELECT archived_at FROM projects WHERE owner_id=? AND id=?').get(owner, id) as { archived_at: string | null } | undefined;
      if (!current || current.archived_at !== project.archived_at) return false;
      db.prepare('DELETE FROM projects WHERE owner_id=? AND id=?').run(owner, id);
      audit(db, null, 'project.purge', id, `retention:${days}d`);
      return true;
    });
    if (!deleted) { skip('RESTORED'); continue; }
    result.purged.push(id);
  }
  return result;
}

/** Node 서버용 주기 실행: 시작 1분 뒤 한 번, 이후 6시간마다. 프로세스 종료를 막지 않는다. */
export function scheduleProjectPurge(db: Database, options: PurgeOptions) {
  if ((options.retentionDays ?? DEFAULT_PROJECT_RETENTION_DAYS) <= 0) return () => undefined;
  let running = false;
  const run = async () => {
    if (running) return;
    running = true;
    try {
      const { purged, skipped } = await purgeArchivedProjects(db, options);
      if (purged.length || skipped.length) console.log('project_purge', { purged: purged.length, skipped: skipped.map(item => item.reason) });
    } catch (error) {
      console.warn('project_purge_failed', { errorName: error instanceof Error ? error.name : 'UnknownError' });
    } finally { running = false; }
  };
  const first = setTimeout(run, 60_000); first.unref();
  const timer = setInterval(run, PURGE_INTERVAL_MS); timer.unref();
  return () => { clearTimeout(first); clearInterval(timer); };
}

export const PROJECT_PURGE_INTERVAL_MS = PURGE_INTERVAL_MS;
