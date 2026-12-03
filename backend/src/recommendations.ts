import { createHash, randomUUID } from 'node:crypto';
import express from 'express';
import type { Express, Request } from 'express';
import type { Database } from './database-contract.js';
import { callService, ownedProject, revision } from './analysis.js';
import type { AnalysisOptions } from './analysis.js';
import { fullTrackingConfigured } from './full-tracking.js';
import { dictionary, MAX_SOURCE_SECONDS, sourceResult } from './full-tracking-contract.js';
import type { FullSource } from './full-tracking-contract.js';
import { activeRecommendation, adoptionSnapshot, recommendationInput, recommendationJob, recommendationRange, recommendationResult } from './recommendation-contract.js';
import type { RecommendationJob } from './recommendation-contract.js';
import { createSecurity, HttpError } from './security.js';

interface JobRow {
  id: string; owner_id: string; project_id: string; source_revision: string; upload_id: string;
  source_json: string; job_json: string; request_key: string; provisioned: number; created_at: string;
}
interface Control {
  pendingRun?: string | null; pendingSince?: number; cancelRequested?: boolean;
  pendingCancel?: string | null; pendingCancelSince?: number;
}
interface GroupReference { jobId: string; resultVersion: number }
interface ComparisonRow {
  source_revision: string; source_json: string; groups_json: string; version: number;
}
const changed = () => new HttpError(409, 'SOURCE_CHANGED', '원본이 변경됐습니다. 현재 원본으로 추천해 주세요.');
const missing = () => new HttpError(404, 'NOT_FOUND', '프로젝트 또는 추천 작업을 찾지 못했습니다.');
const busy = () => new HttpError(409, 'RECOMMENDATION_IN_PROGRESS', '실행 중인 추천을 중단한 뒤 원본을 변경해 주세요.');

