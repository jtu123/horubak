import { createHash, randomUUID } from 'node:crypto';
import express from 'express';
import type { Express, Request, Response } from 'express';
import { ownedProject, service, type AnalysisOptions } from './analysis.js';
import { prepareRenderPayload, renderTarget } from './cloud-render.js';
import type { Database } from './database-contract.js';
import { fullTrackingConfigured } from './full-tracking.js';
import { checkedMediaConfig, MAX_RENDER_BYTES, MEDIA_PROTOCOL, record } from './media-render-contract.js';
import { historyProject } from './project-history.js';
import { recordRender, renderDisplayName } from './render-history.js';
import { renderProviderJson } from './render-transcript.js';
import { createSecurity, HttpError } from './security.js';

type Security = ReturnType<typeof createSecurity>;

/** 클립(합본은 프로젝트)마다 출력 서버에 보관하는 최근 결과 수. 넘는 오래된 결과는 파일만 지우고 기록은 남긴다. */
export const KEPT_JOB_OUTPUTS = 3;
const ACTIVE = new Set(['queued', 'running']);
const STATES = new Set(['queued', 'running', 'completed', 'failed', 'cancelled']);
const STAGES = new Set(['queued', 'encoding', 'storing', 'completed', 'failed', 'cancelled']);
const PREPARE_MS = 60_000;

interface JobRow {
  id: string; owner_id: string; project_id: string; clip_id: string | null; kind: 'single' | 'assembly';
  request_key: string; display_name: string; document: string; state: string; stage: string; progress: number;
  error_code: string | null; error_message: string | null; output_bytes: number | null; output_stored: number;
  result_id: string | null; created_at: string; updated_at: string; finished_at: string | null;
}
interface RemoteState { state: string; stage: string; progress: number; error: { code: string; message: string } | null; outputBytes: number | null }

const unreachable = () => new HttpError(502, 'MEDIA_RENDER_UNREACHABLE', '출력 서버에 연결하지 못했습니다. AI 서버가 켜져 있는지 확인한 뒤 다시 시도해 주세요.');
const identity = (row: JobRow) => ({ jobId: row.id, ownerId: row.owner_id, projectId: row.project_id });

/** 출력 서버의 작업 API 호출. 우리 서버가 정한 오류 코드·문구만 그대로 전달하고 나머지는 숨긴다. */
async function mediaJob(analysis: AnalysisOptions | undefined, path: string, input: unknown, timeout = 30_000): Promise<Record<string, unknown>> {
  const target = service(analysis);
  let response: globalThis.Response;
  try {
    response = await fetch(new URL(path, target.url), { method: 'POST', redirect: 'manual', signal: AbortSignal.timeout(timeout),
      headers: { Authorization: `Bearer ${target.token}`, 'Content-Type': 'application/json' }, body: JSON.stringify(input) });
  } catch { throw unreachable(); }
  const bytes = await response.arrayBuffer().catch(() => { throw unreachable(); });
  if (bytes.byteLength > 64 * 1024) throw new HttpError(502, 'INVALID_RENDER_RESPONSE', '출력 서버의 응답을 확인하지 못했습니다.');
  let body: unknown = null;
  try { body = JSON.parse(Buffer.from(bytes).toString('utf8')); } catch { /* 아래에서 판정한다. */ }
  if (response.status === 401 || response.status === 403) throw new HttpError(502, 'ANALYSIS_AUTH_FAILED', '출력 서버의 서비스 인증 설정을 확인해 주세요.');
  if (!response.ok) {
    const detail = body && typeof body === 'object' ? (body as { detail?: unknown }).detail : undefined;
    const code = detail && typeof detail === 'object' ? (detail as { code?: unknown }).code : undefined;
    const message = detail && typeof detail === 'object' ? (detail as { message?: unknown }).message : undefined;
    const status = [404, 409, 413, 422, 429, 503, 504].includes(response.status) ? response.status : 502;
    if (typeof code === 'string' && /^[A-Z][A-Z_]{2,59}$/.test(code) && typeof message === 'string' && message.length <= 300) {
      throw new HttpError(status, code, message, status === 503 ? 15 : undefined);
    }
    throw new HttpError(status, 'MEDIA_RENDER_FAILED', '출력 서버가 요청을 완료하지 못했습니다. 설정과 원본을 확인해 주세요.');
  }
  try { return record(body); } catch { throw new HttpError(502, 'INVALID_RENDER_RESPONSE', '출력 서버의 응답을 확인하지 못했습니다.'); }
}

