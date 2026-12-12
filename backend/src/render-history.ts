import { randomUUID } from 'node:crypto';
import { createWriteStream, mkdirSync } from 'node:fs';
import { link, lstat, rename, rm } from 'node:fs/promises';
import { finished } from 'node:stream/promises';
import { join, resolve } from 'node:path';
import type { Express, Response } from 'express';
import type { Database } from './database-contract.js';
import { MAX_RENDER_BYTES } from './media-render-contract.js';
import { historyProject, insertProjectVersion } from './project-history.js';
import { HttpError, type createSecurity } from './security.js';

type Security = ReturnType<typeof createSecurity>;
/** 프로젝트마다 보관하는 결과 파일 수. 넘으면 기록은 남기고 파일만 보관하지 않는다. */
export const MAX_KEPT_RENDERS_PER_PROJECT = 20;
const HISTORY_FILE = /^[0-9a-f-]{36}\.mp4$/i;

/** 결과 파일 보관 위치. history는 현재 형식, legacy는 이전 버전이 쓰던 rendered 폴더. */
export interface RenderFiles { history: string; legacy: string }

export function renderFiles(uploadDirectory: string): RenderFiles {
  const root = resolve(uploadDirectory);
  const files = { history: join(root, 'render-history'), legacy: join(root, 'rendered') };
  mkdirSync(files.history, { recursive: true, mode: 0o700 });
  return files;
}

export interface RenderRecord {
  ownerId: string; projectId: string; clipId: string | null; displayName: string;
  status: 'completed' | 'failed'; errorMessage?: string | null; filename?: string;
  totalMs: number; ffmpegMs?: number;
  /** 출력에 쓴 프로젝트 문서. 성공한 출력은 이 문서를 렌더링 버전으로 남긴다. */
  document?: string;
}

export function renderDisplayName(project: { clips?: unknown }, clipId: string | null, fallback: string) {
  const clips = Array.isArray(project.clips) ? project.clips as { id?: unknown; title?: unknown }[] : [];
  const title = clipId === null ? '합본' : clips.find(clip => clip.id === clipId)?.title;
  return String(title ?? fallback).slice(0, 160).replace(/[\x00-\x1f\x7f]/g, '') + '.mp4';
}

/** 출력 결과·측정값·버전을 한 번에 기록한다. 버전 한도에 걸려도 출력 기록은 남긴다. */
export function recordRender(db: Database, entry: RenderRecord) {
  return db.transaction(() => {
    const id = randomUUID();
    let versionId: string | null = null;
    let createdAt = new Date().toISOString();
    if (entry.status === 'completed' && entry.document) {
      try {
        const version = insertProjectVersion(db, entry.ownerId, entry.projectId, entry.document, '렌더링 버전');
        versionId = version.id; createdAt = version.createdAt;
      } catch (error) {
        if (!(error instanceof HttpError && error.code === 'PROJECT_VERSION_LIMIT')) throw error;
      }
    }
    const message = entry.errorMessage ? entry.errorMessage.slice(0, 500) : null;
    db.prepare('INSERT INTO render_results(id,owner_id,project_id,clip_id,version_id,filename,display_name,status,error_message,created_at) VALUES(?,?,?,?,?,?,?,?,?,?)')
      .run(id, entry.ownerId, entry.projectId, entry.clipId, versionId, entry.filename ?? '', entry.displayName, entry.status, message, createdAt);
    db.prepare('INSERT INTO render_metrics(id,owner_id,project_id,request_id,status,total_ms,ffmpeg_ms,error_message,created_at) VALUES(?,?,?,?,?,?,?,?,?)')
      .run(id, entry.ownerId, entry.projectId, id, entry.status, entry.totalMs, entry.ffmpegMs ?? 0, message, createdAt);
    return { id, versionId, createdAt };
  });
}

function keptFileCount(db: Database, ownerId: string, projectId: string) {
  return Number(db.prepare("SELECT count(*) AS count FROM render_results WHERE owner_id=? AND project_id=? AND filename<>''").get(ownerId, projectId)?.count ?? 0);
}

/** 프로젝트 보관 한도 안이면 결과 파일 이름을 예약한다. */
export function reserveRenderFile(db: Database, files: RenderFiles | undefined, ownerId: string, projectId: string) {
  if (!files || keptFileCount(db, ownerId, projectId) >= MAX_KEPT_RENDERS_PER_PROJECT) return null;
  const filename = randomUUID() + '.mp4';
  return { filename, path: join(files.history, filename) };
}