export function mountRecommendations(app: Express, db: Database, security: ReturnType<typeof createSecurity>, options: { analysis?: AnalysisOptions; origin: string }) {
  const router = express.Router({ mergeParams: true });
  const context = (req: Request) => {
    const ownerId = security.user(req).id, projectId = String(req.params.id), project = ownedProject(db, ownerId, projectId);
    return { ownerId, projectId, project, sourceRevision: revision(project) };
  };
  type Context = ReturnType<typeof context>;
  const configured = () => { if (!fullTrackingConfigured(options.analysis)) throw new HttpError(503, 'RECOMMENDATIONS_NOT_CONFIGURED', '전체 영상 추천 저장소와 작업 서버가 아직 연결되지 않았습니다.'); };
  const provider = (action: string, input: unknown, maximum = 128 * 1024, timeout = 60000) => callService(options.analysis, '/api/recommendations/full/jobs/' + action,
    { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(input) }, timeout, maximum);
  const configuration = async () => {
    const value = await provider('config', {});
    if (typeof value.configured !== 'boolean' || value.reason !== null && (typeof value.reason !== 'string' || value.reason.length > 1000)
      || value.analysisRangeVersion !== undefined && value.analysisRangeVersion !== 0 && value.analysisRangeVersion !== 1) {
      throw new HttpError(502, 'RECOMMENDATION_RESPONSE_INVALID', '추천 연결 상태를 확인하지 못했습니다.');
    }
    return { configured: value.configured, reason: value.reason, analysisRangeVersion: value.configured && value.analysisRangeVersion === 1 ? 1 : 0 };
  };
  const sourceFor = (ctx: Context) => {
    const row = db.prepare('SELECT source_json FROM tracking_source_uploads WHERE owner_id=? AND project_id=? AND source_revision=? AND source_json IS NOT NULL ORDER BY created_at DESC,rowid DESC LIMIT 1')
      .get(ctx.ownerId, ctx.projectId, ctx.sourceRevision);
    if (!row) return null;
    const source = sourceResult(JSON.parse(String(row.source_json)));
    if (source.objectKey !== `originals/${ctx.ownerId}/${ctx.projectId}/${source.uploadId}`) throw changed();
    return source;
  };
  const requireRangeSupport = async (req: Request, ctx: Context, source: FullSource, input: ReturnType<typeof recommendationInput>) => {
    if (!input.analysisRange) return;
    const value = await configuration();
    const current = context(req);
    if (current.ownerId !== ctx.ownerId || current.sourceRevision !== ctx.sourceRevision || JSON.stringify(sourceFor(current)) !== JSON.stringify(source)) throw changed();
    if (!value.configured || value.analysisRangeVersion !== 1) {
      throw new HttpError(503, 'RECOMMENDATION_RANGE_UNSUPPORTED', '현재 분석 서버는 구간 지정 추천을 지원하지 않습니다.');
    }
  };
  const latest = (ctx: Context) => db.prepare('SELECT * FROM recommendation_jobs WHERE owner_id=? AND project_id=? ORDER BY created_at DESC,rowid DESC LIMIT 1')
    .get(ctx.ownerId, ctx.projectId) as unknown as JobRow | undefined;
  const liveRow = (row: Pick<JobRow, 'id' | 'owner_id' | 'project_id'>) => {
    const current = db.prepare('SELECT * FROM recommendation_jobs WHERE owner_id=? AND project_id=? AND id=?').get(row.owner_id, row.project_id, row.id) as unknown as JobRow | undefined;
    if (!current) throw missing();
    return current;
  };
  const bound = (ctx: Context, id: string) => {
    const row = liveRow({ id, owner_id: ctx.ownerId, project_id: ctx.projectId });
    const source = sourceFor(ctx);
    if (row.source_revision !== ctx.sourceRevision || !source || source.uploadId !== row.upload_id || JSON.stringify(source) !== row.source_json) throw changed();
    return row;
  };
  const recheck = (req: Request, ctx: Context, row: JobRow) => {
    const current = context(req);
    if (current.ownerId !== ctx.ownerId || current.sourceRevision !== ctx.sourceRevision) throw changed();
    return bound(current, row.id);
  };
  const control = (row: JobRow): Control => JSON.parse(row.job_json)._control ?? {};
  const cachedJob = (row: JobRow) => recommendationJob(JSON.parse(row.job_json), row.id, JSON.parse(row.source_json));
  const savedComparison = (ctx: Context) => db.prepare('SELECT source_revision,source_json,groups_json,version FROM recommendation_comparisons WHERE owner_id=? AND project_id=?')
    .get(ctx.ownerId, ctx.projectId) as unknown as ComparisonRow | undefined;
  const groupReferences = (value: unknown): GroupReference[] => {
    if (!Array.isArray(value) || value.length > 2) throw new HttpError(422, 'INVALID_COMPARISON', '비교할 추천 결과를 최대 두 개 선택해 주세요.');
    const seen = new Set<string>();
    return value.map(value => {
      const row = dictionary(value);
      if (Object.keys(row).length !== 2 || typeof row.jobId !== 'string' || !row.jobId.length || row.jobId.length > 200
        || !Number.isSafeInteger(row.resultVersion) || Number(row.resultVersion) < 1 || Number(row.resultVersion) > 10000) {
        throw new HttpError(422, 'INVALID_COMPARISON', '비교할 작업과 게시 결과 버전을 확인해 주세요.');
      }
      const key = JSON.stringify([row.jobId, row.resultVersion]);
      if (seen.has(key)) throw new HttpError(422, 'INVALID_COMPARISON', '서로 다른 추천 결과를 선택해 주세요.');
      seen.add(key);
      return { jobId: row.jobId, resultVersion: Number(row.resultVersion) };
    });
  };
  const checkedGroups = (ctx: Context, groups: GroupReference[]) => groups.map(ref => {
    const row = bound(ctx, ref.jobId), job = cachedJob(row);
    if (ref.resultVersion > job.resultVersion) throw new HttpError(409, 'RESULT_NOT_READY', '게시된 추천 결과를 확인해 주세요.');
    return { row, job, ref };
  });
  const comparisonValue = (ctx: Context, source: FullSource | null, row?: ComparisonRow) => {
    if (row && (!source || row.source_revision !== ctx.sourceRevision || row.source_json !== JSON.stringify(source))) throw changed();
    const groups = row ? groupReferences(JSON.parse(row.groups_json)) : [];
    checkedGroups(ctx, groups);
    return { sourceUploadId: source?.uploadId ?? null, version: row?.version ?? 0, groups };
  };
  const readPublishedResult = async (req: Request, ctx: Context, row: JobRow, job: RecommendationJob, version: number) => {
    const value = await provider('result', { jobId: row.id, resultVersion: version }, 512 * 1024);
    recheck(req, ctx, row);
    const result = recommendationResult(value, job, version);
    db.transaction(() => {
      recheck(req, ctx, row);
      const digest = snapshotHash(result);
      const manifest = db.prepare('SELECT result_sha256 FROM recommendation_manifests WHERE job_id=? AND result_version=?').get(row.id, version);
      if (manifest && manifest.result_sha256 !== digest) throw new HttpError(502, 'RECOMMENDATION_RESPONSE_INVALID', '게시된 추천 결과 목록이 변경됐습니다.');
      db.prepare('INSERT OR IGNORE INTO recommendation_manifests(job_id,result_version,result_sha256) VALUES(?,?,?)').run(row.id, version, digest);
      for (const candidate of result.candidates) {
        const digest = snapshotHash(adoptionSnapshot(candidate));
        const previous = db.prepare('SELECT snapshot_sha256 FROM recommendation_adoptions WHERE job_id=? AND result_version=? AND candidate_id=?').get(row.id, version, candidate.id);
        if (previous && previous.snapshot_sha256 !== digest) throw new HttpError(502, 'RECOMMENDATION_RESPONSE_INVALID', '게시된 추천 결과가 변경됐습니다.');
        db.prepare('INSERT OR IGNORE INTO recommendation_adoptions(job_id,result_version,candidate_id,snapshot_sha256) VALUES(?,?,?,?)').run(row.id, version, candidate.id, digest);
      }
    });
    return result;
  };
  const rememberRequest = (row: JobRow, requestKey: string) => {
    const existing = db.prepare('SELECT job_id FROM recommendation_requests WHERE owner_id=? AND project_id=? AND request_key=?').get(row.owner_id, row.project_id, requestKey);
    if (existing && existing.job_id !== row.id) throw new HttpError(409, 'IDEMPOTENCY_CONFLICT', '이 요청은 이미 다른 추천 작업에 연결됐습니다.');
    db.prepare('INSERT OR IGNORE INTO recommendation_requests(owner_id,project_id,request_key,job_id) VALUES(?,?,?,?)').run(row.owner_id, row.project_id, requestKey, row.id);
  };
  const createPayload = (row: JobRow) => { const job = cachedJob(row); return { jobId: row.id, source: job.source, input: job.input, transcript: job.transcript, tracking: job.tracking }; };
  const dependency = (ctx: Context, source: FullSource, table: 'transcript_full_jobs' | 'tracking_full_jobs') => {
    const row = db.prepare(`SELECT id,job_json,source_json FROM ${table} WHERE owner_id=? AND project_id=? ORDER BY created_at DESC,rowid DESC LIMIT 1`).get(ctx.ownerId, ctx.projectId);
    if (!row || row.source_json !== JSON.stringify(source)) return null;
    const job = JSON.parse(String(row.job_json));
    return job.state === 'completed' && typeof job.sourceSha256 === 'string' && /^[a-f0-9]{64}$/.test(job.sourceSha256) ? { jobId: String(row.id), sourceSha256: job.sourceSha256 as string } : null;
  };
  // Keep cancellation intent outside the public provider state. A late preparation
  // response must not overwrite it or start a runner after cancellation returned.
  const cache = (row: JobRow, value: RecommendationJob, provisioned = row.provisioned, change?: (value: Control) => Control) => db.transaction(() => {
    const current = liveRow(row); const existing = cachedJob(current);
    if (JSON.stringify(existing.input) !== JSON.stringify(value.input) || JSON.stringify(existing.transcript) !== JSON.stringify(value.transcript)
      || JSON.stringify(existing.tracking) !== JSON.stringify(value.tracking) || existing.inputHash && existing.inputHash !== value.inputHash
      || existing.sourceSha256 && existing.sourceSha256 !== value.sourceSha256 || value.resultVersion < existing.resultVersion) {
      throw new HttpError(502, 'RECOMMENDATION_RESPONSE_INVALID', '추천 결과가 등록한 입력과 다릅니다.');
    }
    const intent = change ? change(control(current)) : control(current);
    const ready = Math.max(current.provisioned, provisioned);
    const job = intent.cancelRequested && existing.state === 'cancelled'
      ? { ...existing, inputHash: existing.inputHash ?? value.inputHash, sourceSha256: existing.sourceSha256 ?? value.sourceSha256 }
      : intent.cancelRequested && !['cancelled', 'completed'].includes(value.state)
      ? { ...value, state: !ready || existing.state === 'cancelled' || ['failed', 'interrupted'].includes(value.state) ? 'cancelled' as const : 'cancelling' as const, error: null }
      : value;
    db.prepare('UPDATE recommendation_jobs SET job_json=?,provisioned=?,updated_at=? WHERE id=? AND owner_id=? AND project_id=?')
      .run(JSON.stringify({ ...job, _control: intent }), ready, new Date().toISOString(), row.id, row.owner_id, row.project_id);
    return job;
  });
  const pending = (id: string | null | undefined, since = 0) => Boolean(id && Date.now() - since < 5 * 60000);
  const cancelProvider = async (req: Request, ctx: Context, row: JobRow) => {
    const current = recheck(req, ctx, row), previous = control(current);
    if (!previous.cancelRequested || pending(previous.pendingCancel, previous.pendingCancelSince)) return cachedJob(current);
    const token = randomUUID();
    cache(current, cachedJob(current), current.provisioned, value => ({ ...value, pendingCancel: token, pendingCancelSince: Date.now() }));
    try {
      const reserved = recheck(req, ctx, row);
      if (control(reserved).pendingCancel !== token || !control(reserved).cancelRequested) return cachedJob(reserved);
      const value = await provider('cancel', { jobId: row.id }); recheck(req, ctx, row);
      return cache(current, recommendationJob(value, row.id, JSON.parse(row.source_json)));
    } finally {
      const remaining = liveRow(row);
      if (control(remaining).pendingCancel === token) cache(remaining, cachedJob(remaining), remaining.provisioned, value => ({ ...value, pendingCancel: null }));
    }
  };
  const refresh = async (req: Request, ctx: Context, row: JobRow) => {
    const current = recheck(req, ctx, row);
    const source = JSON.parse(current.source_json) as FullSource;
    if (!current.provisioned) return cachedJob(current);
    if (control(current).cancelRequested && activeRecommendation(cachedJob(current))) return cancelProvider(req, ctx, row);
    const value = await provider('status', { jobId: row.id }); recheck(req, ctx, row);
    return cache(current, recommendationJob(value, row.id, source));
  };
  const prepareRun = (row: JobRow) => {
    const token = randomUUID();
    cache(row, { ...cachedJob(liveRow(row)), state: 'queued', error: null }, row.provisioned, previous => {
      if (pending(previous.pendingRun, previous.pendingSince) || pending(previous.pendingCancel, previous.pendingCancelSince)) throw new HttpError(409, 'JOB_OPERATION_PENDING', '이 추천 작업의 요청을 처리 중입니다. 상태를 다시 확인해 주세요.');
      return { pendingRun: token, pendingSince: Date.now(), cancelRequested: false };
    });
    return token;
  };
  const clearPending = (row: JobRow, token: string) => {
    const current = liveRow(row);
    if (control(current).pendingRun === token) cache(current, cachedJob(current), current.provisioned, previous => ({ ...previous, pendingRun: null }));
  };
  const dispatchPrepared = async (req: Request, ctx: Context, row: JobRow, token: string, value: unknown) => {
    recheck(req, ctx, row);
    cache(row, recommendationJob(value, row.id, JSON.parse(row.source_json)), 1);
    const cancelIfRequested = async () => {
      const current = recheck(req, ctx, row);
      if (!control(current).cancelRequested) return null;
      return cancelProvider(req, ctx, current);
    };
    const cancelled = await cancelIfRequested(); if (cancelled) return cancelled;
    if (control(liveRow(row)).pendingRun !== token) return cachedJob(liveRow(row));
    await provider('dispatch', { jobId: row.id }); recheck(req, ctx, row);
    return await cancelIfRequested() ?? cachedJob(liveRow(row));
  };
  const noPendingUpload = (ctx: Context, source: FullSource) => {
    const newest = db.prepare('SELECT upload_id,source_json,session_json FROM tracking_source_uploads WHERE owner_id=? AND project_id=? AND source_revision=? ORDER BY created_at DESC,rowid DESC LIMIT 1')
      .get(ctx.ownerId, ctx.projectId, ctx.sourceRevision);
    if (newest && newest.upload_id !== source.uploadId && !newest.source_json && Date.parse(JSON.parse(String(newest.session_json)).expiresAt) > Date.now()) {
      throw new HttpError(409, 'SOURCE_UPLOAD_PENDING', '새 원본의 업로드를 완료한 뒤 추천을 시작해 주세요.');
    }
  };
  const mutation = [
    (req: Request, _res: express.Response, next: express.NextFunction) => { context(req); security.verifyMutation(req); configured(); if (!req.is('application/json')) throw new HttpError(415, 'JSON_REQUIRED', 'JSON 요청이 필요합니다.'); next(); },
    express.json({ limit: '8kb' }),
    (req: Request, _res: express.Response, next: express.NextFunction) => { if (!req.body || typeof req.body !== 'object' || Array.isArray(req.body)) throw new HttpError(400, 'INVALID_INPUT', '추천 요청 형식을 확인해 주세요.'); next(); },
  ];
  const empty = (req: Request, _res: express.Response, next: express.NextFunction) => { if (Object.keys(req.body).length) throw new HttpError(400, 'INVALID_INPUT', '빈 JSON 요청이 필요합니다.'); next(); };
  router.get('/config', async (req, res) => {
    context(req);
    if (!fullTrackingConfigured(options.analysis)) return res.json({ configured: false, reason: '분석 서버가 연결되지 않았어요.', analysisRangeVersion: 0 });
    const value = await configuration();
    context(req); res.json(value);
  });
  router.get('/jobs/latest', async (req, res) => {
    const ctx = context(req); configured(); const row = latest(ctx); const source = sourceFor(ctx);
    if (!row || row.source_revision !== ctx.sourceRevision || row.upload_id !== source?.uploadId || row.source_json !== JSON.stringify(source)) return res.json({ job: null });
    const job = await refresh(req, ctx, row);
    const previous = db.prepare("SELECT * FROM recommendation_jobs WHERE owner_id=? AND project_id=? AND source_revision=? AND upload_id=? AND source_json=? AND id<>? AND json_extract(job_json,'$.resultVersion')>0 AND json_extract(job_json,'$.state') IN ('completed','partial') ORDER BY created_at DESC,rowid DESC LIMIT 1")
      .get(ctx.ownerId, ctx.projectId, ctx.sourceRevision, source.uploadId, JSON.stringify(source), row.id) as unknown as JobRow | undefined;
    res.json({ job, previousJob: previous ? cachedJob(previous) : null });
  });
  router.get('/jobs/history', (req, res) => {
    const ctx = context(req), source = sourceFor(ctx);
    if (!source) return res.json({ jobs: [] });
    const rows = db.prepare("SELECT * FROM recommendation_jobs WHERE owner_id=? AND project_id=? AND source_revision=? AND upload_id=? AND source_json=? AND json_extract(job_json,'$.resultVersion')>0 ORDER BY created_at DESC,rowid DESC LIMIT 100")
      .all(ctx.ownerId, ctx.projectId, ctx.sourceRevision, source.uploadId, JSON.stringify(source)) as unknown as JobRow[];
    res.json({ jobs: rows.map(cachedJob) });
  });
  router.get('/comparison', (req, res) => {
    const ctx = context(req);
    res.json(comparisonValue(ctx, sourceFor(ctx), savedComparison(ctx)));
  });
  router.put('/comparison', ...mutation, async (req, res) => {
    const body = dictionary(req.body);
    if (Object.keys(body).length !== 3 || Object.keys(body).some(key => !['sourceUploadId', 'version', 'groups'].includes(key))
      || typeof body.sourceUploadId !== 'string' || !Number.isSafeInteger(body.version) || Number(body.version) < 0) {
      throw new HttpError(422, 'INVALID_COMPARISON', '비교 원본과 저장 버전을 확인해 주세요.');
    }
    const groups = groupReferences(body.groups), ctx = context(req), source = sourceFor(ctx);
    if (!source || source.uploadId !== body.sourceUploadId) throw changed();
    for (const { row, job, ref } of checkedGroups(ctx, groups)) {
      await readPublishedResult(req, ctx, row, job, ref.resultVersion);
    }
    const result = db.transaction(() => {
      const currentContext = context(req);
      if (currentContext.sourceRevision !== ctx.sourceRevision || JSON.stringify(sourceFor(currentContext)) !== JSON.stringify(source)) throw changed();
      checkedGroups(currentContext, groups);
      const previous = savedComparison(currentContext);
      const sameSource = previous?.source_revision === ctx.sourceRevision && previous.source_json === JSON.stringify(source);
      const version = sameSource ? previous!.version : 0;
      const sameGroups = sameSource && previous!.groups_json === JSON.stringify(groups);
      if (version !== body.version) {
        if (sameGroups && version === Number(body.version) + 1) return comparisonValue(currentContext, source, previous);
        throw new HttpError(409, 'COMPARISON_CHANGED', '다른 화면에서 비교 결과를 바꿨어요. 다시 불러와 주세요.');
      }
      if (sameGroups) return comparisonValue(currentContext, source, previous);
      const next = version + 1;
      db.prepare('INSERT INTO recommendation_comparisons(owner_id,project_id,source_revision,source_json,groups_json,version,updated_at) VALUES(?,?,?,?,?,?,?) ON CONFLICT(owner_id,project_id) DO UPDATE SET source_revision=excluded.source_revision,source_json=excluded.source_json,groups_json=excluded.groups_json,version=excluded.version,updated_at=excluded.updated_at')
        .run(ctx.ownerId, ctx.projectId, ctx.sourceRevision, JSON.stringify(source), JSON.stringify(groups), next, new Date().toISOString());
      return { sourceUploadId: source.uploadId, version: next, groups };
    });
    res.json(result);
  });
  router.post('/jobs', ...mutation, async (req, res) => {
    const body = dictionary(req.body);
    if (Object.keys(body).some(key => !['purpose', 'focus', 'signals', 'targetCount', 'idempotencyKey', 'analysisRange'].includes(key))) throw new HttpError(400, 'INVALID_INPUT', '목적과 추천 조건만 전달해 주세요.');
    let input: ReturnType<typeof recommendationInput>;
    try { input = recommendationInput(body); } catch { throw new HttpError(422, 'INVALID_RECOMMENDATION_INPUT', '목적·시각 신호·추천 개수와 30초 이상 분석 범위를 확인해 주세요.'); }
    const requestKey = body.idempotencyKey === undefined ? randomUUID() : body.idempotencyKey;
    if (typeof requestKey !== 'string' || !/^[A-Za-z0-9_-]{1,100}$/.test(requestKey)) throw new HttpError(422, 'INVALID_RECOMMENDATION_INPUT', '요청 식별자를 확인해 주세요.');
    const ctx = context(req), source = sourceFor(ctx);
    if (ctx.project.duration < 30 || ctx.project.duration > MAX_SOURCE_SECONDS) throw new HttpError(422, 'VIDEO_LENGTH_UNSUPPORTED', '추천은 30초 이상 10시간 이하 원본을 지원합니다.');
    if (!source) throw new HttpError(409, 'SOURCE_UPLOAD_REQUIRED', '원본 업로드를 완료한 뒤 전체 추천을 시작해 주세요.');
    try { input = recommendationInput(input, source.duration); } catch { throw new HttpError(422, 'INVALID_RECOMMENDATION_INPUT', '분석 범위는 원본 안의 30초 이상 구간이어야 합니다.'); }
    noPendingUpload(ctx, source);
    await requireRangeSupport(req, ctx, source, input);
    const previous = (db.prepare('SELECT j.* FROM recommendation_jobs j JOIN recommendation_requests r ON r.job_id=j.id WHERE r.owner_id=? AND r.project_id=? AND r.request_key=?').get(ctx.ownerId, ctx.projectId, requestKey)
      ?? db.prepare('SELECT * FROM recommendation_jobs WHERE owner_id=? AND project_id=? AND request_key=?').get(ctx.ownerId, ctx.projectId, requestKey)) as unknown as JobRow | undefined;
    if (previous) {
      if (previous.source_json !== JSON.stringify(source) || JSON.stringify(cachedJob(previous).input) !== JSON.stringify(input)) throw new HttpError(409, 'IDEMPOTENCY_CONFLICT', '이 요청으로 이미 다른 조건의 추천을 생성했습니다.');
      return res.status(202).json({ job: await refresh(req, ctx, bound(ctx, previous.id)) });
    }
    const existing = latest(ctx);
    if (existing && existing.source_revision === ctx.sourceRevision && existing.source_json === JSON.stringify(source)) {
      const job = await refresh(req, ctx, existing);
      if (activeRecommendation(job)) {
        if (JSON.stringify(job.input) !== JSON.stringify(input)) throw new HttpError(409, 'RECOMMENDATION_IN_PROGRESS', '진행 중인 추천을 취소한 뒤 조건을 바꿔 주세요.');
        rememberRequest(existing, requestKey);
        return res.status(202).json({ job });
      }
    }
    security.rate(req, 'recommendation:' + ctx.ownerId);
    const id = randomUUID(), created = new Date().toISOString(), bounds = recommendationRange(input, source.duration);
    const initial: RecommendationJob = { id, source, state: 'queued', phase: 'queued', input, inputHash: null,
      transcript: input.signals.includes('speech') ? dependency(ctx, source, 'transcript_full_jobs') : null, tracking: dependency(ctx, source, 'tracking_full_jobs'),
      processedSeconds: 0, duration: source.duration, chunkSeconds: 300, completedChunks: 0, totalChunks: Math.ceil(bounds.end / 300) - Math.floor(bounds.start / 300),
      sourceSha256: null, candidateCount: 0, resultVersion: 0, scanRanges: [], analyzedRanges: [], failedRanges: [],
      usage: { calls: 0, inputTokens: 0, outputTokens: 0, reservedUsd: 0 }, resumeAllowed: false, error: null, createdAt: created, updatedAt: created };
    const joined = db.transaction(() => {
      if (revision(ownedProject(db, ctx.ownerId, ctx.projectId)) !== ctx.sourceRevision || JSON.stringify(sourceFor(ctx)) !== JSON.stringify(source)) throw changed();
      noPendingUpload(ctx, source);
      const concurrent = latest(ctx);
      if (concurrent && concurrent.id !== existing?.id && concurrent.source_revision === ctx.sourceRevision && concurrent.source_json === JSON.stringify(source)
        && activeRecommendation(JSON.parse(concurrent.job_json))) {
        if (JSON.stringify(cachedJob(concurrent).input) !== JSON.stringify(input)) throw new HttpError(409, 'RECOMMENDATION_IN_PROGRESS', '진행 중인 추천과 조건이 다릅니다.');
        rememberRequest(concurrent, requestKey); return concurrent;
      }
      if (db.prepare("SELECT 1 FROM recommendation_jobs WHERE owner_id=? AND json_extract(job_json,'$.state') IN ('queued','running','cancelling') LIMIT 1").get(ctx.ownerId)) throw new HttpError(409, 'RECOMMENDATION_IN_PROGRESS', '계정에서 진행 중인 추천을 먼저 완료해 주세요.');
      db.prepare('INSERT INTO recommendation_jobs(id,owner_id,project_id,source_revision,upload_id,source_json,job_json,request_key,provisioned,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?,?,?,?)')
        .run(id, ctx.ownerId, ctx.projectId, ctx.sourceRevision, source.uploadId, JSON.stringify(source), JSON.stringify(initial), requestKey, 0, created, created);
      rememberRequest(liveRow({ id, owner_id: ctx.ownerId, project_id: ctx.projectId }), requestKey);
      return null;
    });
    if (joined) return res.status(202).json({ job: await refresh(req, ctx, joined) });
    const row = bound(ctx, id); const token = prepareRun(row);
    try {
      const value = await provider('create', createPayload(row)); recheck(req, ctx, row);
      const job = await dispatchPrepared(req, ctx, row, token, value); res.status(202).json({ job });
    } catch (error) {
      const current = liveRow(row);
      if (!current.provisioned && control(current).pendingRun === token) cache(row, { ...initial, state: 'failed', error: { code: 'JOB_CREATE_FAILED', message: '추천 작업을 등록하지 못했습니다. 다시 시도해 주세요.' } });
      throw error;
    } finally { clearPending(row, token); }
  });
  router.get('/jobs/:jobId', async (req, res) => { const ctx = context(req); configured(); res.json({ job: await refresh(req, ctx, bound(ctx, String(req.params.jobId))) }); });
  router.post('/jobs/:jobId/cancel', ...mutation, empty, async (req, res) => {
    const ctx = context(req), row = bound(ctx, String(req.params.jobId)), current = cachedJob(row);
    if (!activeRecommendation(current) && !control(row).pendingRun) return res.json({ job: await refresh(req, ctx, row) });
    cache(row, current, row.provisioned, previous => ({ ...previous, cancelRequested: true }));
    res.json({ job: await refresh(req, ctx, row) });
  });
  router.post('/jobs/:jobId/resume', ...mutation, empty, async (req, res) => {
    const ctx = context(req), row = bound(ctx, String(req.params.jobId));
    const stored = cachedJob(row);
    await requireRangeSupport(req, ctx, stored.source, stored.input);
    const current = await refresh(req, ctx, row);
    if (row.provisioned && !current.resumeAllowed) throw new HttpError(409, 'JOB_NOT_RESUMABLE', '현재 입력과 남은 예산으로 재개할 수 없는 추천입니다.');
    const newest = latest(ctx);
    if (newest?.id !== row.id) throw new HttpError(409, 'RECOMMENDATION_CHANGED', '최신 추천 작업을 확인해 주세요.');
    const intent = control(liveRow(row));
    if (pending(intent.pendingRun, intent.pendingSince) || pending(intent.pendingCancel, intent.pendingCancelSince)) throw new HttpError(409, 'JOB_OPERATION_PENDING', '이 추천 작업의 요청을 처리 중입니다. 상태를 다시 확인해 주세요.');
    if (row.provisioned && intent.cancelRequested) await cancelProvider(req, ctx, row);
    const token = prepareRun(row);
    try {
      const value = await provider(row.provisioned ? 'resume' : 'create', row.provisioned ? { jobId: row.id } : createPayload(row));
      res.status(202).json({ job: await dispatchPrepared(req, ctx, row, token, value) });
    } catch (error) {
      const current = liveRow(row);
      if (!current.provisioned && control(current).pendingRun === token) cache(current, { ...cachedJob(current), state: 'failed', error: { code: 'JOB_CREATE_FAILED', message: '추천 작업을 등록하지 못했습니다. 다시 시도해 주세요.' } });
      throw error;
    } finally { clearPending(row, token); }
  });
  router.get('/jobs/:jobId/result', async (req, res) => {
    const ctx = context(req), row = bound(ctx, String(req.params.jobId)), job = await refresh(req, ctx, row);
    const version = req.query.version === undefined ? job.resultVersion : typeof req.query.version === 'string' ? Number(req.query.version) : NaN;
    if (!Number.isSafeInteger(version) || version < 1 || version > job.resultVersion) throw new HttpError(409, 'RESULT_NOT_READY', '게시된 추천 결과를 확인해 주세요.');
    res.json(await readPublishedResult(req, ctx, row, job, version));
  });
  app.use('/api/recommendations/projects/:id', router);
  return {
    beforeSourceChange: async (req: Request) => {
      const ctx = context(req);
      const rows = db.prepare("SELECT * FROM recommendation_jobs WHERE owner_id=? AND project_id=? AND source_revision=? AND json_extract(job_json,'$.state') IN ('queued','running','cancelling')")
        .all(ctx.ownerId, ctx.projectId, ctx.sourceRevision) as unknown as JobRow[];
      for (const row of rows) if (activeRecommendation(await refresh(req, ctx, row))) throw busy();
    },
    assertNoReservedSourceChange: (ownerId: string, projectId: string, sourceRevision: string) => {
      if (db.prepare("SELECT 1 FROM recommendation_jobs WHERE owner_id=? AND project_id=? AND source_revision=? AND json_extract(job_json,'$.state') IN ('queued','running','cancelling') LIMIT 1")
        .get(ownerId, projectId, sourceRevision)) throw busy();
    },
  };
}

