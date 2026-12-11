import type { DemoUser, Project } from '../types';

export const SERVER_AUTH = import.meta.env.VITE_AUTH_MODE !== 'demo';
export const MP4_RENDER_ENABLED = import.meta.env.VITE_MP4_RENDER_ENABLED === 'true';
export class ApiError extends Error {
  constructor(public status: number, public code: string, message: string) { super(message); }
}
let csrf = '';
let pendingCsrf: Promise<void> | undefined;
async function csrfToken() {
  if (csrf) return;
  if (!pendingCsrf) pendingCsrf = request<{ csrfToken: string }>('/api/auth/csrf').then(result => { csrf = result.csrfToken; }).finally(() => { pendingCsrf = undefined; });
  await pendingCsrf;
}
export async function request<T>(path: string, options: RequestInit = {}, timeoutMs?: number): Promise<T> {
  options.signal?.throwIfAborted();
  const mutating = !!options.method && !['GET', 'HEAD'].includes(options.method);
  if (mutating) await csrfToken();
  options.signal?.throwIfAborted();
  let response: Response;
  try {
    const multipart = options.body instanceof FormData;
    const timeout = AbortSignal.timeout(timeoutMs ?? (multipart ? 6 * 60 * 1000 : 15000));
    const signal = options.signal ? AbortSignal.any([options.signal, timeout]) : timeout;
    const headers = new Headers(options.headers);
    if (mutating) {
      headers.set('X-CSRF-Token', csrf);
      if (!multipart && !headers.has('Content-Type')) headers.set('Content-Type', 'application/json');
    }
    response = await fetch(path, { ...options, signal, credentials: 'same-origin', headers });
  } catch (error) {
    if (options.signal?.aborted) throw error;
    if (error instanceof DOMException && error.name === 'TimeoutError') throw new ApiError(408, 'REQUEST_TIMEOUT', '처리 시간이 초과됐어요. 잠시 후 저장된 결과를 다시 확인해 주세요.');
    throw new ApiError(0, 'UNREACHABLE', '서버에 연결하지 못했어요. 서버 실행 상태를 확인해 주세요.');
  }
  const type = response.headers.get('content-type') ?? '';
  if (!type.includes('application/json')) throw new ApiError(response.status, 'API_UNAVAILABLE', '서버에 연결하지 못했어요. 잠시 후 다시 시도해 주세요.');
  let body;
  try { body = await response.json(); } catch { throw new ApiError(response.status, 'INVALID_RESPONSE', '서버 응답을 읽지 못했어요. 다시 시도해 주세요.'); }
  if (!response.ok) {
    if (body.code === 'CSRF_REJECTED' || response.status === 401) csrf = '';
    throw new ApiError(response.status, body.code ?? 'REQUEST_FAILED', body.message ?? '요청을 처리하지 못했어요.');
  }
  if (typeof body.csrfToken === 'string') csrf = body.csrfToken;
  return body as T;
}
export async function requestBlob(path: string, options: RequestInit = {}, timeoutMs = 180000, policy?: { maxBytes: number; protocol?: string }) {
  options.signal?.throwIfAborted();
  if (!MP4_RENDER_ENABLED) throw new ApiError(503, 'MP4_RENDER_NOT_CONNECTED', 'MP4 출력 서버가 아직 연결되지 않았어요. 자막과 편집 정보는 내려받을 수 있어요.');
  const mutating = !!options.method && !['GET', 'HEAD'].includes(options.method);
  if (mutating) await csrfToken();
  options.signal?.throwIfAborted();
  const headers = new Headers(options.headers);
  if (mutating) { headers.set('X-CSRF-Token', csrf); if (!headers.has('Content-Type')) headers.set('Content-Type', 'application/json'); }
  const signal = options.signal ? AbortSignal.any([options.signal, AbortSignal.timeout(timeoutMs)]) : AbortSignal.timeout(timeoutMs);
  const response = await fetch(path, { ...options, credentials: 'same-origin', headers, signal });
  if (!response.ok) {
    const body = await response.json().catch(() => null);
    const code = typeof body?.code === 'string' ? body.code : 'RENDER_FAILED';
    const message = typeof body?.message === 'string' ? body.message : 'MP4 영상을 만들지 못했어요. 서버와 FFmpeg 상태를 확인해 주세요.';
    if (code === 'CSRF_REJECTED' || response.status === 401) csrf = '';
    throw new ApiError(response.status, code, message);
  }
  if (response.headers.get('content-type')?.split(';')[0].trim().toLowerCase() !== 'video/mp4') {
    await response.body?.cancel();
    throw new ApiError(502, 'INVALID_RENDER_RESPONSE', '렌더 서버에서 MP4 영상을 받지 못했어요. 연결 설정을 확인해 주세요.');
  }
  if (!policy) return response.blob();
  const declared = Number(response.headers.get('X-Horubak-Render-Bytes'));
  if (policy.protocol && (response.headers.get('X-Horubak-Render-Protocol') !== policy.protocol
    || !Number.isSafeInteger(declared) || declared <= 0 || declared > policy.maxBytes)) {
    await response.body?.cancel();
    throw new ApiError(502, 'INVALID_RENDER_RESPONSE', '출력 서버의 영상 응답을 확인하지 못했어요.');
  }
  const reader = response.body?.getReader();
  if (!reader) throw new ApiError(502, 'INVALID_RENDER_RESPONSE', 'MP4 영상을 받지 못했어요.');
  const stopReading = () => { void reader.cancel().catch(() => {}); };
  signal.addEventListener('abort', stopReading, { once: true });
  const chunks: BlobPart[] = []; let size = 0;
  try {
    while (true) {
      signal.throwIfAborted();
      const part = await reader.read();
      if (part.done) break;
      size += part.value.byteLength;
      if (size > policy.maxBytes || policy.protocol && size > declared) throw new ApiError(502, 'INVALID_RENDER_RESPONSE', '출력 영상의 크기가 허용 범위를 넘었어요.');
      chunks.push(part.value);
    }
    signal.throwIfAborted();
    if (!size || policy.protocol && size !== declared) throw new ApiError(502, 'INVALID_RENDER_RESPONSE', '영상 다운로드가 완료되지 않았어요. 다시 시도해 주세요.');
    return new Blob(chunks, { type: 'video/mp4' });
  } catch (error) { await reader.cancel().catch(() => {}); throw error; }
  finally { signal.removeEventListener('abort', stopReading); reader.releaseLock(); }
}
export interface ServerWorkspace { ownerId: string; projects: Project[]; version: number; revisions: Record<string, number> }
export interface WorkspaceChanges { changes: Array<{ project: Project; revision: number | null }>; deletes: Array<{ id: string; revision: number }> }
export interface WorkspaceSaveResult { version: number; revisions: Record<string, number>; conflicts: Array<{ id: string; reason: 'changed' | 'deleted' | 'exists' }> }
export interface BrandPreset { name: string; color: string; caption: string }
export type SocialProvider = 'naver' | 'google' | 'apple';
export const authApi = {
  me: () => request<{ user: DemoUser }>('/api/auth/me'),
  login: (username: string, password: string) => request<{ user: DemoUser }>('/api/auth/username/login', { method: 'POST', body: JSON.stringify({ username, password }) }),
  signup: (name: string, email: string, username: string, password: string) => request<{ user: DemoUser }>('/api/auth/username/signup', { method: 'POST', body: JSON.stringify({ name, email, username, password }) }),
  startSocialLogin: (provider: SocialProvider) => request<{ authorizationUrl: string }>(`/api/auth/social/${provider}/start`, { method: 'POST', body: '{}' }),
  logout: async (ownerId: string) => {
    csrf = '';
    await request('/api/auth/session/logout', { method: 'POST', body: JSON.stringify({ ownerId }) });
    csrf = '';
  },
};
export const workspaceApi = {
  uploadCapabilities: (signal?: AbortSignal) => request<{ sourceUploads?: boolean; resumableSourceUploads?: boolean }>('/api/health', { signal }),
  registerFile: async (file: File, project: Project, version: number, ownerId: string, signal?: AbortSignal) => {
    const form = new FormData();
    form.set('file', file);
    form.set('projectId', project.id);
    form.set('projectName', project.title);
    form.set('genre', project.genre);
    form.set('inputType', 'FILE');
    if (project.contentProfile) form.set('contentProfile', JSON.stringify(project.contentProfile));
    const { data } = await request<{ data: { project: Project; version: number } }>('/api/projects', {
      method: 'POST', body: form, signal,
      headers: { 'X-Workspace-Owner': ownerId, 'X-Workspace-Version': String(version) },
    });
    return data;
  },
  load: async () => {
    const workspace = await request<ServerWorkspace>('/api/workspace');
    if (typeof workspace?.ownerId !== 'string' || !workspace.ownerId || !workspace.revisions || typeof workspace.revisions !== 'object') {
      throw new ApiError(503, 'WORKSPACE_SERVER_OUTDATED', '작업공간 서버를 업데이트 중이에요. 잠시 후 다시 불러와 주세요.');
    }
    return workspace;
  },
  save: async ({ changes, deletes }: WorkspaceChanges, ownerId: string) => {
    try {
      return await request<WorkspaceSaveResult>('/api/workspace/projects', { method: 'PUT', body: JSON.stringify({ ownerId, changes, deletes }) });
    } catch (error) {
      if (error instanceof ApiError && error.status === 404) {
        throw new ApiError(503, 'WORKSPACE_SERVER_OUTDATED', '작업공간 서버를 업데이트 중이에요. 편집 정보를 백업하거나 잠시 후 다시 시도해 주세요.');
      }
      throw error;
    }
  },
};
export const preferencesApi = {
  brand: () => request<{ brand: BrandPreset | null }>('/api/preferences/brand'),
  saveBrand: (brand: BrandPreset) => request<{ brand: BrandPreset }>('/api/preferences/brand', { method: 'PUT', body: JSON.stringify(brand) }),
};
export interface AdminOverview {
  users: number; activeUsers: number; admins: number; projects: number; archivedProjects: number;
  database: string; analysis: string; rendering: string; checkedAt: string; recentFrom: string; recentSignups: number;
}
export interface AnalysisConnectivity {
  status: 'verified'; scope: 'authenticated-service'; checkedAt: string;
}
export async function checkAnalysisConnectivity(signal?: AbortSignal): Promise<AnalysisConnectivity> {
  const result = await request<AnalysisConnectivity>('/api/admin/analysis/connectivity', { signal });
  if (!result || result.status !== 'verified' || result.scope !== 'authenticated-service' || typeof result.checkedAt !== 'string' || !Number.isFinite(Date.parse(result.checkedAt))) {
    throw new ApiError(502, 'INVALID_ANALYSIS_RESPONSE', '분석 서버의 연결 확인 응답을 확인하지 못했어요.');
  }
  return { status: result.status, scope: result.scope, checkedAt: result.checkedAt };
}
export type AdminLoginMethod = 'password' | 'google' | 'naver' | 'apple' | 'legacy';
export const ADMIN_LOGIN_METHOD_LABELS: Record<AdminLoginMethod, string> = {
  password: '아이디·비밀번호', google: '구글', naver: '네이버', apple: '애플', legacy: '기존 이메일 계정',
};
export interface Member {
  id: string; name: string; email: string; username: string | null; loginMethods: AdminLoginMethod[];
  role: 'user' | 'admin'; status: 'active' | 'suspended'; createdAt: string; lastLoginAt: string | null; projectCount: number;
}
export interface AdminMemberDetail extends Member { archivedProjectCount: number }
export interface AdminProject { id: string; ownerId: string; ownerName: string; ownerEmail: string; archivedAt: string | null; title: string; status: string; updatedAt: string | null; clipCount: number }
export interface AdminProjectDetail extends AdminProject { source: string | null; duration: number | null; createdAt: string | null }
export interface Activity {
  id: string; action: string; targetId: string; targetKind: 'user' | 'project' | null; reason: string; createdAt: string;
  actorId: string | null; actorName: string | null; actorEmail: string | null;
}
export interface Page<T> { items: T[]; total: number; page: number; size: number }
