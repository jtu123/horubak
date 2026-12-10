/** Authenticated local application acceptance; tracking observations are immutable fixtures, rendering is native production Python. */
import assert from 'node:assert/strict';
import { randomUUID, createHash } from 'node:crypto';
import { createServer } from 'node:http';
import { once } from 'node:events';
import { createReadStream } from 'node:fs';
import { copyFile, mkdir, readFile, readdir, stat, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { spawn, spawnSync } from 'node:child_process';
import { setTimeout as delay } from 'node:timers/promises';
import { openDatabase } from '../../backend/src/database.ts';
import { createApp } from '../../backend/src/server.ts';
import { revision } from '../../backend/src/analysis.ts';
const dependencies = process.env.CODEX_NODE_MODULES;
const { chromium } = await import(dependencies ? pathToFileURL(resolve(dependencies, 'playwright-core/index.mjs')).href : 'playwright-core');
const fixture = resolve(process.argv[2]);
const sourceFile = process.argv[3] || 'fixture-source.mp4';
const python = process.env.HORUBAK_RENDER_PYTHON;
const ffmpeg = process.env.FFMPEG_BINARY;
const ffprobe = process.env.FFPROBE_BINARY;
assert.ok(python && ffmpeg && ffprobe, 'Explicit local Python/FFmpeg/FFprobe paths are required');
const artifacts = resolve(fixture, 'app-acceptance-' + Date.now()); await mkdir(artifacts, { recursive: true });
const moduleFiles = ['backend/src/auto-crop-plan.ts','backend/src/auto-crop.ts','backend/src/cloud-render.ts','backend/src/render-snapshot.ts','ai-server/media_render.py','ai-server/auto_crop_render.py','frontend/src/components/VideoPreview.tsx','frontend/src/services/useAutoCrop.ts','frontend/src/presented-video-frames.ts','frontend/src/auto-crop.ts',...(await readdir(resolve('frontend/dist/assets'))).filter(name => name.endsWith('.js')).map(name => 'frontend/dist/assets/' + name)];
const moduleHashes = async () => Object.fromEntries(await Promise.all(moduleFiles.map(async file => [file, createHash('sha256').update(await readFile(resolve(file))).digest('hex')])));
const startHashes = await moduleHashes();
const db = openDatabase(':memory:');
const providerRequests = [], renders = [], plans = [], checks = [], errors = [];
let source, project, job;
const config = { protocol: 'mp4-v1', enabled: true, mode: 'cloud', maxClipSeconds: 60, maxOutputBytes: 134217728,
  processingTimeoutSeconds: 120, totalTimeoutSeconds: 180, layouts: ['full', 'speaker'], autoCropVersion: 1 };
const marker = t => t < 15 ? 80 + 8 * t : 470 - 5 * (t - 15);
function trackingWindow() {
 const scenes = [{ id: 'scene-a', start: 0, end: 15 }, { id: 'scene-b', start: 15, end: 32 }];
 return { schemaVersion: 1, sourceSha256: 'a'.repeat(64), source: { width: 640, height: 360, duration: 32 }, range: { start: 0, end: 32, sampleFps: 2 },
  model: { name: 'independently-labeled-marker', version: '1', sha256: 'b'.repeat(64) }, scenes,
  tracks: scenes.flatMap(scene => ['target', 'other'].map(id => ({ id: id + scene.id, sceneId: scene.id, classId: 0, label: 'person', start: scene.start, end: scene.end - .5, meanConfidence: .99,
    observations: Array.from({ length: (scene.end - scene.start) * 2 }, (_, i) => { const t = scene.start + i / 2; return { time: t, bbox: [(id === 'target' ? marker(t) : 300) / 640, 130 / 360, 40 / 640, 80 / 360], confidence: .99 }; }), gaps: [] }))),
  recommendations: scenes.map(scene => ({ sceneId: scene.id, trackId: 'target' + scene.id, reason: 'red marker identified before crop planning' })), warnings: [] };
}
async function nativeRender(body) {
 const file = resolve(artifacts, 'render-' + renders.length + '.mp4');
 const request = resolve(artifacts, 'render-' + renders.length + '.json'); await writeFile(request, JSON.stringify(body));
 const code = `import sys,json,threading,shutil\nfrom pathlib import Path\nsys.path.insert(0,sys.argv[1])\nfrom media_render import validate_request,RenderSession\nvalue=validate_request(json.loads(sys.stdin.read()))\nlock=threading.Lock();lock.acquire()\nsession=RenderSession(lock,value)\ntry:\n session.encode()\n shutil.copyfile(session.output,sys.argv[2])\nfinally:\n session.close()\n`;
 const result = await new Promise((done, reject) => {
  const child = spawn(python, ['-B', '-c', code, resolve('ai-server'), file], { env: { ...process.env, TRACKING_STORAGE_DRIVER: 'local', TRACKING_LOCAL_DIRECTORY: resolve(artifacts, 'store'), PYTHONDONTWRITEBYTECODE: '1' }, windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] });
  let stderr = ''; child.stderr.on('data', chunk => stderr += chunk); child.on('error', reject); child.on('close', exit => done({ exit, stderr })); child.stdin.end(JSON.stringify(body));
 });
 assert.equal(result.exit, 0, result.stderr); renders.push({ file, request, clipId: body.clipId, frames: body.cropPlan?.frames.length }); return readFile(file);
}
const provider = createServer(async (req, res) => {
 try {
  if (req.url === '/fixture.mp4') {
   const file = resolve(fixture, sourceFile), size = (await stat(file)).size, match = /bytes=(\d+)-(\d*)/.exec(req.headers.range || '');
   const start = match ? Number(match[1]) : 0, end = match && match[2] ? Math.min(Number(match[2]), size - 1) : size - 1;
   res.writeHead(match ? 206 : 200, { 'content-type': 'video/mp4', 'accept-ranges': 'bytes', 'content-length': end - start + 1, ...(match ? { 'content-range': `bytes ${start}-${end}/${size}` } : {}) }); createReadStream(file, { start, end }).pipe(res); return;
  }
  assert.equal(req.headers.authorization, 'Bearer ' + 'q'.repeat(32)); providerRequests.push(req.url);
  let text = ''; for await (const chunk of req) text += chunk; const body = text ? JSON.parse(text) : {};
  if (req.url === '/api/media/render') { const bytes = await nativeRender(body); res.writeHead(200, { 'content-type': 'video/mp4', 'X-Horubak-Render-Protocol': 'mp4-v1', 'X-Horubak-Render-Bytes': String(bytes.length) }); res.end(bytes); return; }
  const value = req.url === '/api/media/config' ? config : req.url === '/api/full-tracking/jobs/status' ? job
   : req.url === '/api/full-tracking/jobs/window' ? { result: body.start === 0 ? trackingWindow() : null }
   : req.url === '/api/full-tracking/source/playback' ? { url: `http://127.0.0.1:${provider.address().port}/fixture.mp4` } : null;
  if (value === null) { res.writeHead(503, { 'content-type': 'application/json' }); res.end(JSON.stringify({ code: 'UNEXPECTED_LOCAL_PROVIDER_REQUEST' })); return; }
  res.setHeader('content-type', 'application/json'); res.end(JSON.stringify(value));
 } catch (error) { errors.push(String(error)); if (!res.headersSent) res.writeHead(500); res.end(); }
});
provider.listen(0, '127.0.0.1'); await once(provider, 'listening');
const server = createServer(); server.listen(0, '127.0.0.1'); await once(server, 'listening');
const base = `http://127.0.0.1:${server.address().port}`;
const app = await createApp(db, { origin: base, secureCookies: false, rateLimit: 1000, staticDirectory: resolve('frontend/dist'), analysis: { baseUrl: `http://127.0.0.1:${provider.address().port}`, serviceToken: 'q'.repeat(32), fullTrackingEnabled: true } }); server.on('request', app);
const browser = await chromium.launch({ channel: 'chrome', headless: true });
let context = await browser.newContext({ viewport: { width: 1440, height: 1100 }, acceptDownloads: true }); let page = await context.newPage();
function observe(p) { p.on('pageerror', error => errors.push(String(error))); p.on('response', response => { if (response.url().endsWith('/crop-plan') && response.status() === 200) void response.json().then(value => plans.push(value)).catch(() => {}); }); }
observe(page);
const username = 'crop' + randomUUID().replaceAll('-', '').slice(0, 6), password = randomUUID().replaceAll('-', '').slice(0, 14);
const currentProject = () => JSON.parse(db.prepare('SELECT document FROM projects WHERE id=?').get(project.id).document);
const check = (name, evidence) => checks.push({ name, pass: true, evidence });
const waitSaved = async () => { await page.waitForFunction(() => document.body.textContent.includes('서버 저장 완료') || document.body.textContent.includes('서버에 저장됨') || document.body.textContent.includes('저장 완료'), null, { timeout: 2000 }).catch(() => {}); await delay(800); };
const readyCrop = async () => { await page.getByRole('status').filter({ hasText: '자동 구도 적용' }).first().waitFor({ timeout: 30000 }); };
try {
 await page.goto(base + '/login');
 const auth = await page.evaluate(async ({ username, password }) => { const csrf = await (await fetch('/api/auth/csrf')).json(); const r = await fetch('/api/auth/username/signup', { method: 'POST', headers: { 'content-type': 'application/json', 'X-CSRF-Token': csrf.csrfToken }, body: JSON.stringify({ username, password, name: 'Local Crop QA', email: username + '@example.invalid' }) }); if (!r.ok) throw Error('Local signup failed '+r.status+' '+JSON.stringify(await r.json())); return (await r.json()).user; }, { username, password });
 const id = randomUUID(), uploadId = randomUUID(), clipId = randomUUID(), jobId = randomUUID(), now = new Date().toISOString();
 const storePath = resolve(artifacts, 'store', 'originals', auth.id, id, uploadId); await mkdir(resolve(storePath, '..'), { recursive: true }); await copyFile(resolve(fixture, sourceFile), storePath);
 const sourceStat = await stat(storePath, { bigint: true });
 source = { uploadId, filename: 'fixture-source.mp4', size: Number(sourceStat.size), duration: 32, width: 640, height: 360, objectKey: `originals/${auth.id}/${id}/${uploadId}`, generation: String(sourceStat.mtimeNs), checksum: 'crc32-12345678' };
 const edit = { candidateId: 'manual', start: .25, end: 30.25, subtitle: '', subtitleSize: 26, subtitleColor: '#ffffff', subtitleVisible: false, subtitleHighlightKeywords: [], subtitleHighlightColor: '#ffe18b', subtitleBold: true, subtitlePosition: 'bottom', cropX: 24, cropY: 45, scale: 1.35, contextApplied: false, layout: 'speaker', aspectRatio: '9:16' };
 project = { id, title: '자동 구도 로컬 수락', source: 'file', sourceName: source.filename, sourceUploaded: true, genre: 'general', status: 'completed', createdAt: now, updatedAt: now, favorite: false, progress: 100, duration: 32, fileSize: source.size, activeClipId: clipId, clips: [{ id: clipId, title: '자동 구도 검증 클립', edit, createdAt: now, updatedAt: now }] };
 job = { id: jobId, state: 'completed', source, processedSeconds: 32, duration: 32, sampleFps: 2, chunkSeconds: 60, completedChunks: 1, totalChunks: 1, sourceSha256: 'a'.repeat(64), error: null, createdAt: now, updatedAt: now };
 db.prepare('INSERT INTO projects(owner_id,id,document) VALUES(?,?,?)').run(auth.id, id, JSON.stringify(project));
 db.prepare('INSERT INTO tracking_source_uploads(owner_id,project_id,upload_id,source_revision,filename,size,content_type,session_json,source_json,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?,?,?,?)').run(auth.id, id, uploadId, revision(project), source.filename, source.size, 'video/mp4', '{}', JSON.stringify(source), now, now);
 db.prepare('INSERT INTO tracking_full_jobs(id,owner_id,project_id,source_revision,upload_id,source_json,job_json,provisioned,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?,?,?)').run(jobId, auth.id, id, revision(project), uploadId, JSON.stringify(source), JSON.stringify(job), 1, now, now);
 const editor = `${base}/projects/${id}/editor?clip=${clipId}`;
 await page.goto(editor); await page.getByRole('tab', { name: '구도', exact: true }).click();
 const toggle = page.getByRole('switch', { name: '피사체 자동 구도', exact: true }); await toggle.waitFor(); await page.waitForFunction(() => !document.querySelector('[role=switch]')?.disabled);
 await toggle.click(); await readyCrop(); assert.equal(currentProject().clips[0].edit.autoCrop.jobId, jobId); assert.equal(currentProject().clips[0].edit.cropX, 24);
 await page.locator('.preview-player video').evaluate(node => { node.currentTime = 5; }); await page.waitForFunction(() => document.querySelector('.preview-player video')?.dataset.cropFrame !== undefined);
 const previewStyle = await page.locator('.preview-player video').evaluate(node => ({ left: node.style.left, width: node.style.width, mode: node.style.objectFit, frame: node.dataset.cropFrame })); assert.equal(previewStyle.mode, 'fill'); assert.notEqual(previewStyle.width, '100%');
 check('실제 인증 앱 자동 구도 opt-in·저장 ACK·표시 프레임', { jobId, sourceFile, previewStyle, fingerprint: plans.at(-1)?.fingerprint });
 await page.locator('.preview-player video').evaluate(node => { node.currentTime = 30.1; window.clipEndMax = 0; const step = () => { window.clipEndMax = Math.max(window.clipEndMax, node.currentTime); window.clipEndRaf = requestAnimationFrame(step); }; window.clipEndRaf = requestAnimationFrame(step); });
 await page.getByRole('button', { name: '미리보기 재생', exact: true }).click(); await page.getByRole('button', { name: '일시 정지', exact: true }).waitFor(); await page.getByRole('button', { name: '미리보기 재생', exact: true }).waitFor({ timeout: 2000 });
 const endGuard = await page.locator('.preview-player video').evaluate(node => { cancelAnimationFrame(window.clipEndRaf); return { currentTime: node.currentTime, maximum: window.clipEndMax, paused: node.paused }; }); assert.ok(endGuard.paused && endGuard.currentTime < 1 && endGuard.maximum < 30.5); check('저 프레임률의 다음 표시 프레임 전에 클립 종료 제어', endGuard); await page.screenshot({ path: resolve(artifacts, 'editor-auto.png'), fullPage: true });
 await page.getByRole('switch', { name: '피사체 자동 구도', exact: true }).click(); await waitSaved();
 const manualStyle = await page.locator('.preview-player video').evaluate(node => ({ left: node.style.left, width: node.style.width, fit: node.style.objectFit, wrapper: node.parentElement.style.transform })); assert.equal(manualStyle.left, ''); assert.equal(manualStyle.width, ''); assert.ok(manualStyle.wrapper.includes('1.35')); assert.equal(currentProject().clips[0].edit.autoCrop, undefined); assert.equal(currentProject().clips[0].edit.cropX, 24);
 check('자동 해제 시 수동 구도와 DOM 크기·위치 복원', manualStyle);
 await page.getByRole('button', { name: /실행 취소|편집 실행 취소|되돌리기/ }).first().click(); await readyCrop(); assert.equal(currentProject().clips[0].edit.autoCrop.jobId, jobId); check('Undo 자동 모드 복원', { jobId });
 await page.getByRole('tab', { name: 'AI 검토', exact: true }).click(); await page.getByRole('button', { name: '화면 보존', exact: true }).click(); await page.getByRole('button', { name: '원본 전체 화면 적용', exact: true }).click(); await waitSaved();
 assert.equal(currentProject().clips[0].edit.autoCrop, undefined); assert.equal(currentProject().clips[0].edit.layout, 'full');
 const fullStyle = await page.locator('.preview-player video').evaluate(node => ({ fit: getComputedStyle(node).objectFit, left: node.style.left, width: node.style.width })); assert.equal(fullStyle.fit, 'contain'); assert.equal(fullStyle.left, '');
 check('AI 보조 원본 전체 적용이 자동 구도를 해제하고 Undo로 복원', fullStyle); await page.getByRole('button', { name: /실행 취소|편집 실행 취소|되돌리기/ }).first().click(); await readyCrop(); assert.equal(currentProject().clips[0].edit.autoCrop.jobId, jobId);
 await page.goto(`${base}/projects/${id}/results?clip=${clipId}`); await readyCrop();
 const downloadPromise = page.waitForEvent('download'); await page.getByRole('button').filter({ hasText: 'MP4 영상' }).click(); const download = await downloadPromise; const mp4 = resolve(artifacts, 'download.mp4'); await download.saveAs(mp4);
 const probe = spawnSync(ffprobe, ['-v', 'error', '-show_entries', 'format=duration:stream=width,height,codec_name', '-of', 'json', mp4], { encoding: 'utf8', windowsHide: true }); assert.equal(probe.status, 0); const media = JSON.parse(probe.stdout); assert.ok(media.streams.some(s => s.width === 1080 && s.height === 1920)); assert.ok(Math.abs(Number(media.format.duration) - 30) < .1);
 check('결과 화면에서 현재 계획으로 실제 MP4 다운로드·디코딩', { renders: renders.length, media, sha256: createHash('sha256').update(await readFile(mp4)).digest('hex') });
 const expectedEdit = currentProject().clips[0].edit, expectedFingerprint = plans.at(-1).fingerprint;
 await context.close(); context = await browser.newContext({ viewport: { width: 1440, height: 1100 } }); page = await context.newPage(); observe(page);
 await page.goto(base + '/login'); await page.getByLabel('아이디', { exact: true }).fill(username); await page.getByLabel('비밀번호', { exact: true }).fill(password); await page.getByRole('button', { name: '로그인', exact: true }).click(); await page.waitForURL(url => !url.pathname.startsWith('/login'));
 await page.goto(`${base}/projects/${id}/results?clip=${clipId}`); await readyCrop(); assert.deepEqual(currentProject().clips[0].edit, expectedEdit); assert.equal(plans.at(-1).fingerprint, expectedFingerprint); check('새 브라우저 재로그인에서 같은 편집·계획 복원', { fingerprint: expectedFingerprint, modelCalls: 0 });
 await page.goto(editor); await page.getByRole('tab', { name: '구도', exact: true }).click(); await readyCrop();
 await page.getByRole('switch', { name: '피사체 자동 구도', exact: true }).click(); await waitSaved();
 let held = false; await page.route('**/api/workspace/session', async route => { if (route.request().method() === 'PUT') { held = true; await delay(1500); } await route.continue(); });
 await page.getByRole('switch', { name: '피사체 자동 구도', exact: true }).click(); await page.waitForFunction(() => document.body.textContent.includes('자동 구도 설정을 서버에 저장한 뒤')); for(let i=0;!held&&i<100;i++) await delay(20); assert.ok(held); check('ACK 이전 자동 계획 적용·출력 해제', { savedPlanRequired: true }); await readyCrop(); await page.unroute('**/api/workspace/session');
 let slow = false; await page.route('**/crop-plan', async route => { const response = await route.fetch(); slow = true; await delay(1000); await route.fulfill({ response }).catch(() => {}); });
 await page.getByRole('button', { name: '자동 구도 다시 확인' }).click(); while (!slow) await delay(20); await page.getByRole('switch', { name: '피사체 자동 구도', exact: true }).click(); await delay(1400); assert.equal(await page.getByRole('switch').getAttribute('aria-checked'), 'false'); assert.equal(await page.getByText('자동 구도 적용', { exact: true }).count(), 0); check('늦은 자동 계획 응답이 수동 변경을 덮어쓰지 않음', {}); await page.unroute('**/crop-plan');
 await page.getByRole('switch', { name: '피사체 자동 구도', exact: true }).click(); await readyCrop(); const beforeSelection = plans.at(-1).fingerprint;
 await page.getByRole('tab', { name: '피사체', exact: true }).click();
 await page.getByRole('radio', { name: /person · otherscene-a/ }).click(); await page.getByText('주요 대상을 저장했어요. 자동 구도를 다시 확인해 주세요.', { exact: true }).waitFor();
 await page.getByRole('tab', { name: '구도', exact: true }).click(); await readyCrop(); assert.notEqual(plans.at(-1).fingerprint, beforeSelection); check('저장한 대상 변경 후 계획 갱신', { before: beforeSelection, after: plans.at(-1).fingerprint });
 await page.screenshot({ path: resolve(artifacts, 'editor-restored.png'), fullPage: true });
 const allowed = new Set(['/api/media/config', '/api/media/render', '/api/full-tracking/jobs/status', '/api/full-tracking/jobs/window', '/api/full-tracking/source/playback']); assert.ok(providerRequests.every(path => allowed.has(path))); assert.equal(errors.length, 0, errors.join('\n'));
 const endHashes = await moduleHashes(); assert.deepEqual(endHashes, startHashes, 'Implementation changed while the acceptance scenario was running');
 const result = { pass: true, implementation: { startHashes, endHashes, stable: true }, baseline: 'ee5bf40', sourceFile, sourceTime: [.25, 30.25], modelCalls: 0, checks, providerRequests, renderRequests: renders, planFingerprints: plans.map(p => p.fingerprint), errors }; await writeFile(resolve(artifacts, 'app-acceptance.json'), JSON.stringify(result, null, 2)); console.log(JSON.stringify({ pass: true, artifacts, checks: checks.map(c => c.name), renderRequests: renders.length, modelCalls: 0 }));
} catch (error) { await page.screenshot({ path: resolve(artifacts, 'failure.png'), fullPage: true }).catch(() => {}); await writeFile(resolve(artifacts, 'failure.json'), JSON.stringify({ error: String(error), stack: error.stack, checks, providerRequests, errors }, null, 2)); throw error;
} finally { await browser.close(); server.closeAllConnections(); provider.closeAllConnections(); await Promise.all([new Promise(done => server.close(done)), new Promise(done => provider.close(done))]); db.close(); }
