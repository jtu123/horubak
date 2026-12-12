import { mountInformationJobs } from './information-jobs.js';
import express from 'express';
import { mountInformation } from './information.js';
import type { ErrorRequestHandler, Express } from 'express';
import { randomUUID } from 'node:crypto';
import { mountProjectHistory } from './project-history.js';
import { mountCloudRender } from './cloud-render.js';
import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { audit, publicUser } from './database-contract.js';
import type { Database, UserRow } from './database-contract.js';
import { createSecurity, hashPassword, HttpError, verifyPassword } from './security.js';
import type { SecurityOptions } from './security.js';
import * as validate from './validation.js';
import { mountAdmin } from './admin.js';
import { mountSocialAuth } from './social-auth.js';
import type { SocialProviders } from './social-providers.js';
import { analysisConfigured, mountAnalysis, revision } from './analysis.js';
import type { AnalysisOptions } from './analysis.js';
import { mountAnalysisConnectivity } from './analysis-connectivity.js';
import { fullTrackingConfigured, mountFullTracking } from './full-tracking.js';
import { mountFullTranscription } from './full-transcription.js';
import { mountRecommendations, validateRecommendationClips } from './recommendations.js';
import { mountRenderHistory, renderFiles, type RenderFiles } from './render-history.js';
import { mountRenderJobs, renderJobDownloader } from './render-jobs.js';

export interface ServerOptions extends SecurityOptions {
  staticDirectory?: string;
  trustProxy?: boolean;
  socialProviders?: SocialProviders;
  analysis?: AnalysisOptions;
  /** 로컬 디스크 원본 저장(ENABLE_SOURCE_UPLOAD). AI 저장소가 연결되면 이전 원본 재생에만 쓴다. */
  mountSources?: (app: Express, security: ReturnType<typeof createSecurity>, mode?: SourceMountMode) => void;
  /** 출력 결과 파일을 보관할 디스크 경로. Cloudflare처럼 디스크가 없으면 비워 두고 기록만 남긴다. */
  renderDirectory?: string;
}
export interface SourceMountMode { localWrites?: boolean; renderFiles?: RenderFiles }

const INVALID_USERNAME_LOGIN = '아이디 또는 비밀번호를 확인해 주세요.';

