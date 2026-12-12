import express from 'express';
import { loadCropPlan } from './auto-crop.js';
import { once } from 'node:events';
import type { Express, Request, Response } from 'express';
import { callService, service, type AnalysisOptions } from './analysis.js';
import type { Database } from './database-contract.js';
import { fullTrackingConfigured } from './full-tracking.js';
import { createSecurity, HttpError } from './security.js';
import { ASSEMBLY_TOTAL_MS, checkedMediaConfig, manualCrop, MAX_RENDER_BYTES, MEDIA_PROTOCOL, record, renderCaptions, RENDER_TOTAL_MS } from './media-render-contract.js';
import { renderChanged, renderSnapshot, type RenderMode, type RenderSnapshot } from './render-snapshot.js';
import { MAX_INTERNAL_RENDER_BYTES, prepareRenderCaptions, renderProviderJson } from './render-transcript.js';
import { ownedProject } from './analysis.js';
import { openRenderArchive, recordRender, renderDisplayName, type RenderArchive, type RenderFiles } from './render-history.js';

type Security = ReturnType<typeof createSecurity>;

export function mountCloudRender(app: Express, db: Database, security: Security, analysis?: AnalysisOptions, files?: RenderFiles) {
  app.get('/api/media/config', async (req, res) => {
    security.user(req);
    if (!fullTrackingConfigured(analysis)) throw new HttpError(503, 'MEDIA_RENDER_NOT_CONFIGURED', '출력 서버가 아직 연결되지 않았습니다.');
    res.json(checkedMediaConfig(await callService(analysis, '/api/media/config', { method: 'GET' }, 15000, 4096)));
  });
  const authenticate = (req: Request, _res: unknown, next: () => void) => { security.user(req); next(); };
  const render = (assembly: boolean) => async (req: Request, res: Response) => {
    const input = record(req.body);
    const { mode, expected, recheck } = renderTarget(db, security.user(req).id, String(req.params.id), input, assembly);
    if (!fullTrackingConfigured(analysis)) throw new HttpError(503, 'MEDIA_RENDER_NOT_CONFIGURED', '출력 서버가 아직 연결되지 않았습니다.');
    security.rate(req, 'media-render:' + expected.ownerId);
    const abort = new AbortController();
    const disconnect = () => { if (!res.writableEnded) abort.abort(); };
    req.once('aborted', disconnect); res.once('close', disconnect);
    const timer = setTimeout(() => { abort.abort(new DOMException('Render deadline exceeded', 'TimeoutError')); if (res.headersSent) res.destroy(); }, assembly ? ASSEMBLY_TOTAL_MS : RENDER_TOTAL_MS);
    let reader: ReadableStreamDefaultReader<Uint8Array> | undefined;
    let archive: RenderArchive | null = null;
    const started = Date.now();
    const clipId = assembly ? null : expected.clips[0]!.clipId;
    const displayName = () => renderDisplayName(ownedProject(db, expected.ownerId, expected.projectId) as { clips?: unknown }, clipId, expected.projectId);
    let rendering = false;
    try {
      if (res.destroyed) abort.abort(); abort.signal.throwIfAborted();
      const { body, reverify } = await prepareRenderPayload(db, analysis, input, mode, expected, recheck, abort.signal);
      recheck(); abort.signal.throwIfAborted();
      const target = service(analysis);
      rendering = true;
      const upstream = await fetch(new URL(assembly ? '/api/media/render-assembly' : '/api/media/render', target.url), { method: 'POST', redirect: 'manual', signal: abort.signal,
        headers: { Authorization: `Bearer ${target.token}`, 'Content-Type': 'application/json' }, body });
      reader = upstream.body?.getReader(); recheck(); abort.signal.throwIfAborted();
      if (!upstream.ok) {
        const status = [404, 409, 413, 422, 429, 503, 504].includes(upstream.status) ? upstream.status : 502;
        throw new HttpError(status, status === 504 ? 'MEDIA_RENDER_TIMEOUT' : 'MEDIA_RENDER_FAILED', status === 504 ? '영상 출력 시간이 초과됐어요.' : '출력 서버가 요청을 완료하지 못했습니다. 설정과 원본을 확인해 주세요.', status === 503 ? 15 : undefined);
      }
      const declared = Number(upstream.headers.get('X-Horubak-Render-Bytes'));
      if (!reader || upstream.headers.get('content-type')?.split(';')[0] !== 'video/mp4' || upstream.headers.get('X-Horubak-Render-Protocol') !== MEDIA_PROTOCOL
        || !Number.isSafeInteger(declared) || declared < 1 || declared > MAX_RENDER_BYTES) throw new HttpError(502, 'INVALID_RENDER_RESPONSE', '출력 서버의 영상 응답을 확인하지 못했습니다.');
      let received = 0;
      while (true) {
        abort.signal.throwIfAborted(); const item = await reader.read(); if (!received) recheck(); abort.signal.throwIfAborted(); if (item.done) break;
        if (!item.value.byteLength) continue;
        const next = received + item.value.byteLength;
        if (next > declared || next > MAX_RENDER_BYTES) throw new HttpError(502, 'INVALID_RENDER_RESPONSE', '출력 영상의 크기를 확인하지 못했습니다.');
        if (!received) {
          await reverify(); recheck(); abort.signal.throwIfAborted();
          archive = openRenderArchive(db, files, expected.ownerId, expected.projectId);
          res.set({ 'Content-Type': 'video/mp4', 'Cache-Control': 'no-store', 'Content-Disposition': `attachment; filename="${assembly ? 'assembly' : 'clip'}.mp4"`, 'X-Horubak-Render-Protocol': MEDIA_PROTOCOL, 'X-Horubak-Render-Bytes': String(declared) });
        }
        received = next;
        archive?.write(item.value);
        if (!res.write(item.value)) await once(res, 'drain', { signal: abort.signal });
      }
      if (received !== declared) throw new HttpError(502, 'INVALID_RENDER_RESPONSE', '출력 영상이 끝까지 전달되지 않았습니다.');
      recheck();
      // 결과 파일 보관이 실패해도 사용자가 받은 출력은 기록한다(다운로드 없이).
      const saved = archive as RenderArchive | null;
      const kept = saved ? await saved.commit().catch(() => null) : null;
      if (!kept) { await saved?.discard().catch(() => undefined); archive = null; }
      recordRender(db, { ownerId: expected.ownerId, projectId: expected.projectId, clipId, displayName: displayName(), status: 'completed',
        filename: kept ?? undefined, totalMs: Date.now() - started, document: JSON.stringify(ownedProject(db, expected.ownerId, expected.projectId)) });
      archive = null; rendering = false;
      res.end();
    } catch (error) {
      await (archive as RenderArchive | null)?.discard().catch(() => undefined);
      const clientGone = res.destroyed && !(abort.signal.reason instanceof DOMException && abort.signal.reason.name === 'TimeoutError');
      if (rendering && !clientGone && !(error instanceof HttpError && error.status === 409)) {
        const timeout = abort.signal.reason instanceof DOMException && abort.signal.reason.name === 'TimeoutError' || error instanceof DOMException && error.name === 'TimeoutError';
        try {
          recordRender(db, { ownerId: expected.ownerId, projectId: expected.projectId, clipId, displayName: displayName(), status: 'failed', totalMs: Date.now() - started,
            errorMessage: timeout ? '영상 출력 시간이 초과됐어요.' : error instanceof HttpError ? error.message : '출력 서버에 연결하지 못했습니다.' });
        } catch { /* 실패 기록이 안 돼도 원래 오류를 돌려준다. */ }
      }
      if (res.headersSent) { res.destroy(); return; }
      if (res.destroyed) return;
      if (error instanceof HttpError) throw error;
      if (abort.signal.reason instanceof DOMException && abort.signal.reason.name === 'TimeoutError' || error instanceof DOMException && error.name === 'TimeoutError') throw new HttpError(504, 'MEDIA_RENDER_TIMEOUT', '영상 출력 시간이 초과됐어요.');
      throw new HttpError(502, 'MEDIA_RENDER_UNREACHABLE', '출력 서버에 연결하지 못했습니다.');
    } finally {
      clearTimeout(timer); req.off('aborted', disconnect); res.off('close', disconnect);
      abort.abort(); await reader?.cancel().catch(() => undefined);
    }
  };
  app.post('/api/projects/:id/crop-plan', authenticate, express.json({ limit: '256kb' }), security.mutation, async (req, res) => {
    const ownerId=security.user(req).id, input=record(req.body);
    const getSnapshot=()=>renderSnapshot(db,ownerId,String(req.params.id),input,'styled');
    const expected=getSnapshot(), recheck=()=>{if(getSnapshot().fingerprint!==expected.fingerprint) throw renderChanged();};
    if(!fullTrackingConfigured(analysis)) throw new HttpError(503,'MEDIA_RENDER_NOT_CONFIGURED','출력 서버가 아직 연결되지 않았습니다.');
    security.rate(req,'crop-plan:'+ownerId);
    const abort=new AbortController(), disconnect=()=>{if(!res.writableEnded) abort.abort();};
    req.once('aborted',disconnect); res.once('close',disconnect);
    const timer=setTimeout(()=>abort.abort(),60_000);
    try {const result=await loadCropPlan(db,expected,analysis,abort.signal,recheck); recheck(); res.set('Cache-Control','no-store').json(result);}
    finally {clearTimeout(timer); req.off('aborted',disconnect); res.off('close',disconnect); abort.abort();}
  });
  app.post('/api/projects/:id/render', authenticate, express.json({ limit: '256kb' }), security.mutation, render(false));
  app.post('/api/projects/:id/render-assembly', authenticate, express.json({ limit: '16kb' }), security.mutation, render(true));
}

