import { mkdirSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { performance } from 'node:perf_hooks';
import express from 'express';
import { isAbsolute, join, relative, resolve, sep } from 'node:path';
import type { Request } from 'express';
import env from './config/env.js';
import type { Database } from './database-contract.js';
import { createProjectRouter } from './routes/project.routes.js';
import { HttpError } from './security.js';
import type { ServerOptions } from './server.js';
import type { StagedProject } from './types/project.types.js';

const execFileAsync = promisify(execFile);
const activeRenderRequests = new Set<string>();

function srtTimestampToAss(value: string) {
  const match = value.trim().match(/^(\d{2}):(\d{2}):(\d{2})[,.](\d{3})$/);
  if (!match) return '0:00:00.00';
  const [, h, m, s, ms] = match;
  return `${Number(h)}:${m}:${s}.${ms.slice(0, 2)}`;
}

function srtToAss(srt: string, width: number, height: number, fontSize: number, color: string, alignment: number, marginV: number, bold: number) {
  // Use explicit coordinates so libass and the CSS preview share the same
  // vertical anchors. ASS Alignment/MarginV alone can be interpreted
  // differently when the video is scaled or padded.
  const anchorY = alignment === 8 ? Math.round(height * 0.08) : alignment === 5 ? Math.round(height * 0.5) : Math.round(height * 0.9);
  const anchorTag = `{\\an${alignment}\\pos(${Math.round(width / 2)},${anchorY})}`;
  const events: string[] = [];
  const blocks = srt.replace(/\r/g, '').split(/\n\s*\n/);
  for (const block of blocks) {
    const lines = block.split('\n');
    const timingIndex = lines.findIndex(line => line.includes('-->'));
    if (timingIndex < 0) continue;
    const timing = lines[timingIndex].split('-->');
    if (timing.length !== 2) continue;
    const text = lines.slice(timingIndex + 1).join('\\N').trim();
    if (!text) continue;
    events.push(`Dialogue: 0,${srtTimestampToAss(timing[0])},${srtTimestampToAss(timing[1])},Default,,0,0,${marginV},,${anchorTag}${text}`);
  }
  return `[Script Info]\nScriptType: v4.00+\nPlayResX: ${width}\nPlayResY: ${height}\nScaledBorderAndShadow: yes\n\n[V4+ Styles]
Format: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding
Style: Default,Arial,${fontSize},${color},&H00000000,&H00000000,&HA6000000,${bold},0,0,0,100,100,0,0,3,0,0,${alignment},40,40,${marginV},1\n\n[Events]\nFormat: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text\n${events.join('\n')}\n`;
}

export function mountProjectSources(db: Database, directory = env.uploadDir): NonNullable<ServerOptions['mountSources']> {
  const uploadDir = resolve(directory);
  const originals = join(uploadDir, 'files');
  const rendered = join(uploadDir, 'rendered');
  mkdirSync(originals, { recursive: true, mode: 0o700 });
  mkdirSync(rendered, { recursive: true, mode: 0o700 });

  return (app, security) => {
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
    // SFR-024: immutable project snapshots.
    app.get('/api/projects/:id/versions', (req, res) => {
      const user = security.user(req);
      const rows = db.prepare('SELECT id,version_number AS versionNumber,label,created_at AS createdAt FROM project_versions WHERE owner_id=? AND project_id=? ORDER BY version_number DESC').all(user.id, String(req.params.id));
      res.json({ versions: rows });
    });
    app.post('/api/projects/:id/versions', express.json({ limit: '4mb' }), (req, res) => {
      const user = security.user(req); security.verifyMutation(req);
      const projectId = String(req.params.id);
      const project = db.prepare('SELECT document FROM projects WHERE owner_id=? AND id=? AND archived_at IS NULL').get(user.id, projectId) as { document: string } | undefined;
      if (!project) throw new HttpError(404, 'NOT_FOUND', '프로젝트를 찾을 수 없습니다.');
      const label = typeof req.body?.label === 'string' ? req.body.label.slice(0, 100) : '';
      const next = Number(db.prepare('SELECT COALESCE(MAX(version_number),0)+1 AS next FROM project_versions WHERE owner_id=? AND project_id=?').get(user.id, projectId)?.next ?? 1);
      const id = randomUUID(); const createdAt = new Date().toISOString();
      db.prepare('INSERT INTO project_versions(id,owner_id,project_id,version_number,label,document,created_at) VALUES(?,?,?,?,?,?,?)').run(id, user.id, projectId, next, label, project.document, createdAt);
      res.status(201).json({ version: { id, versionNumber: next, label, createdAt } });
    });
    app.post('/api/projects/:id/versions/:versionId/restore', express.json({ limit: '4mb' }), (req, res) => {
      const user = security.user(req); security.verifyMutation(req);
      const projectId = String(req.params.id); const versionId = String(req.params.versionId);
      const row = db.prepare('SELECT document FROM project_versions WHERE owner_id=? AND project_id=? AND id=?').get(user.id, projectId, versionId) as { document: string } | undefined;
      if (!row) throw new HttpError(404, 'NOT_FOUND', '복원할 버전을 찾을 수 없습니다.');
      const current = db.prepare('SELECT document FROM projects WHERE owner_id=? AND id=? AND archived_at IS NULL').get(user.id, projectId) as { document: string } | undefined;
      if (!current) throw new HttpError(404, 'NOT_FOUND', '프로젝트를 찾을 수 없습니다.');
      db.transaction(() => {
        db.prepare('UPDATE projects SET document=? WHERE owner_id=? AND id=?').run(row.document, user.id, projectId);
        db.prepare('UPDATE users SET workspace_version=workspace_version+1 WHERE id=?').run(user.id);
      });
      res.json({ project: JSON.parse(row.document) });
    });
    // SFR-025: rendered files remain addressable after the initial download.
    app.get('/api/projects/:id/render-results', (req, res) => {
      const user = security.user(req);
      const rows = db.prepare('SELECT id,clip_id AS clipId,version_id AS versionId,display_name AS displayName,status,error_message AS errorMessage,created_at AS createdAt FROM render_results WHERE owner_id=? AND project_id=? ORDER BY created_at DESC').all(user.id, String(req.params.id));
      res.json({ results: rows.map(row => ({ ...row, downloadUrl: `/api/projects/${encodeURIComponent(String(req.params.id))}/render-results/${encodeURIComponent(String(row.id))}/download` })) });
    });
    app.get('/api/projects/:id/render-results/:resultId/download', (req, res, next) => {
      const user = security.user(req);
      const row = db.prepare('SELECT filename,display_name,status FROM render_results WHERE owner_id=? AND project_id=? AND id=?').get(user.id, String(req.params.id), String(req.params.resultId)) as { filename: string; display_name: string; status: string } | undefined;
      if (!row || row.status !== 'completed') throw new HttpError(404, 'NOT_FOUND', '다운로드할 결과 영상을 찾을 수 없습니다.');
      res.download(row.filename, row.display_name, error => { if (error && !res.headersSent) next(error); });});
    app.get('/api/projects/:id/render-metrics', (req, res) => {
      const user = security.user(req);
      const rows = db.prepare('SELECT request_id AS requestId,status,total_ms AS totalMs,ffmpeg_ms AS ffmpegMs,error_message AS errorMessage,created_at AS createdAt FROM render_metrics WHERE owner_id=? AND project_id=? ORDER BY created_at DESC LIMIT 50').all(user.id, String(req.params.id));
      res.json({ metrics: rows });
    });
    app.post('/api/projects/:id/merge', express.json({ limit: '4mb' }), async (req, res, next) => {
      try {
        const user = security.user(req); security.verifyMutation(req);
        const id = String(req.params.id);
        const row = db.prepare(`SELECT s.filename FROM projects p JOIN project_sources s ON s.owner_id=p.owner_id AND s.project_id=p.id WHERE p.owner_id=? AND p.id=? AND p.archived_at IS NULL`).get(user.id, id) as { filename: string } | undefined;
        const segments = Array.isArray(req.body?.segments)
  ? req.body.segments
  : [];

if (!row || segments.length < 2 || segments.length > 20) {
  throw new HttpError(
    400,
    'INVALID_MERGE',
    '합칠 장면을 2개 이상 선택해 주세요.'
  );
}

const ranges: Array<{ start: number; end: number }> =
  segments.map((item: unknown) => {
    const value = item as {
      start?: unknown;
      end?: unknown;
    };

    return {
      start: Number(value.start),
      end: Number(value.end),
    };
  });
        if (ranges.some((range: any) => !Number.isFinite(range.start) || !Number.isFinite(range.end) || range.start < 0 || range.end <= range.start || range.end - range.start > 60)) throw new HttpError(400, 'INVALID_RANGE', '합칠 장면의 구간을 확인해 주세요.');
        const stamp = Date.now(); const output = join(rendered, `${id}-merge-${stamp}.mp4`); const sourcePath = join(originals, row.filename);
        const args: string[] = ['-y'];

            ranges.forEach((range: { start: number; end: number }) => {
              args.push(
                '-ss',
                String(range.start),
                '-t',
                String(range.end - range.start),
                '-i',
                sourcePath
              );
            });
        const inputs = ranges.map((_range: any, index: number) => `[${index}:v:0][${index}:a:0]`).join('');
        args.push('-filter_complex', `${inputs}concat=n=${ranges.length}:v=1:a=1[v][a]`, '-map', '[v]', '-map', '[a]', '-c:v', 'libx264', '-preset', 'veryfast', '-c:a', 'aac', '-movflags', '+faststart', output);
        await execFileAsync('ffmpeg', args, { cwd: rendered, maxBuffer: 4 * 1024 * 1024 });
        res.download(output, `${id}-merge.mp4`, error => { rmSync(output, { force: true }); if (error && !res.headersSent) next(error); });
      } catch (error) { next(error); }
    });
    app.post('/api/projects/:id/render', express.json({ limit: '4mb' }), async (req, res, next) => {
      const renderStartedAt = performance.now();
      let ffmpegStartedAt = renderStartedAt;
      let requestId = typeof req.body?.renderRequestId === 'string' && req.body.renderRequestId.length <= 100 ? req.body.renderRequestId : randomUUID();
      let ownerId = '';
      let outputPath = '';
      let requestLockAcquired = false;
      try {
        const user = security.user(req);
        ownerId = user.id;
        security.verifyMutation(req);
        const id = String(req.params.id);
        if (activeRenderRequests.has(`${user.id}:${requestId}`)) throw new HttpError(409, 'RENDER_ALREADY_RUNNING', '같은 렌더링 요청이 이미 처리 중입니다. 잠시 기다려 주세요.');
        activeRenderRequests.add(`${user.id}:${requestId}`);
        requestLockAcquired = true;
        const row = db.prepare(`SELECT p.document, s.filename FROM projects p JOIN project_sources s ON s.owner_id=p.owner_id AND s.project_id=p.id WHERE p.owner_id=? AND p.id=? AND p.archived_at IS NULL`).get(user.id, id) as { document: string; filename: string } | undefined;
        if (!row || !/^[0-9a-f-]{36}\.(?:mp4|mov)$/i.test(row.filename)) throw new HttpError(404, 'NOT_FOUND', '원본 영상을 찾을 수 없습니다.');
        const body = req.body as Record<string, unknown>;
        const start = Number(body.startSeconds); const end = Number(body.endSeconds);
        if (!Number.isFinite(start) || !Number.isFinite(end) || start < 0 || end <= start || end - start < 1 || end - start > 60) throw new HttpError(400, 'INVALID_RANGE', '영상 구간은 1초 이상 60초 이하로 설정해 주세요.');
        const ratio = body.aspectRatio === '1:1' ? '1:1' : body.aspectRatio === '16:9' ? '16:9' : body.aspectRatio === '4:5' ? '4:5' : '9:16';
        const dimensions = ratio === '16:9' ? [1920, 1080] : ratio === '1:1' ? [1080, 1080] : ratio === '4:5' ? [1080, 1350] : [1080, 1920];
        const cropX = Math.max(0, Math.min(100, Number(body.cropX) || 50));
        const cropY = Math.max(0, Math.min(100, Number(body.cropY) || 50));
        const cropScale = Math.max(1, Math.min(3, Number(body.scale) || 1));
        const layout = body.layout === 'full' ? 'full' : 'cropped';
        const stamp = Date.now();
        const output = join(rendered, `${id}-${stamp}.mp4`);
        const resultId = randomUUID();
        outputPath = output;
        const subtitleName = `${id}-${stamp}.ass`;
        const subtitlePath = join(rendered, subtitleName);
        const subtitle = typeof body.subtitleSrt === 'string' ? body.subtitleSrt.slice(0, 200_000) : '';
        console.log('subtitle render:', {
  visible: body.subtitleVisible,
  length: subtitle.length,
  filename: subtitleName,
});
        const sourcePath = join(originals, row.filename);
        const vf = layout === 'full'
          ? `scale=${dimensions[0]}:${dimensions[1]}:force_original_aspect_ratio=decrease,pad=${dimensions[0]}:${dimensions[1]}:(ow-iw)/2:(oh-ih)/2:color=black`
          : `scale=${dimensions[0]}:${dimensions[1]}:force_original_aspect_ratio=increase,scale=iw*${cropScale}:ih*${cropScale},crop=${dimensions[0]}:${dimensions[1]}:(iw-${dimensions[0]})*${cropX / 100}:(ih-${dimensions[1]})*${cropY / 100}`;
        const requestedSubtitleSize = Number(body.subtitleSize) || 28;
        // ASS/FFmpeg font units scale with the rendered frame. Keep the
        // apparent size close to the CSS preview across output ratios.
        const scaledSubtitleSize =
          requestedSubtitleSize * (dimensions[0] / 1080);
          const subtitleSize = Math.max(12, Math.min(96, Math.round(scaledSubtitleSize)));
          const subtitlePosition = body.subtitlePosition === 'top' ? 8 : body.subtitlePosition === 'center' ? 5 : 2;
          console.log('subtitle position:', {
              received: body.subtitlePosition,
              alignment: subtitlePosition,
            });
          const subtitleMargin = body.subtitlePosition === 'top' || body.subtitlePosition === 'bottom' ? 80 : 0;
          const subtitleBold = body.subtitleBold === false ? 0 : 1;
          const subtitleColor = typeof body.subtitleColor === 'string' && /^#[0-9a-f]{6}$/i.test(body.subtitleColor)
          ? `&H00${body.subtitleColor.slice(5, 7)}${body.subtitleColor.slice(3, 5)}${body.subtitleColor.slice(1, 3)}` : '&H00FFFFFF';
        const subtitleFilter = subtitle ? `subtitles=filename='${subtitleName}':force_style='Fontsize=${subtitleSize},PrimaryColour=${subtitleColor},Bold=${subtitleBold},Outline=2,Shadow=1'` : '';
        if (subtitle) writeFileSync(subtitlePath, srtToAss(subtitle, dimensions[0], dimensions[1], subtitleSize, subtitleColor, subtitlePosition, subtitleMargin, subtitleBold), 'utf8');
        const args = ['-y', '-ss', String(start), '-i', sourcePath, '-t', String(end - start), '-vf', subtitle ? `${vf},${subtitleFilter}` : vf, '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '23', '-c:a', 'aac', '-movflags', '+faststart', output];
        try {
          ffmpegStartedAt = performance.now();
          await execFileAsync('ffmpeg', args, { cwd: rendered, maxBuffer: 4 * 1024 * 1024 });
          const ffmpegMs = performance.now() - ffmpegStartedAt;
          const totalMs = performance.now() - renderStartedAt;
          db.prepare('INSERT INTO render_metrics(id,owner_id,project_id,request_id,status,total_ms,ffmpeg_ms,error_message,created_at) VALUES(?,?,?,?,?,?,?,?,?)')
            .run(randomUUID(), user.id, id, requestId, 'completed', totalMs, ffmpegMs, null, new Date().toISOString());
          console.info('render.performance', JSON.stringify({ projectId: id, requestId, totalMs: Math.round(totalMs), ffmpegMs: Math.round(ffmpegMs), durationSeconds: end - start }));
        } catch (error) {
          if (subtitle) rmSync(subtitlePath, { force: true });
          if (outputPath) rmSync(outputPath, { force: true });
          const detail = error as NodeJS.ErrnoException & { stderr?: string };
          console.error('MP4 render failed:', detail.stderr?.slice(-2000) ?? detail.message ?? 'unknown');
          const totalMs = performance.now() - renderStartedAt;
          db.prepare('INSERT INTO render_metrics(id,owner_id,project_id,request_id,status,total_ms,ffmpeg_ms,error_message,created_at) VALUES(?,?,?,?,?,?,?,?,?)')
            .run(randomUUID(), user.id, id, requestId, 'failed', totalMs, Math.max(0, performance.now() - ffmpegStartedAt), detail.message ?? 'render failed', new Date().toISOString());
          throw new HttpError(500, 'RENDER_FAILED', 'FFmpeg가 영상을 만들지 못했습니다. 백엔드 콘솔의 렌더링 오류를 확인해 주세요.');
        }
        if (subtitle) rmSync(subtitlePath, { force: true });
        const clipId = typeof body.clipId === 'string' ? body.clipId : null;
        const versionId = typeof body.versionId === 'string' ? body.versionId : null;
        const displayName = typeof body.displayName === 'string' && body.displayName.trim() ? body.displayName.slice(0, 180) : `${id}.mp4`;
        db.prepare('INSERT INTO render_results(id,owner_id,project_id,clip_id,version_id,filename,display_name,status,error_message,created_at) VALUES(?,?,?,?,?,?,?,?,?,?)')
          .run(resultId, user.id, id, clipId, versionId, output, displayName.endsWith('.mp4') ? displayName : `${displayName}.mp4`, 'completed', null, new Date().toISOString());
        res.download(output, displayName.endsWith('.mp4') ? displayName : `${displayName}.mp4`, error => { if (error && !res.headersSent) next(error); });
      } catch (error) { next(error); }
      finally {
        if (ownerId && requestLockAcquired) activeRenderRequests.delete(`${ownerId}:${requestId}`);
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
