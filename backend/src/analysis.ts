import { createHash, randomUUID } from 'node:crypto';
import express from 'express';
import type { Express } from 'express';
import type { Database } from './database-contract.js';
import { createSecurity, HttpError } from './security.js';
import { naturalEditCommand, naturalEditRequest } from './natural-edit-contract.js';

export interface AnalysisOptions { baseUrl?: string; serviceToken?: string; fullTrackingEnabled?: boolean }
export interface ProjectSource { source: string; sourceName: string; duration: number; fileSize?: number; sourceUrl?: string; sportsSampleId?: string }
type Security = ReturnType<typeof createSecurity>;
const MAX_RESPONSE_BYTES = 2 * 1024 * 1024;

export function analysisConfigured(options?: AnalysisOptions) {
  return Boolean(options?.baseUrl && options.serviceToken && options.serviceToken.length >= 32);
}

export function service(options?: AnalysisOptions) {
  if (!analysisConfigured(options)) throw new HttpError(503, 'ANALYSIS_NOT_CONFIGURED', '분석 서버가 아직 연결되지 않았습니다.');
  let url: URL;
  try { url = new URL(options!.baseUrl!); }
  catch { throw new HttpError(503, 'ANALYSIS_CONFIG_INVALID', '분석 서버 연결 설정을 확인해 주세요.'); }
  if ((url.protocol !== 'https:' && !(url.protocol === 'http:' && ['127.0.0.1', 'localhost'].includes(url.hostname))) || url.username || url.password || url.search || url.hash || url.pathname !== '/') {
    throw new HttpError(503, 'ANALYSIS_CONFIG_INVALID', '분석 서버 연결 설정을 확인해 주세요.');
  }
  return { url, token: options!.serviceToken! };
}

export function ownedProject(db: Database, ownerId: string, projectId: string): ProjectSource {
  const row = db.prepare('SELECT document FROM projects WHERE owner_id=? AND id=? AND archived_at IS NULL').get(ownerId, projectId) as { document: string } | undefined;
  if (!row) throw new HttpError(404, 'NOT_FOUND', '프로젝트를 찾을 수 없습니다.');
  const source = JSON.parse(row.document) as ProjectSource;
  if (!Number.isFinite(source.duration) || source.duration <= 0) throw new HttpError(409, 'SOURCE_DURATION_REQUIRED', '원본 영상의 길이를 먼저 확인해 주세요.');
  return source;
}

export function revision(source: ProjectSource) {
  return createHash('sha256').update(JSON.stringify([source.source, source.sourceName, source.duration, source.fileSize ?? null, source.sourceUrl ?? null, source.sportsSampleId ?? null])).digest('hex');
}

function dictionary(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new HttpError(502, 'ANALYSIS_RESPONSE_INVALID', '분석 서버의 응답 형식을 확인하지 못했습니다.');
  return value as Record<string, unknown>;
}

function finite(value: unknown): value is number { return typeof value === 'number' && Number.isFinite(value); }