/** Resolves the saved project into the render mode, frozen snapshot and change check. */
export function renderTarget(db: Database, ownerId: string, projectId: string, input: Record<string, unknown>, assembly: boolean) {
  const requestedEdit = assembly ? null : record(input.edit);
  const styled = !!requestedEdit && (requestedEdit.autoCrop !== undefined || requestedEdit.subtitleVisible !== false
    && (requestedEdit.subtitleWordHighlight === true || Array.isArray(requestedEdit.subtitleHighlightKeywords) && requestedEdit.subtitleHighlightKeywords.length > 0));
  const information = !!requestedEdit && ['material','split'].includes(String(requestedEdit.layout));
  const mode: RenderMode = assembly ? 'assembly' : styled || information ? 'styled' : 'base';
  const getSnapshot = () => renderSnapshot(db, ownerId, projectId, input, mode);
  const expected = getSnapshot();
  const recheck = () => { if (getSnapshot().fingerprint !== expected.fingerprint) throw renderChanged(); };
  return { mode, getSnapshot, expected, recheck };
}

/** Builds the exact JSON the media server renders: captions, crop plan and capability checks included. */
export async function prepareRenderPayload(db: Database, analysis: AnalysisOptions | undefined, input: Record<string, unknown>, mode: RenderMode,
  expected: RenderSnapshot, recheck: () => void, signal: AbortSignal) {
  const assembly = mode === 'assembly';
  const abort = { signal };
  const subtitleSrt = mode === 'base' ? renderCaptions(input.subtitleSrt, expected.clips[0]!.edit) : undefined;
  let payload: unknown;
  let reverify = async () => {};
  if (mode !== 'base') {
    const config = checkedMediaConfig(await renderProviderJson(analysis, '/api/media/config', undefined, abort.signal, recheck, 4096)); recheck();
    const needsWordStyle = expected.clips.some(clip => clip.edit.subtitleVisible && (clip.edit.subtitleWordHighlight || clip.edit.subtitleHighlightKeywords.length));
    if (!config.enabled || assembly && !config.assembly || needsWordStyle && config.wordHighlightVersion !== 1
      || expected.clips.some(clip => clip.edit.autoCrop) && config.autoCropVersion !== 1) {
      throw new HttpError(422, 'UNSUPPORTED_RENDER_CAPABILITY', '출력 서버가 합본 또는 어절 강조를 지원하지 않습니다.');
    }
    const prepared = await prepareRenderCaptions(expected, analysis, abort.signal, recheck); recheck();
    reverify = prepared.reverify;
    payload = assembly ? { ownerId: expected.ownerId, projectId: expected.projectId, source: expected.source, aspectRatio: expected.aspectRatio, clips: prepared.clips }
      : { ownerId: expected.ownerId, projectId: expected.projectId, source: expected.source, ...prepared.clips[0] };
    if (expected.clips[0]!.edit.autoCrop) {
      const crop = await loadCropPlan(db, expected, analysis, abort.signal, recheck); recheck();
      if (input.cropPlanFingerprint !== crop.fingerprint) throw renderChanged();
      payload = { ...(payload as Record<string, unknown>), cropPlan: crop.plan };
      reverify = async () => {
        await prepared.reverify(); recheck();
        const current = await loadCropPlan(db, expected, analysis, abort.signal, recheck);
        if (current.fingerprint !== crop.fingerprint) throw renderChanged();
      };
    }
  } else {
    const { subtitle: _manual, subtitleHighlightColor: _color, subtitleWordHighlight: _words, ...edit } = expected.clips[0]!.edit;
    payload = { ownerId: expected.ownerId, projectId: expected.projectId, clipId: expected.clips[0]!.clipId, source: expected.source, edit: { ...edit, subtitleSrt } };
  }
  if (expected.clips.some(clip => manualCrop(clip.edit))) {
    const config = checkedMediaConfig(await renderProviderJson(analysis, '/api/media/config', undefined, abort.signal, recheck, 4096)); recheck();
    if (config.manualCropVersion !== 1) throw new HttpError(422, 'UNSUPPORTED_RENDER_CAPABILITY', '출력 서버가 수동 위치·확대를 지원하지 않습니다. 위치를 가운데, 확대를 1배로 바꾸거나 출력 서버를 업데이트해 주세요.');
  }
  if (expected.clips.some(clip => clip.informationAnalysis)) {
    const config = checkedMediaConfig(await renderProviderJson(analysis, '/api/media/config', undefined, abort.signal, recheck, 4096)); recheck();
    if (config.informationLayoutVersion !== 1) throw new HttpError(422, 'UNSUPPORTED_RENDER_CAPABILITY', '출력 서버가 자료·분할 화면을 지원하지 않습니다.');
    const inputPayload = payload as { edit: Record<string, unknown> };
    delete (payload as Record<string, unknown>).informationAnalysis;
    inputPayload.edit.informationAnalysis = expected.clips[0]!.informationAnalysis;
    delete inputPayload.edit.informationAnalysisId;
  } else if (payload && typeof payload === 'object' && 'edit' in payload) {
    delete (payload as { edit: Record<string, unknown> }).edit.informationAnalysisId;
  }
  const body = JSON.stringify(payload);
  if (mode !== 'base' && Buffer.byteLength(body, 'utf8') > MAX_INTERNAL_RENDER_BYTES) throw new HttpError(413, 'MEDIA_RENDER_INPUT_LIMIT', '출력 자막이 요청 한도를 초과했습니다.');
  return { payload: payload as Record<string, unknown>, body, reverify };
}
