import { mkdirSync, renameSync, rmSync } from 'node:fs';
import { link, lstat, mkdtemp, readdir, rm, stat, writeFile } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { performance } from 'node:perf_hooks';
import { localCaptionAss } from './local-caption-ass.js';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import express from 'express';
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import type { Request } from 'express';
import env from './config/env.js';
import type { Database } from './database-contract.js';
import { createProjectRouter } from './routes/project.routes.js';
import { expectWorkspaceVersion, historyProject, insertProjectVersion } from './project-history.js';
import { HttpError } from './security.js';
import { MAX_RENDER_BYTES, mediaConfig, renderCaptions, validSpan } from './media-render-contract.js';
import type { ServerOptions } from './server.js';
import type { StagedProject } from './types/project.types.js';

const execFileAsync = promisify(execFile);
const RENDER_TIMEOUT_MS = 120_000;
const MAX_LOCAL_HISTORY_FILES = 32;
const HISTORY_FILE = /^[0-9a-f-]{36}\.mp4$/i;

interface RenderProcessOptions { cwd: string; signal: AbortSignal; timeoutMs: number }
export interface SourceRenderOptions {
  timeoutMs?: number;
  run?: (args: string[], options: RenderProcessOptions) => Promise<void>;
}

export async function runSourceRender(binary: string, args: string[], options: RenderProcessOptions) {
  options.signal.throwIfAborted();
  const operation = execFileAsync(binary, args, { cwd: options.cwd, signal: options.signal, encoding: 'utf8', windowsHide: true,
    maxBuffer: 256 * 1024, timeout: options.timeoutMs, killSignal: 'SIGKILL' });
  // Abort can reject before the child has closed. Keep the render slot and files
  // until FFmpeg has exited and its streams are closed (Node child_process docs).
  const closed = new Promise<void>(done => operation.child.once('close', () => done()));
  try { await operation; } finally { await closed; }
}