function remoteState(value: Record<string, unknown>): RemoteState {
  const error = value.error === null || value.error === undefined ? null : record(value.error);
  const progress = value.progress;
  if (typeof value.state !== 'string' || !STATES.has(value.state) || typeof value.stage !== 'string' || !STAGES.has(value.stage)
    || typeof progress !== 'number' || !(progress >= 0 && progress <= 1)
    || error && (typeof error.code !== 'string' || typeof error.message !== 'string')
    || value.outputBytes !== undefined && value.outputBytes !== null && !(Number.isSafeInteger(value.outputBytes) && Number(value.outputBytes) > 0)) {
    throw new HttpError(502, 'INVALID_RENDER_RESPONSE', '출력 서버의 작업 상태를 확인하지 못했습니다.');
  }
  return { state: value.state, stage: value.stage, progress, outputBytes: (value.outputBytes as number | null | undefined) ?? null,
    error: error ? { code: String(error.code).slice(0, 60), message: String(error.message).slice(0, 300) } : null };
}

export function jobView(row: JobRow) {
  const stored = row.state === 'completed' && row.output_stored === 1 && !!row.result_id;
  return {
    id: row.id, kind: row.kind, clipId: row.clip_id, displayName: row.display_name, state: row.state, stage: row.stage,
    progress: row.progress, error: row.error_code ? { code: row.error_code, message: row.error_message ?? '' } : null,
    outputBytes: row.output_bytes, resultId: row.result_id,
    downloadUrl: stored ? `/api/projects/${encodeURIComponent(row.project_id)}/render-results/${encodeURIComponent(row.result_id!)}/download` : null,
    createdAt: row.created_at, updatedAt: row.updated_at, finishedAt: row.finished_at,
  };
}

function jobRow(db: Database, ownerId: string, projectId: string, jobId: string) {
  const row = db.prepare('SELECT * FROM render_jobs WHERE owner_id=? AND project_id=? AND id=?').get(ownerId, projectId, jobId) as unknown as JobRow | undefined;
  if (!row) throw new HttpError(404, 'RENDER_JOB_NOT_FOUND', '출력 작업을 찾을 수 없습니다. 목록을 새로고침해 주세요.');
  return row;
}

/** 출력 서버의 상태를 기록하고, 끝난 작업은 한 번만 출력 기록(render_results)과 렌더링 버전으로 남긴다. */
function applyState(db: Database, row: JobRow, remote: RemoteState) {
  const now = new Date().toISOString();
  const finished = !ACTIVE.has(remote.state);
  // 진행 중인 작업만 바꾼다: 확인부터 기록까지 await가 없어 동시에 조회해도 끝난 결과는 한 번만 기록된다.
  // (recordRender가 자체 트랜잭션을 쓰므로 바깥에서 트랜잭션을 겹치지 않는다.)
  const current = db.prepare('SELECT state FROM render_jobs WHERE id=?').get(row.id);
  if (!current || !ACTIVE.has(String(current.state))) return (db.prepare('SELECT * FROM render_jobs WHERE id=?').get(row.id) as unknown as JobRow | undefined) ?? row;
  db.prepare(`UPDATE render_jobs SET state=?,stage=?,progress=?,error_code=?,error_message=?,output_bytes=?,output_stored=?,updated_at=?,finished_at=?
    WHERE id=? AND state IN ('queued','running')`)
    .run(remote.state, remote.stage, remote.state === 'completed' ? 1 : remote.progress, remote.error?.code ?? null, remote.error?.message ?? null,
      remote.outputBytes, remote.state === 'completed' ? 1 : 0, now, finished ? now : null, row.id);
  if (finished && remote.state !== 'cancelled') {
    const result = recordRender(db, { ownerId: row.owner_id, projectId: row.project_id, clipId: row.clip_id, displayName: row.display_name,
      status: remote.state === 'completed' ? 'completed' : 'failed', totalMs: Math.max(0, Date.now() - Date.parse(row.created_at)),
      errorMessage: remote.error?.message ?? (remote.state === 'failed' ? '영상 출력에 실패했습니다.' : null),
      ...(remote.state === 'completed' ? { document: row.document } : {}) });
    db.prepare('UPDATE render_jobs SET result_id=? WHERE id=?').run(result.id, row.id);
  }
  return (db.prepare('SELECT * FROM render_jobs WHERE id=?').get(row.id) as unknown as JobRow | undefined) ?? row;
}