async function responseJson(response: globalThis.Response, maximumBytes = MAX_RESPONSE_BYTES) {
  if (response.status >= 300 && response.status < 400 || response.status === 401 || response.status === 403) {
    await response.body?.cancel().catch(() => undefined);
    if (response.status === 401 || response.status === 403) {
      throw new HttpError(502, 'ANALYSIS_AUTH_FAILED', '분석 서버의 서비스 인증 설정을 확인해 주세요.');
    }
    throw new HttpError(502, 'ANALYSIS_REDIRECT_REJECTED', '분석 서버 주소가 다른 주소로 이동했습니다. 연결 설정을 확인해 주세요.');
  }
  if (!response.ok) {
    const retry = response.headers.get('retry-after');
    const retryAfter = retry && /^\d{1,3}$/.test(retry) && Number(retry) >= 1 && Number(retry) <= 300 ? Number(retry) : undefined;
    let detailCode: string | undefined;
    if (response.body) {
      const reader = response.body.getReader(); const chunks: Uint8Array[] = []; let bytes = 0;
      try {
        while (true) { const item = await reader.read(); if (item.done) break; bytes += item.value.byteLength; if (bytes > 4096) break; chunks.push(item.value); }
        if (bytes <= 4096) {
          const body = JSON.parse(Buffer.concat(chunks).toString('utf8'));
          if (body && typeof body.detail === 'object' && typeof body.detail?.code === 'string') detailCode = body.detail.code;
        }
      } catch { /* Internal failure text is deliberately never exposed. */ }
      finally { await reader.cancel().catch(() => undefined); }
    }
    if (response.status === 503 && detailCode === 'EDIT_INTERPRET_BUSY') throw new HttpError(503, 'EDIT_INTERPRET_BUSY', '다른 편집 요청을 해석 중입니다. 잠시 후 다시 시도해 주세요.', retryAfter ?? 5);
    if (response.status === 503 && (retryAfter || detailCode === 'ANALYSIS_BUSY')) throw new HttpError(503, 'ANALYSIS_BUSY', '다른 영상을 분석 중입니다. 잠시 후 다시 시도해 주세요.', retryAfter ?? 15);
    if (response.status === 503 && detailCode === 'MODEL_UNAVAILABLE') throw new HttpError(503, 'MODEL_UNAVAILABLE', '분석 모델이 준비되지 않았습니다. 서버 설정을 확인해 주세요.');
    const providerFailures: Record<string, [number, string]> = {
      SOURCE_CHANGED: [409, '원본 정보가 변경됐습니다. 현재 원본을 다시 연결해 주세요.'],
      UPLOAD_INCOMPLETE: [409, '원본 업로드가 완료되지 않았습니다. 이어 올리기를 완료해 주세요.'],
      UPLOAD_EXPIRED: [409, '업로드 세션이 만료됐습니다. 원본을 다시 선택해 주세요.'],
      TRACKING_BUSY: [409, '다른 요청이 작업 상태를 변경했습니다. 다시 확인해 주세요.'],
      JOB_NOT_RESUMABLE: [409, '중단되거나 실패한 작업만 이어서 분석할 수 있습니다.'],
      UPLOAD_NOT_FOUND: [404, '업로드 원본을 찾지 못했습니다. 원본을 다시 선택해 주세요.'],
      SOURCE_NOT_FOUND: [404, '원본을 찾지 못했습니다. 원본을 다시 연결해 주세요.'],
      FULL_TRACKING_NOT_CONFIGURED: [503, '전체 영상 분석 저장소와 작업 서버가 아직 연결되지 않았습니다.'],
      FULL_TRACKING_STORAGE_FAILED: [503, '전체 영상 저장소 또는 작업 서버에 연결하지 못했습니다. 잠시 후 다시 시도해 주세요.'],
      TOOLS_UNAVAILABLE: [503, '영상 처리 도구가 준비되지 않았습니다. 서버 설정을 확인해 주세요.'],
      FULL_TRACKING_INVALID: [422, '원본 또는 분석 작업 정보를 확인해 주세요.'],
      FULL_TRANSCRIPTION_NOT_CONFIGURED: [503, '전체 영상 전사 저장소와 작업 서버가 아직 연결되지 않았습니다.'],
      CONFIG_INVALID: [503, '분석 서버의 전사 설정을 확인해 주세요.'],
      FULL_TRANSCRIPTION_STORAGE_FAILED: [503, '전체 영상 전사 저장소 또는 작업 서버에 연결하지 못했습니다. 잠시 후 다시 시도해 주세요.'],
      TRANSCRIPTION_BUSY: [409, '다른 요청이 전사 작업 상태를 변경했습니다. 다시 확인해 주세요.'],
      FULL_TRANSCRIPTION_INVALID: [422, '전사 원본 또는 작업 정보를 확인해 주세요.'],
      TRANSCRIPT_NOT_READY: [409, '전사가 완료된 뒤 다시 요청해 주세요.'],
      TRANSCRIPT_EMPTY_RANGE: [422, '이 구간에서 검토할 발화를 찾지 못했습니다.'],
      INVALID_RANGE: [422, '원본 안의 전사 구간을 선택해 주세요.'],
      RESULT_LIMIT: [422, '이 구간의 전사 결과가 처리 한도를 초과했습니다.'],
      NO_AUDIO: [422, '원본 영상에 음성 트랙이 없습니다.'],
      UNSUPPORTED_TIMELINE: [422, '원본의 영상·음성 시간 정보를 지원하지 않습니다.'],
      INVALID_SOURCE: [422, '지원되는 MP4 또는 MOV 원본을 선택해 주세요.'],
      UPLOAD_ORIGIN_INVALID: [422, '원본 업로드 출처 설정을 확인해 주세요.'],
      PURPOSE_PROVIDER_BUSY: [503, 'AI 모델 사용량이 많아 목적 제안을 만들지 못했습니다. 잠시 후 다시 시도해 주세요.'],
      PURPOSE_PROVIDER_FAILED: [502, 'AI 목적 제안 요청이 실패했습니다. 잠시 후 다시 시도해 주세요.'],
      PURPOSE_PROVIDER_TIMEOUT: [504, 'AI 목적 제안 응답 시간이 초과됐습니다. 잠시 후 다시 시도해 주세요.'],
      PURPOSE_RESPONSE_INVALID: [502, 'AI 목적 제안 결과 형식이 올바르지 않습니다. 다시 시도해 주세요.'],
      PURPOSE_BUSY: [503, '다른 목적 제안을 만드는 중입니다. 잠시 후 다시 시도해 주세요.'],
      PURPOSE_REFRESH_LIMIT: [429, '오늘은 이 영상의 목적 제안을 더 받을 수 없습니다. 내일 다시 시도해 주세요.'],
    };
    const known = detailCode ? providerFailures[detailCode] : undefined;
    if (known && response.status === known[0]) throw new HttpError(known[0], detailCode!, known[1], retryAfter);
    const status = [400, 404, 409, 413, 422, 429, 503, 504].includes(response.status) ? response.status : 502;
    const messages: Record<number, string> = {
      400: '분석할 영상과 구간을 확인해 주세요.', 404: '분석 원본 또는 작업을 찾지 못했습니다.', 409: '분석 원본 또는 작업 상태가 변경됐습니다. 다시 확인해 주세요.', 413: '데모에서 분석할 수 있는 파일 크기를 초과했습니다.',
      422: '영상 또는 전사 구간을 분석하지 못했습니다.', 429: '분석 요청이 많습니다. 잠시 후 다시 시도해 주세요.',
      503: '분석 모델 또는 API 연결이 준비되지 않았습니다.', 504: '분석 시간이 초과됐습니다. 잠시 후 다시 시도해 주세요.',
      502: '분석 서버에 연결하지 못했습니다.',
    };
    throw new HttpError(status, 'ANALYSIS_SERVICE_FAILED', messages[status]!);
  }
  if (!response.body) throw new HttpError(502, 'ANALYSIS_RESPONSE_INVALID', '분석 서버의 응답이 비어 있습니다.');
  const reader = response.body.getReader(); let total = 0; const chunks: Uint8Array[] = [];
  try {
    while (true) {
      const item = await reader.read(); if (item.done) break;
      total += item.value.byteLength;
      if (total > maximumBytes) throw new HttpError(502, 'ANALYSIS_RESPONSE_TOO_LARGE', '분석 결과가 저장 한도를 초과했습니다.');
      chunks.push(item.value);
    }
    const bytes = Buffer.concat(chunks);
    try { return dictionary(JSON.parse(bytes.toString('utf8'))); }
    catch (error) { if (error instanceof HttpError) throw error; throw new HttpError(502, 'ANALYSIS_RESPONSE_INVALID', '분석 서버의 응답을 읽지 못했습니다.'); }
  } finally { await reader.cancel().catch(() => undefined); }
}

