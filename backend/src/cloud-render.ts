import express from 'express';
import { once } from 'node:events';
import type { Express, Request } from 'express';
import { callService, ownedProject, revision, service, type AnalysisOptions, type ProjectSource } from './analysis.js';
import type { Database } from './database-contract.js';
import { fullTrackingConfigured } from './full-tracking.js';
import { sourceResult } from './full-tracking-contract.js';
import { createSecurity, HttpError } from './security.js';
import { checkedMediaConfig, MAX_RENDER_BYTES, MEDIA_PROTOCOL, record, renderCaptions, renderEdit, RENDER_TOTAL_MS } from './media-render-contract.js';

type Security = ReturnType<typeof createSecurity>;
const changed = () => new HttpError(409, 'RENDER_INPUT_CHANGED', '원본 또는 클립이 변경됐어요. 저장된 편집을 다시 불러온 뒤 출력해 주세요.');
const notFound = () => new HttpError(404, 'NOT_FOUND', '프로젝트 또는 클립을 찾을 수 없습니다.');

export function mountCloudRender(app: Express, db: Database, security: Security, analysis?: AnalysisOptions) {
  app.get('/api/media/config', async (req, res) => {
    security.user(req);
    if (!fullTrackingConfigured(analysis)) throw new HttpError(503, 'MEDIA_RENDER_NOT_CONFIGURED', '출력 서버가 아직 연결되지 않았습니다.');
    res.json(checkedMediaConfig(await callService(analysis, '/api/media/config', { method: 'GET' }, 15000, 4096)));
  });
  function snapshot(req: Request, input: Record<string, unknown>) {
    const user = security.user(req), projectId = String(req.params.id);
    const project = ownedProject(db, user.id, projectId) as ProjectSource & { clips?: Array<{ id: string; edit: unknown; recommendationRef?: unknown }> };
    const clip = project.clips?.find(item => item.id === input.clipId); if (!clip) throw notFound();
    const edit = renderEdit(clip.edit, project.duration), requested = renderEdit(input.edit, project.duration);
    if (JSON.stringify(edit) !== JSON.stringify(requested)) throw changed();
    const row = db.prepare('SELECT source_json FROM tracking_source_uploads WHERE owner_id=? AND project_id=? AND source_revision=? AND source_json IS NOT NULL ORDER BY created_at DESC,rowid DESC LIMIT 1')
      .get(user.id, projectId, revision(project));
    if (!row) throw new HttpError(409, 'SOURCE_UPLOAD_REQUIRED', '원본 보관이 완료된 뒤 출력해 주세요.');
    const source = sourceResult(JSON.parse(String(row.source_json)));
    if (edit.endSeconds > source.duration) throw new HttpError(422, 'MEDIA_RENDER_INVALID', '실제 원본 안의 클립 구간을 선택해 주세요.');
    if (source.objectKey !== `originals/${user.id}/${projectId}/${source.uploadId}` || source.uploadId !== input.sourceUploadId || source.generation !== input.sourceGeneration) throw changed();
    if (clip.recommendationRef !== undefined && record(clip.recommendationRef).sourceUploadId !== source.uploadId) throw changed();
    return { ownerId: user.id, projectId, clipId: clip.id, source, edit };
  }
  const authenticate = (req: Request, _res: unknown, next: () => void) => { security.user(req); next(); };
  app.post('/api/projects/:id/render', authenticate, express.json({ limit: '256kb' }), security.mutation, async (req, res) => {
    const input = record(req.body), expected = snapshot(req, input);
    if (!fullTrackingConfigured(analysis)) throw new HttpError(503, 'MEDIA_RENDER_NOT_CONFIGURED', '출력 서버가 아직 연결되지 않았습니다.');
    const subtitleSrt = renderCaptions(input.subtitleSrt, expected.edit);
    security.rate(req, 'media-render:' + expected.ownerId);
    const abort = new AbortController();
    const disconnect = () => { if (!res.writableEnded) abort.abort(); };
    req.once('aborted', disconnect); res.once('close', disconnect);
    const timer = setTimeout(() => { abort.abort(new DOMException('Render deadline exceeded', 'TimeoutError')); if (res.headersSent) res.destroy(); }, RENDER_TOTAL_MS);
    let reader: ReadableStreamDefaultReader<Uint8Array> | undefined;
    try {
      if (res.destroyed) abort.abort(); abort.signal.throwIfAborted();
      const target = service(analysis);
      const { subtitle: _manual, subtitleHighlightColor: _highlightColor, ...edit } = expected.edit;
      const upstream = await fetch(new URL('/api/media/render', target.url), { method: 'POST', redirect: 'manual', signal: abort.signal,
        headers: { Authorization: `Bearer ${target.token}`, 'Content-Type': 'application/json' }, body: JSON.stringify({ ...expected, edit: { ...edit, subtitleSrt } }) });
      reader = upstream.body?.getReader();
      if (!upstream.ok) {
        const status = [404, 409, 413, 422, 429, 503, 504].includes(upstream.status) ? upstream.status : 502;
        throw new HttpError(status, status === 504 ? 'MEDIA_RENDER_TIMEOUT' : 'MEDIA_RENDER_FAILED', status === 504 ? '영상 출력 시간이 초과됐어요.' : '출력 서버가 요청을 완료하지 못했습니다. 설정과 원본을 확인해 주세요.', status === 503 ? 15 : undefined);
      }
      const declared = Number(upstream.headers.get('X-Horubak-Render-Bytes'));
      if (!reader || upstream.headers.get('content-type')?.split(';')[0] !== 'video/mp4' || upstream.headers.get('X-Horubak-Render-Protocol') !== MEDIA_PROTOCOL
        || !Number.isSafeInteger(declared) || declared < 1 || declared > MAX_RENDER_BYTES) throw new HttpError(502, 'INVALID_RENDER_RESPONSE', '출력 서버의 영상 응답을 확인하지 못했습니다.');
      let received = 0;
      while (true) {
        abort.signal.throwIfAborted(); const item = await reader.read(); if (item.done) break;
        if (!item.value.byteLength) continue;
        const next = received + item.value.byteLength;
        if (next > declared || next > MAX_RENDER_BYTES) throw new HttpError(502, 'INVALID_RENDER_RESPONSE', '출력 영상의 크기를 확인하지 못했습니다.');
        if (!received) {
          // Headers may arrive well before the first media byte. Keep both the
          // final identity check and response headers behind that await.
          if (JSON.stringify(snapshot(req, input)) !== JSON.stringify(expected)) throw changed();
          res.set({ 'Content-Type': 'video/mp4', 'Cache-Control': 'no-store', 'Content-Disposition': 'attachment; filename="clip.mp4"', 'X-Horubak-Render-Protocol': MEDIA_PROTOCOL, 'X-Horubak-Render-Bytes': String(declared) });
        }
        received = next;
        if (!res.write(item.value)) await once(res, 'drain', { signal: abort.signal });
      }
      if (received !== declared) throw new HttpError(502, 'INVALID_RENDER_RESPONSE', '출력 영상이 끝까지 전달되지 않았습니다.');
      res.end();
    } catch (error) {
      if (res.headersSent) { res.destroy(); return; }
      if (res.destroyed) return;
      if (error instanceof HttpError) throw error;
      if (abort.signal.reason instanceof DOMException && abort.signal.reason.name === 'TimeoutError') throw new HttpError(504, 'MEDIA_RENDER_TIMEOUT', '영상 출력 시간이 초과됐어요.');
      throw new HttpError(502, 'MEDIA_RENDER_UNREACHABLE', '출력 서버에 연결하지 못했습니다.');
    } finally {
      clearTimeout(timer); req.off('aborted', disconnect); res.off('close', disconnect);
      abort.abort(); await reader?.cancel().catch(() => undefined);
    }
  });
}