/** 같은 클립(합본은 프로젝트)의 완료 결과는 최근 KEPT_JOB_OUTPUTS개만 출력 서버에 남긴다. */
async function enforceRetention(db: Database, analysis: AnalysisOptions | undefined, row: JobRow) {
  const old = db.prepare(`SELECT * FROM render_jobs WHERE owner_id=? AND project_id=? AND kind=? AND clip_id IS ? AND state='completed' AND output_stored=1
    ORDER BY finished_at DESC, rowid DESC LIMIT -1 OFFSET ?`).all(row.owner_id, row.project_id, row.kind, row.clip_id, KEPT_JOB_OUTPUTS) as unknown as JobRow[];
  for (const item of old) {
    try {
      await mediaJob(analysis, '/api/media/render-jobs/discard', identity(item), 15_000);
      db.prepare('UPDATE render_jobs SET output_stored=0,updated_at=? WHERE id=?').run(new Date().toISOString(), item.id);
    } catch { /* 다음 완료 때 다시 정리한다. */ }
  }
}

async function refresh(db: Database, analysis: AnalysisOptions | undefined, row: JobRow) {
  if (!ACTIVE.has(row.state)) return row;
  let remote: RemoteState;
  try {
    remote = remoteState(await mediaJob(analysis, '/api/media/render-jobs/status', identity(row), 15_000));
  } catch (error) {
    if (!(error instanceof HttpError && error.code === 'RENDER_JOB_NOT_FOUND')) throw error;
    remote = { state: 'failed', stage: 'failed', progress: row.progress, outputBytes: null,
      error: { code: 'RENDER_JOB_NOT_FOUND', message: '출력 서버에서 작업 기록을 찾지 못했습니다. 다시 출력해 주세요.' } };
  }
  const updated = applyState(db, row, remote);
  if (updated.state === 'completed' && row.state !== 'completed') await enforceRetention(db, analysis, updated);
  return updated;
}

/** 조회가 일시적으로 실패해도 마지막으로 알던 상태와 함께 이유를 돌려준다(폴링이 계속되게). */
async function refreshedView(db: Database, analysis: AnalysisOptions | undefined, row: JobRow) {
  try { return jobView(await refresh(db, analysis, row)); }
  catch (error) {
    const warning = error instanceof HttpError ? { code: error.code, message: error.message } : { code: 'MEDIA_RENDER_UNREACHABLE', message: unreachable().message };
    return { ...jobView(row), warning };
  }
}