function canonical(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(canonical);
  if (value && typeof value === 'object') return Object.fromEntries(Object.entries(value).sort(([a], [b]) => a.localeCompare(b)).map(([key, item]) => [key, canonical(item)]));
  return value;
}
function snapshotHash(value: unknown) { return createHash('sha256').update(JSON.stringify(canonical(value))).digest('hex'); }

export function validateRecommendationClips(db: Database, ownerId: string, projectId: string, document: Record<string, unknown>) {
  if (!Array.isArray(document.clips)) return;
  for (const value of document.clips) {
    const clip = dictionary(value);
    if (clip.recommendationRef === undefined && clip.recommendationCandidate === undefined) continue;
    const ref = dictionary(clip.recommendationRef), snapshot = dictionary(clip.recommendationCandidate);
    if (typeof ref.jobId !== 'string' || !Number.isSafeInteger(ref.resultVersion) || typeof ref.candidateId !== 'string') throw new HttpError(400, 'INVALID_RECOMMENDATION_REFERENCE', '후보의 분석·결과 참조를 확인해 주세요.');
    const row = db.prepare('SELECT j.job_json,j.upload_id,a.snapshot_sha256 FROM recommendation_jobs j JOIN recommendation_adoptions a ON a.job_id=j.id WHERE j.owner_id=? AND j.project_id=? AND j.id=? AND a.result_version=? AND a.candidate_id=?')
      .get(ownerId, projectId, ref.jobId, ref.resultVersion as number, ref.candidateId);
    const job = row && JSON.parse(String(row.job_json));
    const transcript = ref.transcript ?? null;
    if (!row || row.upload_id !== ref.sourceUploadId || job.inputHash !== ref.inputHash || job.sourceSha256 !== ref.sourceSha256
      || JSON.stringify(canonical(job.transcript)) !== JSON.stringify(canonical(transcript)) || ref.candidateId !== snapshot.id || row.snapshot_sha256 !== snapshotHash(snapshot)) {
      throw new HttpError(409, 'RECOMMENDATION_REFERENCE_CHANGED', '저장할 후보의 원본 또는 근거가 분석 결과와 다릅니다. 후보를 다시 불러와 주세요.');
    }
  }
}