/** 이미 만든 결과 파일을 보관 폴더에 연결한다(로컬 FFmpeg 출력). */
export async function keepRenderFile(db: Database, files: RenderFiles | undefined, ownerId: string, projectId: string, output: string) {
  const target = reserveRenderFile(db, files, ownerId, projectId);
  if (!target) return null;
  await link(output, target.path);
  return target;
}

/** 클라우드 출력처럼 스트림으로 받는 결과를 받는 동안 디스크에도 쓴다. */
export function openRenderArchive(db: Database, files: RenderFiles | undefined, ownerId: string, projectId: string) {
  const target = reserveRenderFile(db, files, ownerId, projectId);
  if (!target) return null;
  const partial = target.path + '.partial';
  const stream = createWriteStream(partial, { flags: 'wx', mode: 0o600 });
  let failed: unknown;
  stream.on('error', error => { failed = error; });
  return {
    filename: target.filename,
    write(chunk: Uint8Array) { if (!failed) stream.write(chunk); },
    async commit() {
      stream.end(); await finished(stream);
      if (failed) throw failed;
      await rename(partial, target.path);
      return target.filename;
    },
    async discard() {
      stream.destroy();
      await finished(stream).catch(() => undefined);
      await rm(partial, { force: true });
      await rm(target.path, { force: true });
    },
  };
}
export type RenderArchive = NonNullable<ReturnType<typeof openRenderArchive>>;

/** 출력 서버에 보관된 결과를 내려보내는 함수(백그라운드 출력). 해당 결과가 아니면 false. */
export type RemoteRenderDownload = (ownerId: string, projectId: string, resultId: string, displayName: string, res: Response) => Promise<boolean>;

export function mountRenderHistory(app: Express, db: Database, security: Security, files?: RenderFiles, remote?: RemoteRenderDownload) {
  app.get('/api/projects/:id/render-results', (req, res) => {
    const user = security.user(req);
    const id = String(req.params.id);
    historyProject(db, user.id, id);
    const results = db.prepare(`SELECT id,clip_id AS clipId,version_id AS versionId,display_name AS displayName,status,error_message AS errorMessage,created_at AS createdAt,filename,
      EXISTS(SELECT 1 FROM render_jobs j WHERE j.owner_id=render_results.owner_id AND j.project_id=render_results.project_id AND j.result_id=render_results.id AND j.output_stored=1) AS stored
      FROM render_results WHERE owner_id=? AND project_id=? ORDER BY created_at DESC LIMIT 50`).all(user.id, id);
    res.json({ results: results.map(({ filename, stored, ...row }) => ({ ...row,
      // 파일을 보관하지 않은 출력(보관 한도 초과, 오래되어 정리된 결과)은 다운로드 주소 없이 기록만 보여준다.
      downloadUrl: row.status === 'completed' && (files && filename || remote && Number(stored) === 1) ? `/api/projects/${encodeURIComponent(id)}/render-results/${encodeURIComponent(String(row.id))}/download` : null })) });
  });
  app.get('/api/projects/:id/render-results/:resultId/download', async (req, res, next) => {
    const user = security.user(req);
    const id = String(req.params.id);
    historyProject(db, user.id, id);
    const row = db.prepare("SELECT filename,display_name FROM render_results WHERE owner_id=? AND project_id=? AND id=? AND status='completed'").get(user.id, id, String(req.params.resultId));
    const filename = typeof row?.filename === 'string' ? row.filename : '';
    if (row && !filename && remote && await remote(user.id, id, String(req.params.resultId), String(row.display_name), res)) return;
    const legacy = filename.startsWith(id + '-') && /^\d+\.mp4$/.test(filename.slice(id.length + 1));
    const root = !files ? '' : HISTORY_FILE.test(filename) ? files.history : legacy ? files.legacy : '';
    const file = root ? await lstat(join(root, filename)).catch(() => null) : null;
    if (!root || !file?.isFile() || file.size <= 0 || file.size > MAX_RENDER_BYTES) {
      throw new HttpError(404, 'NOT_FOUND', '다운로드할 결과 영상을 찾을 수 없습니다. 다시 출력해 주세요.');
    }
    res.download(filename, String(row!.display_name), { root }, error => { if (error && !res.headersSent) next(error); });
  });
  app.get('/api/projects/:id/render-metrics', (req, res) => {
    const user = security.user(req);
    const id = String(req.params.id);
    historyProject(db, user.id, id);
    const metrics = db.prepare('SELECT request_id AS requestId,status,total_ms AS totalMs,ffmpeg_ms AS ffmpegMs,error_message AS errorMessage,created_at AS createdAt FROM render_metrics WHERE owner_id=? AND project_id=? ORDER BY created_at DESC LIMIT 50').all(user.id, id);
    res.json({ metrics });
  });
}