export async function callService(options: AnalysisOptions | undefined, path: string, init: RequestInit, timeout: number, maximumBytes = MAX_RESPONSE_BYTES) {
  const requestId = randomUUID();
  let upstreamStatus: number | undefined;
  try {
    const target = service(options);
    const headers = new Headers(init.headers); headers.set('Authorization', `Bearer ${target.token}`);
    // Workers supports manual/follow only. Never forward credentials to a redirect.
    // https://developers.cloudflare.com/workers/runtime-apis/request/#parameters
    const response = await fetch(new URL(path, target.url), { ...init, headers, redirect: 'manual', signal: AbortSignal.timeout(timeout) });
    upstreamStatus = response.status;
    return await responseJson(response, maximumBytes);
  } catch (error) {
    const errorName = error instanceof Error && ['Error', 'TypeError', 'TimeoutError', 'AbortError'].includes(error.name) ? error.name : 'UnknownError';
    const failure = error instanceof HttpError ? error
      : ['TimeoutError', 'AbortError'].includes(errorName)
        ? new HttpError(504, 'ANALYSIS_TIMEOUT', '분석 시간이 초과됐습니다.')
        : new HttpError(502, 'ANALYSIS_UNREACHABLE', '분석 서버에 연결하지 못했습니다.');
    failure.requestId = requestId;
    // Fixed fields only: request bodies, credentials and signed URLs stay out of logs.
    console.warn('analysis_request_failed', { requestId, code: failure.code, status: failure.status,
      ...(upstreamStatus !== undefined && { upstreamStatus }), errorName });
    throw failure;
  }
}