/** 출력 서버에 보관된 결과 영상을 내려보낸다. 보관된 결과가 아니면 false. */
export function renderJobDownloader(db: Database, analysis: AnalysisOptions | undefined) {
  return async (ownerId: string, projectId: string, resultId: string, displayName: string, res: Response) => {
    const row = db.prepare("SELECT * FROM render_jobs WHERE owner_id=? AND project_id=? AND result_id=? AND state='completed' AND output_stored=1")
      .get(ownerId, projectId, resultId) as unknown as JobRow | undefined;
    if (!row || !fullTrackingConfigured(analysis)) return false;
    const target = service(analysis);
    const abort = new AbortController();
    const close = () => { if (!res.writableEnded) abort.abort(); };
    res.once('close', close);
    let reader: ReadableStreamDefaultReader<Uint8Array> | undefined;
    try {
      const upstream = await fetch(new URL('/api/media/render-jobs/output', target.url), { method: 'POST', redirect: 'manual', signal: abort.signal,
        headers: { Authorization: `Bearer ${target.token}`, 'Content-Type': 'application/json' }, body: JSON.stringify(identity(row)) }).catch(() => { throw unreachable(); });
      reader = upstream.body?.getReader();
      const declared = Number(upstream.headers.get('X-Horubak-Render-Bytes'));
      if (upstream.status === 404 || upstream.status === 409) {
        db.prepare('UPDATE render_jobs SET output_stored=0,updated_at=? WHERE id=?').run(new Date().toISOString(), row.id);
        return false;
      }
      if (!upstream.ok || !reader || upstream.headers.get('content-type')?.split(';')[0] !== 'video/mp4' || upstream.headers.get('X-Horubak-Render-Protocol') !== MEDIA_PROTOCOL
        || !Number.isSafeInteger(declared) || declared < 1 || declared > MAX_RENDER_BYTES) throw new HttpError(502, 'INVALID_RENDER_RESPONSE', '출력 서버의 영상 응답을 확인하지 못했습니다.');
      res.attachment(displayName);
      res.set({ 'Content-Type': 'video/mp4', 'Content-Length': String(declared), 'Cache-Control': 'no-store' });
      let received = 0;
      while (true) {
        const item = await reader.read(); if (item.done) break;
        received += item.value.byteLength;
        if (received > declared) { res.destroy(); return true; }
        if (!res.write(item.value)) await new Promise<void>(done => res.once('drain', () => done()));
      }
      if (received !== declared) { res.destroy(); return true; }
      res.end();
      return true;
    } catch (error) {
      if (res.headersSent) { res.destroy(); return true; }
      throw error;
    } finally {
      res.off('close', close); await reader?.cancel().catch(() => undefined);
    }
  };
}