function renderFilter(input: unknown, duration: number) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw new HttpError(400, 'INVALID_RENDER', '렌더 입력을 확인해 주세요.');
  const body = input as Record<string, unknown>;
  const start = body.startSeconds; const end = body.endSeconds;
  if (typeof start !== 'number' || typeof end !== 'number' || !Number.isFinite(start) || !Number.isFinite(end)
    || !Number.isFinite(duration) || start < 0 || end > duration || !validSpan(start, end, 1, 60)) {
    throw new HttpError(400, 'INVALID_RANGE', '원본 안에서 1초 이상 60초 이하 구간을 선택해 주세요.');
  }
  if (body.autoCrop !== undefined || body.cropPlan !== undefined) throw new HttpError(400, 'UNSUPPORTED_RENDER_EDIT', '자동 구도를 지원하는 출력 서버에서 단일 MP4로 출력해 주세요.');
  const ratio = body.aspectRatio ?? '9:16';
  if (typeof ratio !== 'string' || !['9:16', '16:9', '1:1', '4:5'].includes(ratio)) throw new HttpError(400, 'INVALID_RENDER', '출력 화면 비율을 확인해 주세요.');
  const [width, height] = ratio === '16:9' ? [1920, 1080] : ratio === '1:1' ? [1080, 1080] : ratio === '4:5' ? [1080, 1350] : [1080, 1920];
  const layout = body.layout ?? 'speaker';
  const cropX = body.cropX ?? 50, cropY = body.cropY ?? 50, scale = body.scale ?? 1;
  const between = (value: unknown, min: number, max: number): value is number =>
    typeof value === 'number' && Number.isFinite(value) && value >= min && value <= max;
  if (typeof layout !== 'string' || !['full', 'speaker'].includes(layout) || !between(cropX, 0, 100) || !between(cropY, 0, 100) || !between(scale, 1, 2)) {
    throw new HttpError(400, 'UNSUPPORTED_RENDER_EDIT', '지원되는 원본 전체·피사체 중심 구도와 위치·확대를 확인해 주세요.');
  }
  const visible = body.subtitleVisible ?? true;
  if (typeof visible !== 'boolean' || body.subtitleSrt !== undefined && (typeof body.subtitleSrt !== 'string' || body.subtitleSrt.length > 200_000)) {
    throw new HttpError(400, 'INVALID_RENDER', '자막 설정과 크기를 확인해 주세요.');
  }
  const keywords = body.subtitleHighlightKeywords ?? [];
  if (!Array.isArray(keywords) || keywords.some(value => typeof value !== 'string')) throw new HttpError(400, 'INVALID_RENDER', '자막 강조 설정을 확인해 주세요.');
  if (visible && keywords.length) throw new HttpError(400, 'UNSUPPORTED_RENDER_EDIT', '현재 렌더는 단어 강조를 지원하지 않습니다. 강조를 끈 뒤 다시 시도해 주세요.');
  const subtitle = visible ? (body.subtitleSrt as string | undefined) ?? '' : '';
  if (subtitle.trim()) renderCaptions(subtitle, { subtitleVisible: true, startSeconds: start, endSeconds: end, subtitle: '' });
  const size = body.subtitleSize ?? 26; const color = body.subtitleColor ?? '#ffffff';
  const bold = body.subtitleBold ?? true; const position = body.subtitlePosition ?? 'bottom';
  if (typeof size !== 'number' || !Number.isFinite(size) || size < 8 || size > 96
    || typeof color !== 'string' || !/^#[0-9a-f]{6}$/i.test(color) || typeof bold !== 'boolean'
    || typeof position !== 'string' || !['top', 'center', 'bottom'].includes(position)) throw new HttpError(400, 'INVALID_RENDER', '자막 스타일을 확인해 주세요.');
  const simple = cropX === 50 && cropY === 50 && scale === 1;
  const scaleToOutput = `scale=${width}:${height}:force_original_aspect_ratio=${layout === 'full' ? 'decrease' : 'increase'}:force_divisible_by=2`;
  const pad = `pad=${width}:${height}:(ow-iw)/2:(oh-ih)/2:color=black`;
  const crop = `crop=${width}:${height}:(iw-ow)*${cropX / 100}:(ih-oh)*${cropY / 100}`;
  const zoom = scale === 1 ? '' : `,scale=ceil(iw*${scale}/2)*2:ceil(ih*${scale}/2)*2`;
  const frame = layout === 'full' ? `${scaleToOutput},${pad}${zoom}${scale === 1 ? '' : ',' + crop}`
    : `${scaleToOutput}${zoom},${simple ? `crop=${width}:${height}:(iw-ow)/2:(ih-oh)/2` : crop}`;
  const assColor = `&H00${color.slice(5, 7)}${color.slice(3, 5)}${color.slice(1, 3)}`;
  const captions = subtitle.trim() ? localCaptionAss(subtitle, width, height, size, assColor, bold, position) : '';
  const base = frame + ',setsar=1';
  return { start, end, captions, filter: captions ? base + ',subtitles=filename=captions.ass' : base };
}

