import { mkdirSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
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
    app.post('/api/projects/:id/render', express.json({ limit: '4mb' }), async (req, res, next) => {
      try {
        const user = security.user(req);
        security.verifyMutation(req);
        const id = String(req.params.id);
        const row = db.prepare(`SELECT p.document, s.filename FROM projects p JOIN project_sources s ON s.owner_id=p.owner_id AND s.project_id=p.id WHERE p.owner_id=? AND p.id=? AND p.archived_at IS NULL`).get(user.id, id) as { document: string; filename: string } | undefined;
        if (!row || !/^[0-9a-f-]{36}\.(?:mp4|mov)$/i.test(row.filename)) throw new HttpError(404, 'NOT_FOUND', '원본 영상을 찾을 수 없습니다.');
        const body = req.body as Record<string, unknown>;
        const start = Number(body.startSeconds); const end = Number(body.endSeconds);
        if (!Number.isFinite(start) || !Number.isFinite(end) || start < 0 || end <= start || end - start < 1 || end - start > 60) throw new HttpError(400, 'INVALID_RANGE', '영상 구간은 1초 이상 60초 이하로 설정해 주세요.');
        const ratio = body.aspectRatio === '1:1' ? '1:1' : body.aspectRatio === '16:9' ? '16:9' : body.aspectRatio === '4:5' ? '4:5' : '9:16';
        const dimensions = ratio === '16:9' ? [1920, 1080] : ratio === '1:1' ? [1080, 1080] : ratio === '4:5' ? [1080, 1350] : [1080, 1920];
        const outputName = `${id}-${Date.now()}.mp4`;
const subtitleName = `${id}-${Date.now()}.srt`;

const output = join(rendered, outputName);
const subtitlePath = join(rendered, subtitleName);

const subtitle =
  typeof body.subtitleSrt === 'string'
    ? body.subtitleSrt.slice(0, 200_000)
    : '';

if (subtitle) {
  writeFileSync(subtitlePath, subtitle, 'utf8');
}

const sourcePath = join(originals, row.filename);

const vf =
  `scale=${dimensions[0]}:${dimensions[1]}:force_original_aspect_ratio=decrease,` +
  `pad=${dimensions[0]}:${dimensions[1]}:(ow-iw)/2:(oh-ih)/2:color=black`;

const subtitleFilter = `subtitles='${subtitleName}'`;

const args = [
  '-y',
  '-ss',
  String(start),
  '-i',
  sourcePath,
  '-t',
  String(end - start),
  '-vf',
  subtitle ? `${vf},${subtitleFilter}` : vf,
  '-c:v',
  'libx264',
  '-preset',
  'veryfast',
  '-crf',
  '23',
  '-c:a',
  'aac',
  '-movflags',
  '+faststart',
  outputName,
];
        try {
          //await execFileAsync('ffmpeg', args, { maxBuffer: 4 * 1024 * 1024 });
          await execFileAsync('ffmpeg', args, {
          cwd: rendered,maxBuffer: 4 * 1024 * 1024,});
        } catch (error) {
          if (subtitle) rmSync(subtitlePath, { force: true });
          const detail = error as NodeJS.ErrnoException & { stderr?: string };
          console.error('MP4 render failed:', detail.stderr?.slice(-2000) ?? detail.message ?? 'unknown');
          throw new HttpError(500, 'RENDER_FAILED', 'FFmpeg가 영상을 만들지 못했습니다. 백엔드 콘솔의 렌더링 오류를 확인해 주세요.');
        }
        if (subtitle) rmSync(subtitlePath, { force: true });
        res.download(output, `${id}.mp4`, error => { rmSync(output, { force: true }); if (error && !res.headersSent) next(error); });
      } catch (error) { next(error); }
    });
  };
}

export function validatePrivateUploadDirectory(staticDirectory: string, uploadDirectory = env.uploadDir) {
  const relativePath = relative(resolve(staticDirectory), resolve(uploadDirectory));
  if (!isAbsolute(relativePath) && relativePath !== '..' && !relativePath.startsWith('..' + sep)) {
    throw new Error('UPLOAD_DIR은 FRONTEND_DIST 밖의 비공개 경로여야 합니다.');
  }
}