export function mountRenderJobs(app: Express, db: Database, security: Security, analysis?: AnalysisOptions) {
  const authenticate = (req: Request, _res: unknown, next: () => void) => { security.user(req); next(); };

  app.post('/api/projects/:id/render-jobs', authenticate, express.json({ limit: '256kb' }), security.mutation, async (req, res) => {
    const ownerId = security.user(req).id, projectId = String(req.params.id), input = record(req.body);
    if (input.kind !== 'single' && input.kind !== 'assembly') throw new HttpError(422, 'MEDIA_RENDER_INVALID', '출력 종류(single 또는 assembly)를 확인해 주세요.');
    const kind = input.kind;
    const { mode, expected, recheck } = renderTarget(db, ownerId, projectId, input, kind === 'assembly');
    if (!fullTrackingConfigured(analysis)) throw new HttpError(503, 'MEDIA_RENDER_NOT_CONFIGURED', '출력 서버가 아직 연결되지 않았습니다.');
    const abort = new AbortController();
    const timer = setTimeout(() => abort.abort(new DOMException('Render preparation deadline exceeded', 'TimeoutError')), PREPARE_MS);
    let prepared: Awaited<ReturnType<typeof prepareRenderPayload>>;
    try {
      const config = checkedMediaConfig(await renderProviderJson(analysis, '/api/media/config', undefined, abort.signal, recheck, 4096)); recheck();
      if (config.renderJobVersion !== 1) {
        throw new HttpError(422, 'UNSUPPORTED_RENDER_CAPABILITY', '출력 서버가 백그라운드 출력을 지원하지 않습니다. AI 서버를 업데이트하고 저장소 설정(TRACKING_LOCAL_DIRECTORY 또는 TRACKING_GCS_BUCKET)을 확인해 주세요.');
      }
      prepared = await prepareRenderPayload(db, analysis, input, mode, expected, recheck, abort.signal);
      await prepared.reverify(); recheck();
    } catch (error) {
      if (abort.signal.reason instanceof DOMException && abort.signal.reason.name === 'TimeoutError') throw new HttpError(504, 'MEDIA_RENDER_TIMEOUT', '출력 준비 시간이 초과됐어요. 잠시 후 다시 시도해 주세요.');
      throw error;
    } finally { clearTimeout(timer); }

    // 출력 서버에 보내는 입력이 같으면 결과도 같다: 진행 중이거나 결과가 남아 있는 같은 작업을 다시 쓴다.
    const requestKey = createHash('sha256').update(kind + '\n' + prepared.body).digest('hex');
    const clipId = kind === 'assembly' ? null : expected.clips[0]!.clipId;
    const existing = db.prepare(`SELECT * FROM render_jobs WHERE owner_id=? AND project_id=? AND request_key=?
      AND (state IN ('queued','running') OR state='completed' AND output_stored=1) ORDER BY created_at DESC, rowid DESC LIMIT 1`).get(ownerId, projectId, requestKey) as unknown as JobRow | undefined;
    if (existing) { res.status(200).json({ job: await refreshedView(db, analysis, existing), reused: true }); return; }

    security.rate(req, 'media-render:' + ownerId);
    const now = new Date().toISOString();
    const project = ownedProject(db, ownerId, projectId);
    const row: JobRow = { id: randomUUID(), owner_id: ownerId, project_id: projectId, clip_id: clipId, kind, request_key: requestKey,
      display_name: renderDisplayName(project as { clips?: unknown }, clipId, projectId), document: JSON.stringify(project),
      state: 'queued', stage: 'queued', progress: 0, error_code: null, error_message: null, output_bytes: null, output_stored: 0,
      result_id: null, created_at: now, updated_at: now, finished_at: null };
    db.prepare(`INSERT INTO render_jobs(id,owner_id,project_id,clip_id,kind,request_key,display_name,document,state,stage,progress,output_stored,created_at,updated_at)
      VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?)`).run(row.id, ownerId, projectId, clipId, kind, requestKey, row.display_name, row.document, 'queued', 'queued', 0, 0, now, now);
    let created: JobRow;
    try {
      const remote = remoteState(await mediaJob(analysis, '/api/media/render-jobs', { ...identity(row), kind, request: prepared.payload }, 30_000));
      created = applyState(db, row, remote);
    } catch (error) {
      const failure = error instanceof HttpError ? error : unreachable();
      // 작업을 만들지 못한 것도 출력 실패로 기록해 결과 화면에서 원인을 볼 수 있게 한다.
      applyState(db, row, { state: 'failed', stage: 'failed', progress: 0, outputBytes: null, error: { code: failure.code, message: failure.message } });
      throw failure;
    }
    res.status(202).json({ job: jobView(created), reused: false });
  });

  app.get('/api/projects/:id/render-jobs', async (req, res) => {
    const ownerId = security.user(req).id, projectId = String(req.params.id);
    historyProject(db, ownerId, projectId);
    const rows = db.prepare('SELECT * FROM render_jobs WHERE owner_id=? AND project_id=? ORDER BY created_at DESC, rowid DESC LIMIT 20').all(ownerId, projectId) as unknown as JobRow[];
    const jobs = await Promise.all(rows.map(row => ACTIVE.has(row.state) && fullTrackingConfigured(analysis) ? refreshedView(db, analysis, row) : jobView(row)));
    res.set('Cache-Control', 'no-store').json({ jobs });
  });

  app.get('/api/projects/:id/render-jobs/:jobId', async (req, res) => {
    const ownerId = security.user(req).id, projectId = String(req.params.id);
    historyProject(db, ownerId, projectId);
    const row = jobRow(db, ownerId, projectId, String(req.params.jobId));
    res.set('Cache-Control', 'no-store').json({ job: ACTIVE.has(row.state) && fullTrackingConfigured(analysis) ? await refreshedView(db, analysis, row) : jobView(row) });
  });

  app.post('/api/projects/:id/render-jobs/:jobId/cancel', authenticate, security.mutation, async (req, res) => {
    const ownerId = security.user(req).id, projectId = String(req.params.id);
    historyProject(db, ownerId, projectId);
    const row = jobRow(db, ownerId, projectId, String(req.params.jobId));
    if (!ACTIVE.has(row.state)) { res.json({ job: jobView(row) }); return; }
    if (!fullTrackingConfigured(analysis)) throw new HttpError(503, 'MEDIA_RENDER_NOT_CONFIGURED', '출력 서버가 아직 연결되지 않았습니다.');
    const remote = remoteState(await mediaJob(analysis, '/api/media/render-jobs/cancel', identity(row), 15_000));
    res.json({ job: jobView(applyState(db, row, remote)) });
  });
}