export function mountProjectSources(db: Database, directory = env.uploadDir, renderOptions: SourceRenderOptions = {}): NonNullable<ServerOptions['mountSources']> {
  const uploadDir = resolve(directory);
  const originals = join(uploadDir, 'files');
  const rendered = join(uploadDir, 'rendered');
  const history = join(uploadDir, 'render-history');
  const timeoutMs = renderOptions.timeoutMs ?? RENDER_TIMEOUT_MS;
  if (!Number.isSafeInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > 300_000) throw new RangeError('Invalid render timeout');
  const run = renderOptions.run ?? ((args, options) => runSourceRender(process.env.FFMPEG_BINARY ?? 'ffmpeg', args, options));
  let activeRenders = 0;
  mkdirSync(originals, { recursive: true, mode: 0o700 });
  mkdirSync(rendered, { recursive: true, mode: 0o700 });
  mkdirSync(history, { recursive: true, mode: 0o700 });

  return (app, security) => {
    app.get('/api/media/config', (req, res) => {
      security.user(req);
      res.json(mediaConfig('local'));
    });
    function expectedOwner(req: Request) {
      const user = security.user(req);
      if (req.get('x-workspace-owner') !== user.id) throw new HttpError(409, 'WORKSPACE_ACCOUNT_CHANGED', '로그인한 계정을 다시 확인해 주세요.');
      return user;
    }

    function expectedVersion(req: Request) {
      const header = req.get('x-workspace-version');
      const version = Number(header);
      if (!header || !/^\d+$/.test(header) || !Number.isSafeInteger(version)) throw new HttpError(400, 'INVALID_WORKSPACE', '작업공간 버전을 확인해 주세요.');
      return version;
    }

    function register(staged: StagedProject, req: Request) {
      const owner = expectedOwner(req);
      const version = expectedVersion(req);
      const path = join(originals, staged.file.filename);
      let moved = false;
      try {
        return db.transaction(() => {
          if (owner.workspace_version !== version) throw new HttpError(409, 'VERSION_CONFLICT', '작업공간이 변경됐어요. 서버 내용을 다시 불러와 주세요.');
          const count = db.prepare('SELECT count(*) AS count FROM projects WHERE owner_id=? AND archived_at IS NULL').get(owner.id);
          if (Number(count?.count) >= 100) throw new HttpError(400, 'PROJECT_LIMIT', '프로젝트는 최대 100개까지 만들 수 있어요.');
          if (db.prepare('SELECT 1 FROM projects WHERE owner_id=? AND id=?').get(owner.id, staged.projectId)) {
            throw new HttpError(409, 'PROJECT_EXISTS', '이미 등록된 프로젝트 ID입니다. 작업공간을 다시 불러와 주세요.');
          }
          const now = new Date().toISOString();
          const project = {
            id: staged.projectId, title: staged.projectName, genre: staged.genre, status: 'ready',
            duration: staged.metadata.duration, source: 'file', sourceName: staged.metadata.filename,
            fileSize: staged.file.size, sourceUploaded: true, createdAt: now, updatedAt: now,
            favorite: false, progress: 100, clips: [], contentProfile: staged.contentProfile,
          };
          renameSync(staged.file.stagedPath, path);
          moved = true;
          db.prepare('INSERT INTO projects(owner_id,id,document) VALUES(?,?,?)').run(owner.id, project.id, JSON.stringify(project));
          db.prepare('INSERT INTO project_sources(owner_id,project_id,filename) VALUES(?,?,?)').run(owner.id, project.id, staged.file.filename);
          db.prepare('UPDATE users SET workspace_version=workspace_version+1 WHERE id=?').run(owner.id);
          return { project, version: version + 1 };
        });
      } catch (error) {
        if (moved) {
          try { rmSync(path, { force: true }); }
          catch (cleanupError) { console.error('Original file cleanup failed:', (cleanupError as NodeJS.ErrnoException).code ?? 'unknown'); }
        }
        throw error;
      }
    }

    app.use('/api/projects', createProjectRouter({
      uploadDir,
      authorize(req, _res, next) {
        security.verifyMutation(req);
        const owner = expectedOwner(req);
        if (owner.workspace_version !== expectedVersion(req)) throw new HttpError(409, 'VERSION_CONFLICT', '작업공간이 변경됐어요. 서버 내용을 다시 불러와 주세요.');
        next();
      },
      register,
    }));
    app.get('/api/projects/:id/source', (req, res, next) => {
      const user = security.user(req);
      const source = db.prepare(`SELECT s.filename FROM project_sources s
        JOIN projects p ON p.owner_id=s.owner_id AND p.id=s.project_id
        WHERE s.owner_id=? AND s.project_id=? AND p.archived_at IS NULL`).get(user.id, String(req.params.id));
      if (typeof source?.filename !== 'string' || !/^[0-9a-f-]{36}\.(?:mp4|mov)$/i.test(source.filename)) {
        throw new HttpError(404, 'NOT_FOUND', '원본 영상을 찾을 수 없습니다.');
      }
      res.sendFile(source.filename, { root: originals, cacheControl: false, acceptRanges: true }, error => {
        if (!error) return;
        const { code, status } = error as NodeJS.ErrnoException & { status?: number };
        if (code === 'ENOENT') return next(new HttpError(404, 'NOT_FOUND', '원본 영상을 찾을 수 없습니다.'));
        if (status === 416) return next(new HttpError(416, 'INVALID_RANGE', '영상의 요청 구간을 확인해 주세요.'));
        next(error);
      });
    });
    app.get('/api/projects/:id/render-results', (req, res) => {
      const user = security.user(req);
      const id = String(req.params.id);
      historyProject(db, user.id, id);
      const results = db.prepare('SELECT id,clip_id AS clipId,version_id AS versionId,display_name AS displayName,status,error_message AS errorMessage,created_at AS createdAt FROM render_results WHERE owner_id=? AND project_id=? ORDER BY created_at DESC LIMIT 50').all(user.id, id);
      res.json({ results: results.map(row => ({ ...row, downloadUrl: `/api/projects/${encodeURIComponent(id)}/render-results/${encodeURIComponent(String(row.id))}/download` })) });
    });
    app.get('/api/projects/:id/render-results/:resultId/download', async (req, res, next) => {
      const user = security.user(req);
      const id = String(req.params.id);
      historyProject(db, user.id, id);
      const row = db.prepare("SELECT filename,display_name FROM render_results WHERE owner_id=? AND project_id=? AND id=? AND status='completed'").get(user.id, id, String(req.params.resultId));
      const filename = typeof row?.filename === 'string' ? row.filename : '';
      const legacyName = relative(rendered, filename);
      const legacyStamp = legacyName.slice(id.length + 1);
      const legacy = legacyName.startsWith(id + '-') && /^\d+\.mp4$/.test(legacyStamp);
      const safeName = HISTORY_FILE.test(filename) ? filename : legacy ? legacyName : '';
      const root = legacy ? rendered : history;
      const file = safeName ? await lstat(join(root, safeName)).catch(() => null) : null;
      if (!safeName || !file?.isFile() || file.size <= 0 || file.size > MAX_RENDER_BYTES) {
        throw new HttpError(404, 'NOT_FOUND', '다운로드할 결과 영상을 찾을 수 없습니다.');
      }
      res.download(safeName, String(row!.display_name), { root }, error => { if (error && !res.headersSent) next(error); });
    });
    app.get('/api/projects/:id/render-metrics', (req, res) => {
      const user = security.user(req);
      const id = String(req.params.id);
      historyProject(db, user.id, id);
      const metrics = db.prepare('SELECT request_id AS requestId,status,total_ms AS totalMs,ffmpeg_ms AS ffmpegMs,error_message AS errorMessage,created_at AS createdAt FROM render_metrics WHERE owner_id=? AND project_id=? ORDER BY created_at DESC LIMIT 50').all(user.id, id);
      res.json({ metrics });
    });
    app.post('/api/projects/:id/render', express.json({ limit: '4mb' }), async (req, res, next) => {
      let temporary: string | undefined;
      let acquired = false;
      let timer: NodeJS.Timeout | undefined;
      const abort = new AbortController();
      const disconnect = () => { if (!res.writableEnded) abort.abort(); };
      try {
        const user = security.user(req);
        security.verifyMutation(req);
        const id = String(req.params.id);
        const row = db.prepare(`SELECT p.document, s.filename FROM projects p JOIN project_sources s ON s.owner_id=p.owner_id AND s.project_id=p.id WHERE p.owner_id=? AND p.id=? AND p.archived_at IS NULL`).get(user.id, id) as { document: string; filename: string } | undefined;
        if (!row || !/^[0-9a-f-]{36}\.(?:mp4|mov)$/i.test(row.filename)) throw new HttpError(404, 'NOT_FOUND', '원본 영상을 찾을 수 없습니다.');
        const project = JSON.parse(row.document);
        const edit = renderFilter(req.body, project.duration);
        const clipId = req.body.clipId;
        const historyVersion = req.body.workspaceVersion;
        const historyClip = clipId === undefined ? undefined : Array.isArray(project.clips)
          ? project.clips.find((clip: { id: unknown }) => clip.id === clipId) : undefined;
        if (clipId !== undefined) {
          expectWorkspaceVersion(db, user.id, historyVersion);
          if (!historyClip) throw new HttpError(404, 'NOT_FOUND', '저장한 클립을 찾을 수 없습니다.');
          const saved = historyClip.edit;
          const renderedEdit = req.body;
          if (saved.start !== edit.start || saved.end !== edit.end
            || saved.layout !== renderedEdit.layout || (saved.aspectRatio ?? '9:16') !== (renderedEdit.aspectRatio ?? '9:16')
            || saved.cropX !== renderedEdit.cropX || saved.cropY !== renderedEdit.cropY || saved.scale !== renderedEdit.scale
            || saved.subtitleVisible !== renderedEdit.subtitleVisible || saved.subtitleSize !== renderedEdit.subtitleSize
            || saved.subtitleColor !== renderedEdit.subtitleColor || saved.subtitlePosition !== renderedEdit.subtitlePosition
            || saved.subtitleBold !== renderedEdit.subtitleBold || saved.autoCrop) {
            throw new HttpError(409, 'RENDER_INPUT_CHANGED', '저장한 편집 내용과 출력 설정이 달라요.');
          }
        }
        const started = performance.now();
        if (activeRenders) throw new HttpError(503, 'RENDER_BUSY', '서버가 다른 영상을 만들고 있어요. 잠시 후 다시 시도해 주세요.');
        activeRenders++; acquired = true;
        res.once('close', disconnect);
        timer = setTimeout(() => {
          abort.abort(new DOMException('Render deadline exceeded', 'TimeoutError'));
          if (res.headersSent) res.destroy();
        }, timeoutMs);
        timer.unref();
        if (res.destroyed) abort.abort();
        abort.signal.throwIfAborted();
        const keepHistory = !!historyClip && (await readdir(history)).length < MAX_LOCAL_HISTORY_FILES;
        temporary = await mkdtemp(join(rendered, 'render-'));
        if (edit.captions) await writeFile(join(temporary, 'captions.ass'), edit.captions, { encoding: 'utf8', mode: 0o600 });
        abort.signal.throwIfAborted();
        const args = ['-nostdin', '-v', 'error', '-y', '-max_alloc', '67108864', '-threads', '1',
          '-protocol_whitelist', 'file', '-f', 'mov', '-enable_drefs', '0', '-use_absolute_path', '0',
          '-ss', String(edit.start), '-i', join(originals, row.filename), '-t', String(edit.end - edit.start),
          '-map', '0:v:0', '-map', '0:a:0?', '-sn', '-dn', '-vf', edit.filter,
          '-c:v', 'libx264', '-preset', 'veryfast', '-threads', '1', '-crf', '23', '-c:a', 'aac', '-movflags', '+faststart', 'output.mp4'];
        const encodingStarted = performance.now();
        await run(args, { cwd: temporary, signal: abort.signal, timeoutMs });
        const encodingMs = performance.now() - encodingStarted;
        abort.signal.throwIfAborted();
        const output = await stat(join(temporary, 'output.mp4'));
        if (!output.isFile() || output.size === 0) throw new HttpError(502, 'RENDER_OUTPUT_INVALID', '생성된 영상이 비어 있거나 올바른 파일이 아닙니다. 다시 시도해 주세요.');
        if (output.size > MAX_RENDER_BYTES) throw new HttpError(413, 'RENDER_OUTPUT_TOO_LARGE', '생성된 영상이 128MiB 출력 한도를 초과했습니다. 더 짧은 구간을 선택해 주세요.');
        abort.signal.throwIfAborted();
        if (historyClip) {
          expectWorkspaceVersion(db, user.id, historyVersion);
          if (historyProject(db, user.id, id).document !== row.document) {
            throw new HttpError(409, 'RENDER_INPUT_CHANGED', '저장한 편집 내용이 변경됐어요.');
          }
          if (keepHistory) {
            const resultId = randomUUID(), filename = resultId + '.mp4';
            const outputPath = join(history, filename);
            await link(join(temporary, 'output.mp4'), outputPath);
            try {
              abort.signal.throwIfAborted();
              db.transaction(() => {
                expectWorkspaceVersion(db, user.id, historyVersion);
                const saved = insertProjectVersion(db, user.id, id, row.document, '렌더링 버전');
                const label = String(historyClip.title ?? id).slice(0, 160).replace(/[\x00-\x1f\x7f]/g, '');
                db.prepare('INSERT INTO render_results(id,owner_id,project_id,clip_id,version_id,filename,display_name,status,error_message,created_at) VALUES(?,?,?,?,?,?,?,?,?,?)')
                  .run(resultId, user.id, id, String(clipId), saved.id, filename, label + '.mp4', 'completed', null, saved.createdAt);
                db.prepare('INSERT INTO render_metrics(id,owner_id,project_id,request_id,status,total_ms,ffmpeg_ms,error_message,created_at) VALUES(?,?,?,?,?,?,?,?,?)')
                  .run(resultId, user.id, id, resultId, 'completed', performance.now() - started, encodingMs, null, saved.createdAt);
              });
            } catch (error) {
              await rm(outputPath, { force: true });
              if (!(error instanceof HttpError && error.code === 'PROJECT_VERSION_LIMIT')) throw error;
            }
          }
        }
        await new Promise<void>((complete, fail) => {
          const stop = () => fail(abort.signal.reason);
          abort.signal.addEventListener('abort', stop, { once: true });
          if (abort.signal.aborted) { stop(); return; }
          res.download('output.mp4', `${id}.mp4`, { root: temporary! }, error => {
            abort.signal.removeEventListener('abort', stop);
            if (abort.signal.aborted) fail(abort.signal.reason);
            else if (error) fail(error);
            else complete();
          });
        });
      } catch (error) {
        if (!res.destroyed) {
          if (abort.signal.reason instanceof DOMException && abort.signal.reason.name === 'TimeoutError') next(new HttpError(504, 'RENDER_TIMEOUT', '영상 생성 시간이 초과됐어요. 잠시 후 다시 시도해 주세요.'));
          else if (error instanceof HttpError) next(error);
          else {
            console.error('MP4 render failed:', (error as NodeJS.ErrnoException).code ?? 'unknown');
            next(new HttpError(500, 'RENDER_FAILED', '서버에서 영상을 만들지 못했어요. 렌더 설정과 FFmpeg 상태를 확인해 주세요.'));
          }
        }
      } finally {
        clearTimeout(timer);
        res.off('close', disconnect);
        try {
          if (temporary) {
            if (dirname(resolve(temporary)) !== rendered) throw new Error('Unexpected render directory');
            await rm(temporary, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 });
          }
        } catch (error) {
          console.error('Render cleanup failed:', (error as NodeJS.ErrnoException).code ?? 'unknown');
        } finally { if (acquired) activeRenders--; }
      }
    });
  };
}

export function validatePrivateUploadDirectory(staticDirectory: string, uploadDirectory = env.uploadDir) {
  const relativePath = relative(resolve(staticDirectory), resolve(uploadDirectory));
  if (!isAbsolute(relativePath) && relativePath !== '..' && !relativePath.startsWith('..' + sep)) {
    throw new Error('UPLOAD_DIR은 FRONTEND_DIST 밖의 비공개 경로여야 합니다.');
  }
}