// The video is streamed to the private service. It is never buffered in the
// Worker or placed in publicly accessible storage.
export function contextResult(payload: Record<string, unknown>, start: number, end: number, duration: number) {
  const status = payload.status;
  if (typeof status !== 'string' || !['keep', 'expand', 'review'].includes(status) || typeof payload.reason !== 'string' || !payload.reason.trim() || payload.reason.length > 2000 || !finite(payload.originalStartSeconds) || !finite(payload.originalEndSeconds) || Math.abs(payload.originalStartSeconds - start) > 0.000001 || Math.abs(payload.originalEndSeconds - end) > 0.000001) {
    throw new HttpError(502, 'CONTEXT_RESPONSE_INVALID', '맥락 검토 결과가 현재 구간과 맞지 않습니다.');
  }
  let suggestion: { startSeconds: number; endSeconds: number; durationSeconds: number } | null = null;
  if (payload.suggestion !== null && payload.suggestion !== undefined) {
    const range = dictionary(payload.suggestion);
    if (!finite(range.startSeconds) || !finite(range.endSeconds) || !finite(range.durationSeconds) || range.startSeconds < 0 || range.endSeconds > duration || range.startSeconds > start || range.endSeconds < end || range.endSeconds - range.startSeconds < 30 || range.endSeconds - range.startSeconds > 60 || Math.abs(range.durationSeconds - (range.endSeconds - range.startSeconds)) > 0.01) {
      throw new HttpError(502, 'CONTEXT_RESPONSE_INVALID', '보정안의 시간 범위를 확인하지 못했습니다.');
    }
    suggestion = { startSeconds: range.startSeconds, endSeconds: range.endSeconds, durationSeconds: range.durationSeconds };
  }
  if ((status === 'expand') !== Boolean(suggestion)) throw new HttpError(502, 'CONTEXT_RESPONSE_INVALID', '보정안의 상태를 확인하지 못했습니다.');
  return { status, reason: payload.reason, originalStartSeconds: start, originalEndSeconds: end, suggestion };
}

export function mountAnalysis(app: Express, security: Security, options?: AnalysisOptions) {
  app.post('/api/edit/interpret', (req, _res, next) => {
    security.user(req); security.verifyMutation(req);
    if (!req.is('application/json')) throw new HttpError(415, 'JSON_REQUIRED', 'JSON 요청이 필요합니다.');
    const length = Number(req.get('content-length'));
    if (Number.isFinite(length) && length > 16 * 1024) throw new HttpError(413, 'EDIT_REQUEST_TOO_LARGE', '편집 요청 크기가 너무 큽니다.');
    next();
  }, express.json({ limit: '16kb', strict: false }), async (req, res) => {
    // Also enforce the cap when this router is mounted after an existing parser.
    if (Buffer.byteLength(JSON.stringify(req.body) ?? '', 'utf8') > 16 * 1024) throw new HttpError(413, 'EDIT_REQUEST_TOO_LARGE', '편집 요청 크기가 너무 큽니다.');
    const request = naturalEditRequest(req.body);
    const payload = await callService(options, '/api/edit/interpret', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(request) }, 120_000, 32 * 1024);
    res.json(naturalEditCommand(payload, request.current.sourceDuration));
  });
}