export async function createApp(db: Database, options: ServerOptions) {
  const app = express(); const security = createSecurity(db, options);
  const dummyHash = await hashPassword(randomUUID());
  app.disable('x-powered-by');
  app.use((_req, res, next) => { res.set({ 'X-Frame-Options': 'DENY', 'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'same-origin' }); next(); });
  if (options.trustProxy) app.set('trust proxy', 1);
  app.use('/api', (_req, res, next) => {
    res.set({ 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'same-origin' });
    next();
  });
  mountSocialAuth(app, db, security, options);
  mountAnalysisConnectivity(app, security, options.analysis);
  const transcription = mountFullTranscription(app, db, security, { analysis: options.analysis, origin: options.origin });
  const recommendations = mountRecommendations(app, db, security, { analysis: options.analysis, origin: options.origin });
  const informationJobs = mountInformationJobs(app, db, security, options.analysis);
  mountFullTracking(app, db, security, { analysis: options.analysis, origin: options.origin,
    beforeSourceChange: async req => { await transcription.beforeSourceChange(req); await recommendations.beforeSourceChange(req); await informationJobs.beforeSourceChange(req); },
    assertNoReservedSourceChange: (...args) => { transcription.assertNoReservedSourceChange(...args); recommendations.assertNoReservedSourceChange(...args); informationJobs.assertNoReservedSourceChange(...args); },
  });
  // 원본 저장소는 하나만 쓴다: AI 저장소가 연결되면 그쪽(project_source_uploads), 아니면 로컬 디스크(project_sources).
  const cloudOriginals = fullTrackingConfigured(options.analysis);
  const localSources = !!options.mountSources && !cloudOriginals;
  const files = options.renderDirectory ? renderFiles(options.renderDirectory) : undefined;
  options.mountSources?.(app, security, { localWrites: localSources, renderFiles: files });
  if (!localSources) { mountCloudRender(app, db, security, options.analysis, files); mountRenderJobs(app, db, security, options.analysis); }
  mountRenderHistory(app, db, security, files, localSources ? undefined : renderJobDownloader(db, options.analysis));
  mountInformation(app, db, security, options.analysis);
  mountAnalysis(app, security, options.analysis);
  app.use('/api', express.json({ limit: '4mb' }), security.mutation);
  mountProjectHistory(app, db, security);
  app.get('/api/health', (_req, res) => res.json({ success: true, database: 'connected', analysisConfigured: analysisConfigured(options.analysis), fullTrackingConfigured: fullTrackingConfigured(options.analysis), ...(localSources && { sourceUploads: true }), resumableSourceUploads: fullTrackingConfigured(options.analysis) }));
  app.get('/api/auth/csrf', (req, res) => {
    const session = security.session(req);
    if (!session) security.rateAnonymousSession(req);
    const csrfToken = session?.csrf ?? security.issue(req, res, null);
    res.json({ csrfToken, headerName: 'X-CSRF-Token' });
  });
  function accountUsername(userId: string) {
    const row = db.prepare('SELECT username FROM password_usernames WHERE user_id=?').get(userId) as { username: string } | undefined;
    return row?.username;
  }
  function addAccountUsername(userId: string, username: string) {
    if (db.prepare('SELECT user_id FROM password_usernames WHERE username=?').get(username)) {
      throw new HttpError(409, 'USERNAME_EXISTS', '이미 사용 중인 아이디입니다. 다른 아이디를 입력해 주세요.');
    }
    db.prepare('INSERT INTO password_usernames(user_id,username) VALUES(?,?)').run(userId, username);
  }
  function recordPasswordLogin(userId: string) {
    db.prepare('UPDATE users SET last_login_at=? WHERE id=?').run(new Date().toISOString(), userId);
    audit(db, userId, 'account.login', userId);
  }
  app.get('/api/auth/me', (req, res) => {
    const user = security.user(req);
    res.json({ user: publicUser(user, accountUsername(user.id)), csrfToken: security.session(req)!.csrf });
  });
  app.post(['/api/auth/signup', '/api/auth/login'], () => {
    throw new HttpError(409, 'AUTH_CLIENT_OUTDATED', '로그인 화면이 업데이트됐어요. 페이지를 새로고침해 주세요.');
  });
  app.post('/api/auth/username/signup', async (req, res) => {
    const body = validate.object(req.body); const email = validate.email(body.email);
    const username = validate.signupUsername(body.username);
    const name = validate.text(body.name, 50, '이름'); const password = validate.signupPassword(body.password);
    security.rate(req, email);
    const passwordHash = await hashPassword(password);
    const row = db.transaction(() => {
      if (db.prepare('SELECT id FROM users WHERE email=?').get(email)) throw new HttpError(409, 'EMAIL_EXISTS', '이미 가입된 이메일입니다. 로그인해 주세요.');
      const id = randomUUID(); const now = new Date().toISOString();
      db.prepare('INSERT INTO users(id,name,email,password_hash,created_at,last_login_at) VALUES(?,?,?,?,?,?)').run(id, name, email, passwordHash, now, now);
      addAccountUsername(id, username);
      audit(db, id, 'account.signup', id);
      return db.prepare('SELECT * FROM users WHERE id=?').get(id) as unknown as UserRow;
    });
    res.status(201).json({ user: publicUser(row, username), csrfToken: security.issue(req, res, row.id) });
  });
  app.post('/api/auth/username/login', async (req, res) => {
    const body = validate.object(req.body);
    const username = validate.loginUsername(body.username);
    const password = validate.loginPassword(body.password);
    security.rate(req, 'username:' + username);
    const row = db.prepare('SELECT u.* FROM password_usernames n JOIN users u ON u.id=n.user_id WHERE n.username=?').get(username) as unknown as UserRow | undefined;
    const correct = await verifyPassword(password, row?.password_hash ?? dummyHash);
    if (!correct || !row || row.status !== 'active') throw new HttpError(401, 'INVALID_CREDENTIALS', INVALID_USERNAME_LOGIN);
    // An administrator may suspend the account while password verification is running.
    const current = db.transaction(() => {
      const account = db.prepare('SELECT * FROM users WHERE id=?').get(row.id) as unknown as UserRow | undefined;
      if (account?.status !== 'active' || account.password_hash !== row.password_hash) throw new HttpError(401, 'INVALID_CREDENTIALS', INVALID_USERNAME_LOGIN);
      recordPasswordLogin(account.id);
      return account;
    });
    res.json({ user: publicUser(current, username), csrfToken: security.issue(req, res, current.id) });
  });
  app.post('/api/auth/logout', () => {
    throw new HttpError(409, 'WORKSPACE_CLIENT_OUTDATED', '이 화면의 버전이 바뀌었어요. 필요한 편집 정보를 백업한 뒤 새로고침해 주세요.');
  });
  app.post('/api/auth/session/logout', (req, res) => {
    const { ownerId } = validate.object(req.body);
    if (typeof ownerId !== 'string' || !ownerId) throw new HttpError(400, 'INVALID_INPUT', '로그아웃할 계정을 확인해 주세요.');
    const sessionOwner = security.session(req)?.user_id;
    if (sessionOwner && ownerId !== sessionOwner) throw new HttpError(409, 'WORKSPACE_ACCOUNT_CHANGED', '다른 계정의 로그인 상태는 유지됩니다.');
    security.logout(req, res);
    res.json({ success: true });
  });
  app.get('/api/workspace', (req, res) => {
    const owner = security.user(req);
    const rows = db.prepare("SELECT document, revision FROM projects WHERE owner_id=? AND archived_at IS NULL ORDER BY json_extract(document,'$.updatedAt') DESC").all(owner.id) as { document: string; revision: number }[];
    const projects = rows.map(row => JSON.parse(row.document));
    res.json({ ownerId: owner.id, version: owner.workspace_version, projects,
      revisions: Object.fromEntries(projects.map((project, index) => [project.id, Number(rows[index].revision)])) });
  });
  const retiredWorkspaceSave = () => {
    throw new HttpError(409, 'WORKSPACE_CLIENT_OUTDATED', '이 화면의 버전이 바뀌었어요. 편집 정보를 백업한 뒤 새로고침해 주세요.');
  };
  app.put('/api/workspace', retiredWorkspaceSave);
  // 목록 전체를 덮어쓰던 저장 방식. 다른 창의 저장과 무관한 프로젝트까지 충돌시키고 빠진 프로젝트를 삭제해 폐기했다.
  app.put('/api/workspace/session', retiredWorkspaceSave);
  /**
   * 바뀐 프로젝트만 저장한다. 프로젝트마다 revision을 비교하므로 다른 창이 다른 프로젝트를 저장해도 충돌하지 않는다.
   * 삭제는 deletes에 적은 프로젝트만 처리한다(목록에서 빠졌다고 삭제하지 않는다).
   * 충돌한 프로젝트는 건너뛰고 conflicts로 알려 주며, 나머지는 그대로 저장한다.
   */
  app.put('/api/workspace/projects', (req, res) => {
    const owner = security.user(req); const body = validate.object(req.body);
    if (typeof body.ownerId !== 'string' || !Array.isArray(body.changes) || !Array.isArray(body.deletes) || body.changes.length + body.deletes.length > 100) {
      throw new HttpError(400, 'INVALID_WORKSPACE', '저장 형식을 확인해 주세요.');
    }
    if (body.ownerId !== owner.id) throw new HttpError(409, 'WORKSPACE_ACCOUNT_CHANGED', '다른 계정으로 로그인했어요. 편집 정보를 백업하고 서버 내용을 다시 불러와 주세요.');
    const baseRevision = (value: unknown, allowNew: boolean) => {
      if (value === null && allowNew) return null;
      if (!Number.isSafeInteger(value) || (value as number) < 0) throw new HttpError(400, 'INVALID_WORKSPACE', '저장 형식을 확인해 주세요.');
      return value as number;
    };
    const stored = (id: string) => db.prepare('SELECT document, revision, archived_at FROM projects WHERE owner_id=? AND id=?').get(owner.id, id) as { document: string; revision: number; archived_at: string | null } | undefined;
    const changes = body.changes.map(value => {
      const input = validate.object(value);
      const base = baseRevision(input.revision, true);
      const existing = typeof (input.project as { id?: unknown } | null)?.id === 'string' ? stored(String((input.project as { id: string }).id)) : undefined;
      const live = existing && !existing.archived_at ? JSON.parse(existing.document) : undefined;
      const document = validate.project(input.project, live);
      validateRecommendationClips(db, owner.id, document.id as string, document);
      return { document, base };
    });
    const deletes = body.deletes.map(value => {
      const input = validate.object(value);
      if (typeof input.id !== 'string' || !input.id) throw new HttpError(400, 'INVALID_WORKSPACE', '저장 형식을 확인해 주세요.');
      return { id: input.id, base: baseRevision(input.revision, false)! };
    });
    const ids = [...changes.map(change => change.document.id as string), ...deletes.map(item => item.id)];
    if (new Set(ids).size !== ids.length) throw new HttpError(400, 'DUPLICATE_PROJECT', '중복된 프로젝트가 있습니다.');
    const result = db.transaction(() => {
      const revisions: Record<string, number> = {};
      const conflicts: Array<{ id: string; reason: 'changed' | 'deleted' | 'exists' }> = [];
      let changed = false;
      for (const { document: doc, base } of changes) {
        const id = doc.id as string;
        const existing = stored(id);
        if (base === null && existing) { conflicts.push({ id, reason: 'exists' }); continue; }
        if (base !== null && (!existing || existing.archived_at)) { conflicts.push({ id, reason: 'deleted' }); continue; }
        if (existing && existing.revision !== base) { conflicts.push({ id, reason: 'changed' }); continue; }
        if (!existing && Number(db.prepare('SELECT count(*) AS count FROM projects WHERE owner_id=? AND archived_at IS NULL').get(owner.id)?.count) >= 100) {
          throw new HttpError(400, 'PROJECT_LIMIT', '프로젝트는 최대 100개까지 만들 수 있어요.');
        }
        if (existing) {
          const previous = JSON.parse(existing.document);
          if (revision(previous) !== revision(doc as unknown as import('./analysis.js').ProjectSource)) {
            recommendations.assertNoReservedSourceChange(owner.id, id, revision(previous));
            informationJobs.assertNoReservedSourceChange(owner.id, id, revision(previous));
          }
          const local = db.prepare('SELECT filename FROM project_sources WHERE owner_id=? AND project_id=?').get(owner.id, id);
          if (local) Object.assign(doc, { source: 'file', sourceUrl: undefined, sourceName: previous.sourceName, fileSize: previous.fileSize, duration: previous.duration, sourceUploaded: true });
        }
        const cloud = db.prepare('SELECT source_revision FROM project_source_uploads WHERE owner_id=? AND project_id=? AND source_json IS NOT NULL ORDER BY created_at DESC,rowid DESC LIMIT 1').get(owner.id, id);
        if (cloud?.source_revision === revision(doc as unknown as import('./analysis.js').ProjectSource)) doc.sourceUploaded = true;
        if (existing) db.prepare('UPDATE projects SET document=?, revision=revision+1 WHERE owner_id=? AND id=?').run(JSON.stringify(doc), owner.id, id);
        else db.prepare('INSERT INTO projects(owner_id,id,document,revision) VALUES(?,?,?,0)').run(owner.id, id, JSON.stringify(doc));
        revisions[id] = existing ? existing.revision + 1 : 0;
        changed = true;
      }
      for (const { id, base } of deletes) {
        const existing = stored(id);
        if (!existing || existing.archived_at) continue; // 이미 삭제됐다.
        if (existing.revision !== base) { conflicts.push({ id, reason: 'changed' }); continue; }
        informationJobs.assertNoReservedSourceChange(owner.id, id, revision(JSON.parse(existing.document)));
        db.prepare('UPDATE projects SET archived_at=? WHERE owner_id=? AND id=?').run(new Date().toISOString(), owner.id, id);
        changed = true;
      }
      if (changed) db.prepare('UPDATE users SET workspace_version=workspace_version+1 WHERE id=?').run(owner.id);
      const version = Number(db.prepare('SELECT workspace_version FROM users WHERE id=?').get(owner.id)?.workspace_version);
      return { version, revisions, conflicts };
    });
    res.json(result);
  });
  // 브랜드 키트는 계정에 저장해 다른 브라우저·기기에서도 같은 설정을 쓴다.
  const BRAND_CAPTIONS = ['clean', 'bold', 'minimal'];
  app.get('/api/preferences/brand', (req, res) => {
    const owner = security.user(req);
    const row = db.prepare("SELECT value FROM user_preferences WHERE user_id=? AND key='brand'").get(owner.id);
    res.json({ brand: row ? JSON.parse(String(row.value)) : null });
  });
  app.put('/api/preferences/brand', (req, res) => {
    const owner = security.user(req); const body = validate.object(req.body);
    const name = typeof body.name === 'string' ? body.name.trim() : '';
    if (!name || name.length > 40 || typeof body.color !== 'string' || !/^#[\da-f]{6}$/i.test(body.color) || typeof body.caption !== 'string' || !BRAND_CAPTIONS.includes(body.caption)) {
      throw new HttpError(400, 'INVALID_BRAND', '브랜드 이름(40자 이하), 색상, 자막 스타일을 확인해 주세요.');
    }
    const brand = { name, color: body.color.toLowerCase(), caption: body.caption };
    db.prepare(`INSERT INTO user_preferences(user_id,key,value,updated_at) VALUES(?,'brand',?,?)
      ON CONFLICT(user_id,key) DO UPDATE SET value=excluded.value, updated_at=excluded.updated_at`).run(owner.id, JSON.stringify(brand), new Date().toISOString());
    res.json({ brand });
  });
  app.get('/api/projects/:id', (req, res) => {
    const owner = security.user(req);
    const row = db.prepare('SELECT document FROM projects WHERE owner_id=? AND id=? AND archived_at IS NULL').get(owner.id, String(req.params.id)) as { document: string } | undefined;
    if (!row) throw new HttpError(404, 'NOT_FOUND', '프로젝트를 찾을 수 없습니다.');
    res.json({ project: JSON.parse(row.document) });
  });
  mountAdmin(app, db, security, informationJobs.assertNoReservedSourceChange);
  app.use('/api', (_req, _res) => { throw new HttpError(404, 'NOT_FOUND', 'API를 찾을 수 없습니다.'); });
  if (options.staticDirectory) {
    const directory = resolve(options.staticDirectory);
    if (!existsSync(resolve(directory, 'index.html'))) throw new Error('FRONTEND_DIST에 빌드된 index.html이 없습니다.');
    app.use(express.static(directory));
    app.get('/{*path}', (_req, res) => res.sendFile('index.html', { root: directory }));
  }
  const errors: ErrorRequestHandler = (error, _req, res, next) => {
    if (res.headersSent) return next(error);
    const known = error instanceof HttpError;
    const parse = error?.type === 'entity.parse.failed'; const large = error?.type === 'entity.too.large';
    if (known && error.retryAfter) res.set('Retry-After', String(error.retryAfter));
    else if (known && error.status === 429) res.set('Retry-After', '900');
    if (!known && !parse && !large) console.error('API error:', error instanceof Error ? error.message : 'unknown');
    res.status(known ? error.status : parse ? 400 : large ? 413 : 500).json({ code: known ? error.code : 'REQUEST_FAILED', message: known ? error.message : parse ? 'JSON 형식을 확인해 주세요.' : large ? '요청 크기가 너무 큽니다.' : '요청을 처리하지 못했습니다.',
      ...(known && error.requestId && { requestId: error.requestId }) });
  };
  app.use(errors);
  return app;
}
