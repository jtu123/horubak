import { createContext, useContext, useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { ReactNode } from 'react';
import { refreshDefaultSamples, seedProjects } from './data';
import { passwordDigest } from './lib';
import { ApiError, authApi, SERVER_AUTH, workspaceApi } from './services/api';
import type { ServerWorkspace, WorkspaceChanges } from './services/api';
import { publishRegisteredProjects, registerResumableSource } from './services/project-registration';
import type { RegistrationProgress } from './services/project-registration';
import { sourceUploadKey } from './services/source-upload';
import { addProjectClip, getProjectClips, loadProjectCollection, moveProjectClip, normalizeProject, patchProject, selectProjectClip, updateProjectClip } from './workspace-model';
import type { LoadedProjects } from './workspace-model';
import { workspaceLimitError } from './workspace-limits';
import { normalizeSignupUsername, normalizeUsername, USERNAME_RULES } from './username';
import type { Candidate, DemoAccount, DemoUser, EditState, Project, ToastMessage, WorkspaceRenderSnapshot } from './types';
import type { FullSource } from './full-tracking-model';
import { buildSceneAssemblyPlan, prepareSceneCandidates, selectSceneClips } from './scene-selection';
import type { SceneAssemblyPlan } from './scene-selection';

function read<T>(key: string, fallback: T): T {
  try { const raw = localStorage.getItem(key); return raw ? JSON.parse(raw) as T : fallback; } catch { return fallback; }
}
function loadProjects(id: string): LoadedProjects {
  try {
    const loaded = loadProjectCollection(localStorage, `moment.projects.${id}.v1`, seedProjects);
    return loaded.writeAllowed && !loaded.notice ? { ...loaded, projects: refreshDefaultSamples(loaded.projects) } : loaded;
  }
  catch { return { projects: seedProjects().map(p => normalizeProject(p)!), writeAllowed: false, notice: '브라우저 저장소를 사용할 수 없어요. 변경 내용은 이 창에서만 유지됩니다.' }; }
}

const CONFLICT_MESSAGES = {
  changed: '다른 창에서 먼저 바꾼 프로젝트예요.',
  deleted: '다른 창이나 관리자가 삭제한 프로젝트예요.',
  exists: '다른 창에서 같은 프로젝트를 이미 만들었어요.',
} as const;

/**
 * 서버에 확인된 상태(프로젝트별 revision)를 기준으로 바뀐 프로젝트만 저장한다.
 * 다른 창이 다른 프로젝트를 저장해도 충돌하지 않고, 같은 프로젝트를 먼저 바꾼 경우에만 그 프로젝트가 충돌한다.
 * version은 출력·버전 복원처럼 "이 창이 서버 전체 상태를 보고 있다"를 확인하는 값이라,
 * 다른 창의 저장이 끼어든 것을 알게 되면(stale) 다시 불러오기 전까지 스냅샷을 내주지 않는다.
 */
export function createWorkspaceSaveQueue({ ownerId, projects, version: initialVersion, revisions: initialRevisions }: ServerWorkspace, save = workspaceApi.save) {
  let version = initialVersion;
  let savedSnapshot: string | undefined = JSON.stringify(projects);
  let saved = new Map(projects.map(project => [project.id, JSON.stringify(project)]));
  let revisions = new Map(Object.entries(initialRevisions ?? {}));
  let stale = false;
  let tail = Promise.resolve();
  let pending = 0;
  let failure: Error | undefined;
  let closed = false;
  const recordFailure = (error: unknown) => {
    savedSnapshot = undefined;
    failure = error instanceof Error ? error : new Error('서버에 저장하지 못했어요.');
    return failure;
  };
  const savedWorkspace = (current: Project[]): ServerWorkspace | null => {
    if (closed || failure || pending || stale || savedSnapshot === undefined || JSON.stringify(current) !== savedSnapshot) return null;
    return { ownerId, version, projects: JSON.parse(savedSnapshot) as Project[], revisions: Object.fromEntries(revisions) };
  };
  const diff = (next: Project[]): WorkspaceChanges => {
    const ids = new Set(next.map(project => project.id));
    return {
      changes: next.filter(project => saved.get(project.id) !== JSON.stringify(project))
        .map(project => ({ project, revision: revisions.get(project.id) ?? null })),
      deletes: [...saved.keys()].filter(id => !ids.has(id) && revisions.has(id)).map(id => ({ id, revision: revisions.get(id)! })),
    };
  };

  return {
    needsSave: (next: Project[]) => pending > 0 || JSON.stringify(next) !== savedSnapshot,
    isBlocked: () => failure !== undefined,
    isStale: () => stale,
    retry: () => { failure = undefined; },
    close: () => { closed = true; },
    wait: () => tail,
    savedWorkspace,
    savedProjects: (current: Project[]) => savedWorkspace(current)?.projects ?? null,
    /** 저장할 것이 없을 때 서버의 최신 상태를 기준으로 다시 맞춘다. */
    rebase(workspace: ServerWorkspace) {
      if (closed || failure || pending || workspace.ownerId !== ownerId) return false;
      version = workspace.version; stale = false;
      savedSnapshot = JSON.stringify(workspace.projects);
      saved = new Map(workspace.projects.map(project => [project.id, JSON.stringify(project)]));
      revisions = new Map(Object.entries(workspace.revisions));
      return true;
    },
    enqueue(next: Project[]) {
      const snapshot = JSON.stringify(next);
      pending++;
      const operation = tail.then(async () => {
        if (closed) return false;
        if (failure) throw failure;
        if (snapshot === savedSnapshot) return true;
        const request = diff(next);
        if (!request.changes.length && !request.deletes.length) { savedSnapshot = snapshot; return true; }
        try {
          const result = await save(request, ownerId);
          if (closed) return false;
          const conflicted = new Set(result.conflicts.map(conflict => conflict.id));
          let applied = 0;
          for (const { project } of request.changes) {
            const revision = result.revisions[project.id];
            if (revision === undefined) continue;
            saved.set(project.id, JSON.stringify(project)); revisions.set(project.id, revision); applied++;
          }
          for (const { id } of request.deletes) {
            if (conflicted.has(id)) continue;
            saved.delete(id); revisions.delete(id); applied++;
          }
          // 이 창의 저장 말고도 다른 저장이 있었다면, 다른 프로젝트 내용은 서버와 다를 수 있다.
          if (result.version !== version + (applied ? 1 : 0)) stale = true;
          version = result.version;
          if (result.conflicts.length) {
            const first = result.conflicts[0];
            const title = next.find(project => project.id === first.id)?.title ?? '프로젝트';
            throw new ApiError(409, 'PROJECT_CONFLICT', `'${title}': ${CONFLICT_MESSAGES[first.reason] ?? CONFLICT_MESSAGES.changed} 서버 내용을 다시 불러와 주세요.`);
          }
          savedSnapshot = snapshot;
          return true;
        } catch (error) {
          throw recordFailure(error);
        }
      }).finally(() => { pending--; });
      tail = operation.then(() => {}, () => {});
      return operation;
    },
    async registerFile(current: Project[], id: string, register: (version: number, ownerId: string) => Promise<{ project: Project; version: number }>) {
      await tail;
      if (closed) throw new Error('작업공간 상태가 바뀌었어요. 다시 시도해 주세요.');
      if (failure) throw failure;

      try {
        const result = await register(version, ownerId);
        const project = normalizeProject(result.project);
        if (!project || project.id !== id || project.sourceUploaded !== true || result.version !== version + 1) {
          throw new Error('서버에 등록된 프로젝트를 다시 불러와 주세요.');
        }
        const projects = [project, ...current];
        version = result.version;
        saved.set(project.id, JSON.stringify(project)); revisions.set(project.id, 0);
        savedSnapshot = JSON.stringify(projects);
        return { project, projects };
      } catch (error) {
        if (error instanceof ApiError && error.status >= 400 && error.status < 500 && ![408, 409].includes(error.status)) throw error;
        throw recordFailure(error);
      }
    },
  };
}

type SaveQueue = ReturnType<typeof createWorkspaceSaveQueue>;
const CLIP_TITLE_LIMIT = 200;
const COPY_TITLE_SUFFIX = ' 복사본';
const DEMO_ACCOUNTS_KEY = 'moment.accounts.v1';
const DEMO_USERNAME = 'demo';
const DEMO_EMAIL = 'demo@moment.studio';

function availableDemoUsername(value: string, accounts: DemoAccount[]) {
  const username = normalizeSignupUsername(value);
  if (!username) throw new ApiError(400, 'INVALID_USERNAME', USERNAME_RULES);
  if (username === DEMO_USERNAME || accounts.some(account => account.username === username)) {
    throw new ApiError(409, 'USERNAME_EXISTS', '이미 사용 중인 아이디예요.');
  }
  return username;
}

function demoProfile({ id, name, email, username }: DemoAccount): DemoUser {
  return { id, name, email, username, guest: false };
}
interface Workspace {
  user: DemoUser | null; projects: Project[]; theme: 'light' | 'dark'; toasts: ToastMessage[]; storageError: boolean; storageNotice?: string;
  authLoading: boolean; authError: string; serverAuth: boolean;
  syncStatus: 'idle' | 'saving' | 'saved' | 'error' | 'conflict'; syncError: string;
  hasUnsavedChanges: boolean;
  retrySave: () => void; reloadWorkspace: () => Promise<void>;
  enterDemo: () => void;
  login: (username: string, password: string) => Promise<void>;
  signup: (name: string, email: string, username: string, password: string) => Promise<void>;
  logout: (options?: { discardUnsaved?: boolean }) => Promise<void>;
  updateProject: (id: string, patch: Partial<Project>) => boolean;
  addProject: (project: Project, file?: File) => void;
  registerProjectFile: (project: Project, file: File, signal?: AbortSignal, onProgress?: (progress: RegistrationProgress) => void) => Promise<Project>;
  deleteProject: (id: string) => boolean;
  createClip: (projectId: string, candidate?: Candidate) => string;
  createClips: (projectId: string, candidates: Candidate[]) => boolean;
  prepareSceneSelection: (projectId: string, candidates: Candidate[], source: FullSource) => boolean;
  setSceneSelection: (projectId: string, clipIds: string[], source: FullSource) => boolean;
  clearSceneSelection: (projectId: string) => boolean;
  exportScenePlan: (projectId: string, source: FullSource) => SceneAssemblyPlan | null;
  getRenderSnapshot: (projectId: string) => WorkspaceRenderSnapshot | null;
  selectClip: (projectId: string, clipId: string) => void;
  updateClip: (projectId: string, clipId: string, patch: Partial<EditState>) => boolean;
  renameClip: (projectId: string, clipId: string, title: string) => boolean;
  moveClip: (projectId: string, clipId: string, direction: -1 | 1) => boolean;
  duplicateClip: (projectId: string, clipId: string) => string;
  deleteClip: (projectId: string, clipId: string) => boolean;
  replaceVideoSource: (projectId: string, file: File, duration: number) => boolean;
  videos: Record<string, string>;
  toggleTheme: () => void;
  notify: (title: string, description?: string, kind?: ToastMessage['kind']) => void;
  dismissToast: (id: number) => void;
}
const Context = createContext<Workspace | null>(null);
export function WorkspaceProvider({ children }: { children: ReactNode }) {
  const [user, setUser] = useState<DemoUser | null>(() => { const u = read<DemoUser | null>('moment.session.v1', null); return u && typeof u.id === 'string' && typeof u.name === 'string' && (!SERVER_AUTH || u.guest === true) ? { ...u, role: 'user' } : null; });
  const [authLoading, setAuthLoading] = useState(SERVER_AUTH);
  const [authError, setAuthError] = useState('');
  const [syncStatus, setSyncStatus] = useState<Workspace['syncStatus']>('idle');
  const [syncError, setSyncError] = useState('');
  const [saveAttempt, setSaveAttempt] = useState(0);
  const [initialLoad] = useState(() => loadProjects(user?.id ?? 'guest'));
  const [projects, setProjects] = useState<Project[]>(initialLoad.projects);
  const [theme, setTheme] = useState<'light' | 'dark'>(() => read<string>('moment.theme.v1', 'light') === 'dark' ? 'dark' : 'light');
  const [toasts, setToasts] = useState<ToastMessage[]>([]);
  const [storageError, setStorageError] = useState(!initialLoad.writeAllowed);
  const [storageNotice, setStorageNotice] = useState(initialLoad.notice);
  const saveAllowed = useRef(initialLoad.writeAllowed);
  const [videos, setVideos] = useState<Record<string, string>>({});
  const urls = useRef(new Map<string, string>());
  const toastSeq = useRef(0);
  const sessionRevision = useRef(0);
  const renderSession = sessionRevision.current;
  const saveQueue = useRef<SaveQueue | null>(null);
  const sessionOperation = useRef<'logout' | 'reload' | 'upload' | null>(null);
  const registration = useRef<AbortController | null>(null);
  const currentProjects = useRef(projects);
  const notify: Workspace['notify'] = (title, description, kind = 'success') => setToasts(old => [{ id: ++toastSeq.current, title, description, kind }, ...old].slice(0, 4));
  const disconnectVideos = () => { urls.current.forEach(url => URL.revokeObjectURL(url)); urls.current.clear(); setVideos({}); };
  const replaceProjects = (next: Project[]) => { currentProjects.current = next; setProjects(next); };
  const canEdit = () => renderSession === sessionRevision.current && !sessionOperation.current;
  const limitError = (next: Project[]) => SERVER_AUTH && user && !user.guest ? workspaceLimitError(next, user.id) : undefined;
  const editProjects = (edit: (current: Project[]) => Project[], { removing = false, report = true } = {}) => {
    if (!canEdit()) {
      if (report) notify('변경 내용을 저장할 수 없어요', '작업공간 상태가 바뀌었어요. 잠시 후 다시 시도해 주세요.', 'error');
      return false;
    }
    const current = currentProjects.current;
    const next = edit(current);
    if (next === current) return false;
    const error = removing ? undefined : limitError(next);
    if (error) {
      if (report) notify('변경 내용을 저장할 수 없어요', error, 'error');
      return false;
    }
    replaceProjects(next);
    return true;
  };
  const replaceSaveQueue = (next: SaveQueue | null) => {
    sessionRevision.current++;
    registration.current?.abort();
    saveQueue.current?.close();
    saveQueue.current = next;
  };
  const switchUser = (next: DemoUser) => {
    replaceSaveQueue(null); setSyncStatus('idle'); setSyncError(''); setAuthError('');
    const loaded = loadProjects(next.id);
    saveAllowed.current = loaded.writeAllowed;
    setStorageError(!loaded.writeAllowed); setStorageNotice(loaded.notice);
    if (user?.id !== next.id) disconnectVideos();
    replaceProjects(loaded.projects); setUser(next);
    try { localStorage.setItem('moment.session.v1', JSON.stringify(next)); } catch { setStorageError(true); }
  };
  const setServerSession = (next: DemoUser, workspace?: ServerWorkspace, error = '') => {
    replaceSaveQueue(workspace ? createWorkspaceSaveQueue(workspace) : null);
    disconnectVideos(); replaceProjects(workspace?.projects ?? []); setUser(next); setAuthError(error);
    setStorageError(false); setStorageNotice(undefined); setSyncStatus(workspace ? 'saved' : 'idle'); setSyncError('');
    try { localStorage.removeItem('moment.session.v1'); } catch { /* Server sessions do not depend on browser storage. */ }
  };
  const adoptServer = (next: DemoUser, workspace: ServerWorkspace) => {
    if (workspace.ownerId !== next.id) throw new ApiError(409, 'WORKSPACE_ACCOUNT_CHANGED', '로그인한 계정이 바뀌었어요. 작업공간을 다시 불러와 주세요.');
    const projects = workspace.projects.map(project => {
      const normalized = normalizeProject(project);
      if (!normalized) throw new Error('서버 프로젝트 형식을 확인하지 못했어요.');
      return normalized;
    });
    setServerSession(next, { ...workspace, projects });
  };
  const loadServerSession = async (next: DemoUser, active = () => true) => {
    const revision = sessionRevision.current;
    const isCurrent = () => active() && revision === sessionRevision.current && sessionOperation.current !== 'logout';
    try {
      const workspace = await workspaceApi.load();
      if (isCurrent()) adoptServer(next, workspace);
    } catch (error) {
      if (isCurrent()) {
        const message = error instanceof Error && error.message ? error.message : '작업공간을 불러오지 못했어요.';
        setServerSession(next, undefined, message);
      }
    }
  };
  useEffect(() => {
    if (!SERVER_AUTH) return;
    let cancelled = false;
    (async () => {
      try { const result = await authApi.me(); if (!cancelled) await loadServerSession(result.user, () => !cancelled); }
      catch (error) { if (!cancelled && !(error instanceof ApiError && error.status === 401)) setAuthError(error instanceof Error ? error.message : '서버 연결을 확인해 주세요.'); }
      finally { if (!cancelled) setAuthLoading(false); }
    })();
    return () => { cancelled = true; };
  }, []);
  /**
   * 저장할 변경이 없을 때만 서버의 최신 작업공간을 조용히 반영한다(다른 창·기기의 변경).
   * 불러오는 사이 이 창에서 편집이 생기면 반영하지 않고 다음 기회에 다시 시도한다.
   */
  const refreshQuietly = async () => {
    const queue = saveQueue.current; const owner = user;
    if (!SERVER_AUTH || !owner || owner.guest || !queue || sessionOperation.current || queue.isBlocked() || queue.needsSave(currentProjects.current)) return;
    const before = currentProjects.current; const revision = sessionRevision.current;
    try {
      const workspace = await workspaceApi.load();
      if (revision !== sessionRevision.current || saveQueue.current !== queue || sessionOperation.current || currentProjects.current !== before || workspace.ownerId !== owner.id) return;
      const projects = workspace.projects.map(project => normalizeProject(project));
      if (projects.some(project => !project)) return;
      if (!queue.rebase({ ...workspace, projects: projects as Project[] })) return;
      if (JSON.stringify(projects) !== JSON.stringify(before)) replaceProjects(projects as Project[]);
      setSyncStatus('saved');
    } catch { /* 연결이 돌아오면 다음 포커스·저장 때 다시 확인한다. */ }
  };
  const saveWorkspace = async (queue: SaveQueue, payload: Project[]) => {
    try {
      const saved = await queue.enqueue(payload);
      if (!saved || saveQueue.current !== queue) return false;
      if (!queue.needsSave(currentProjects.current)) setSyncStatus('saved');
      setSyncError('');
      if (queue.isStale()) void refreshQuietly();
      return true;
    } catch (error) {
      if (saveQueue.current === queue) {
        setSyncStatus(error instanceof ApiError && error.status === 409 ? 'conflict' : 'error');
        setSyncError(error instanceof Error ? error.message : '서버에 저장하지 못했어요.');
      }
      throw error;
    }
  };
  const reloadWorkspace = async () => {
    if (!SERVER_AUTH || !user || user.guest) return;
    if (sessionOperation.current) throw new Error('작업공간 상태가 바뀌는 중이에요.');
    const revision = sessionRevision.current;
    sessionOperation.current = 'reload';
    try {
      await saveQueue.current?.wait();
      const [me, workspace] = await Promise.all([authApi.me(), workspaceApi.load()]);
      if (revision === sessionRevision.current) adoptServer(me.user, workspace);
    } finally {
      sessionOperation.current = null;
      setSaveAttempt(value => value + 1);
    }
  };
  const logout: Workspace['logout'] = async ({ discardUnsaved = false } = {}) => {
    if (sessionOperation.current === 'logout') throw new Error('로그아웃 중이에요.');
    if (sessionOperation.current === 'reload') throw new Error('작업공간을 불러오는 중이에요.');
    if (sessionOperation.current === 'upload') throw new Error('원본 영상을 서버에 올리는 중이에요.');
    sessionOperation.current = 'logout';
    try {
      if (SERVER_AUTH && user && !user.guest) {
        const queue = saveQueue.current;
        if (queue) {
          if (discardUnsaved) {
            if (!queue.isBlocked()) throw new Error('저장 상태가 바뀌었어요. 다시 로그아웃해 주세요.');
            await queue.wait();
          } else {
            await saveWorkspace(queue, currentProjects.current);
            if (queue.needsSave(currentProjects.current)) throw new Error('저장할 변경이 생겼어요. 저장한 뒤 다시 로그아웃해 주세요.');
          }
        }
        try { await authApi.logout(user.id); }
        catch (error) {
          if (!(error instanceof ApiError && error.status === 409 && error.code === 'WORKSPACE_ACCOUNT_CHANGED')) throw error;
        }
      }
      replaceSaveQueue(null); disconnectVideos(); setUser(null); replaceProjects([]);
      setAuthError(''); setSyncStatus('idle'); setSyncError('');
      try { localStorage.removeItem('moment.session.v1'); } catch { setStorageError(true); }
    } catch (error) {
      setSaveAttempt(value => value + 1);
      throw error;
    } finally {
      sessionOperation.current = null;
    }
  };
  useLayoutEffect(() => {
    document.documentElement.dataset.theme = theme;
    try { localStorage.setItem('moment.theme.v1', JSON.stringify(theme)); } catch { setStorageError(true); }
  }, [theme]);
  useEffect(() => {
    if (!user) return;
    if (SERVER_AUTH && !user.guest) {
      const queue = saveQueue.current;
      if (!queue || sessionOperation.current || queue.isBlocked()) return;
      if (!queue.needsSave(projects)) { setSyncStatus('saved'); return; }
      setSyncStatus('saving');
      const timer = window.setTimeout(() => {
        if (!sessionOperation.current && saveQueue.current === queue) void saveWorkspace(queue, projects).catch(() => {});
      }, 500);
      return () => window.clearTimeout(timer);
    }
    if (!saveAllowed.current) { setStorageError(true); return; }
    try { localStorage.setItem(`moment.projects.${user.id}.v1`, JSON.stringify(projects)); setStorageError(false); } catch { setStorageError(true); }
  }, [projects, user, saveAttempt]);
  useEffect(() => {
    if (!SERVER_AUTH || !user || user.guest) return;
    // 다른 창·기기에서 바꾼 내용은 이 창으로 돌아올 때 반영한다.
    const refresh = () => { if (document.visibilityState === 'visible') void refreshQuietly(); };
    window.addEventListener('focus', refresh); document.addEventListener('visibilitychange', refresh);
    return () => { window.removeEventListener('focus', refresh); document.removeEventListener('visibilitychange', refresh); };
  }, [user]);
  useEffect(() => {
    const guard = (event: BeforeUnloadEvent) => {
      if (sessionOperation.current === 'upload' || saveQueue.current?.needsSave(currentProjects.current)) { event.preventDefault(); event.returnValue = ''; }
    };
    window.addEventListener('beforeunload', guard); return () => window.removeEventListener('beforeunload', guard);
  }, []);
  const processing = projects.some(p => p.status === 'processing');
  useEffect(() => {
    if (!processing) return;
    const timer = window.setInterval(() => {
      if (!canEdit()) return;
      replaceProjects(currentProjects.current.map(p => {
        if (p.status !== 'processing') return p;
        const progress = Math.min(100, Math.floor((Date.now() - (p.startedAt ?? Date.now())) / 160));
        return { ...p, progress, status: progress === 100 ? 'ready' : 'processing' };
      }));
    }, 400);
    return () => window.clearInterval(timer);
  }, [processing, renderSession]);
  useEffect(() => { const ownedUrls = urls.current; return () => { ownedUrls.forEach(url => URL.revokeObjectURL(url)); ownedUrls.clear(); }; }, []);
  const attachVideo = (id: string, file: File) => {
    const url = URL.createObjectURL(file);
    const old = urls.current.get(id); if (old) URL.revokeObjectURL(old);
    urls.current.set(id, url); setVideos(v => ({ ...v, [id]: url }));
  };
  const replaceVideoSource: Workspace['replaceVideoSource'] = (id, file, duration) => {
    if (!canEdit()) return false;
    const current = currentProjects.current;
    const project = current.find(item => item.id === id);
    if (!project || project.source === 'sample' || project.sourceUploaded) return false;
    const replacement = patchProject(project, { duration, sourceName: file.name, source: 'file', fileSize: file.size, sourceUrl: undefined, sportsSampleId: undefined, sceneSelection: undefined });
    const next = current.map(item => item.id === id ? replacement : item);
    const error = limitError(next);
    if (error) { notify('원본을 연결할 수 없어요', error, 'error'); return false; }
    attachVideo(id, file);
    replaceProjects(next);
    return true;
  };
  const login: Workspace['login'] = async (username, password) => {
    if (SERVER_AUTH) { const result = await authApi.login(username, password); return loadServerSession(result.user); }
    const normalized = normalizeUsername(username);
    if (normalized === DEMO_USERNAME && password === 'moment2026') {
      switchUser({ id: 'demo', name: '권준한', email: DEMO_EMAIL, username: DEMO_USERNAME, guest: false });
      return;
    }
    const account = normalized ? read<DemoAccount[]>(DEMO_ACCOUNTS_KEY, []).find(item => item.username === normalized) : undefined;
    if (!account || await passwordDigest(password, account.salt) !== account.passwordHash) throw new Error('아이디 또는 비밀번호를 확인해 주세요.');
    switchUser(demoProfile(account));
  };
  const signup: Workspace['signup'] = async (name, email, username, password) => {
    if (SERVER_AUTH) { const result = await authApi.signup(name, email, username, password); return loadServerSession(result.user); }
    const address = email.trim().toLowerCase();
    const salt = crypto.randomUUID();
    const passwordHash = await passwordDigest(password, salt);
    const accounts = read<DemoAccount[]>(DEMO_ACCOUNTS_KEY, []);
    const normalized = availableDemoUsername(username, accounts);
    if (address === DEMO_EMAIL || accounts.some(account => account.email === address)) {
      throw new ApiError(409, 'EMAIL_EXISTS', '이미 등록된 데모 이메일이에요.');
    }
    const account = { id: crypto.randomUUID(), name: name.trim(), email: address, username: normalized, salt, passwordHash };
    localStorage.setItem(DEMO_ACCOUNTS_KEY, JSON.stringify([...accounts, account]));
    switchUser(demoProfile(account));
  };
  const editProject = (id: string, edit: (project: Project) => Project, options?: Parameters<typeof editProjects>[1]) => editProjects(current => {
    const project = current.find(item => item.id === id);
    if (!project) return current;
    const next = edit(project);
    return next === project ? current : current.map(item => item.id === id ? next : item);
  }, options);
  const updateProject: Workspace['updateProject'] = (id, patch) => editProject(id, project => patchProject(project, patch));
  const createClip: Workspace['createClip'] = (projectId, candidate) => {
    const id = crypto.randomUUID();
    return editProject(projectId, project => addProjectClip(project, id, candidate)) ? id : '';
  };
  const createClips: Workspace['createClips'] = (projectId, candidates) => candidates.length === 0 || editProject(projectId, project => {
    for (const candidate of candidates) project = addProjectClip(project, crypto.randomUUID(), candidate);
    return project;
  });
  const changeSceneSelection = (projectId: string, change: (project: Project) => Project) => {
    try { return editProject(projectId, change); }
    catch (error) { notify('선택 목록을 저장할 수 없어요', error instanceof Error ? error.message : '장면과 원본을 다시 확인해 주세요.', 'error'); return false; }
  };
  const prepareSceneSelection: Workspace['prepareSceneSelection'] = (projectId, candidates, source) =>
    changeSceneSelection(projectId, project => prepareSceneCandidates(project, candidates, source));
  const setSceneSelection: Workspace['setSceneSelection'] = (projectId, clipIds, source) =>
    changeSceneSelection(projectId, project => selectSceneClips(project, clipIds, source));
  const clearSceneSelection: Workspace['clearSceneSelection'] = projectId => changeSceneSelection(projectId, project => {
    const { sceneSelection: _selection, ...rest } = project;
    return normalizeProject({ ...rest, updatedAt: new Date().toISOString() })!;
  });
  const exportScenePlan: Workspace['exportScenePlan'] = (projectId, source) => {
    try {
      if (!canEdit()) throw new Error('계정이나 작업공간이 바뀌었어요. 다시 열어 주세요.');
      const saved = saveQueue.current?.savedProjects(currentProjects.current);
      if (!saved) throw new Error('변경 내용의 서버 저장이 완료된 뒤 다시 시도해 주세요.');
      const project = saved.find(item => item.id === projectId);
      if (!project) throw new Error('저장된 프로젝트를 찾을 수 없어요.');
      return buildSceneAssemblyPlan(project, source);
    } catch (error) {
      notify('합본 계획을 내보낼 수 없어요', error instanceof Error ? error.message : '원본과 저장 상태를 확인해 주세요.', 'error');
      return null;
    }
  };
  const getRenderSnapshot: Workspace['getRenderSnapshot'] = projectId => {
    if (!SERVER_AUTH || !user || user.guest || !canEdit()) return null;
    const saved = saveQueue.current?.savedWorkspace(currentProjects.current);
    if (!saved || saved.ownerId !== user.id) return null;
    const project = saved.projects.find(item => item.id === projectId);
    return project ? { ownerId: saved.ownerId, version: saved.version, project } : null;
  };
  const selectClip: Workspace['selectClip'] = (projectId, clipId) => { editProject(projectId, project => selectProjectClip(project, clipId), { report: false }); };
  const updateClip: Workspace['updateClip'] = (projectId, clipId, patch) => editProject(projectId, project => updateProjectClip(project, clipId, patch));
  const moveClip: Workspace['moveClip'] = (projectId, clipId, direction) => editProject(projectId, project => moveProjectClip(project, clipId, direction));
  const renameClip: Workspace['renameClip'] = (projectId, clipId, title) => editProject(projectId, project => {
    const now = new Date().toISOString();
    const clips = getProjectClips(project).map(clip => clip.id === clipId ? { ...clip, title: title.trim() || clip.title, updatedAt: now } : clip);
    return normalizeProject({ ...project, clips, updatedAt: now })!;
  });
  const duplicateClip: Workspace['duplicateClip'] = (projectId, clipId) => {
    const id = crypto.randomUUID();
    const duplicated = editProject(projectId, project => {
      const clips = getProjectClips(project);
      const original = clips.find(clip => clip.id === clipId);
      if (!original) return project;
      const now = new Date().toISOString();
      const title = original.title.slice(0, CLIP_TITLE_LIMIT - COPY_TITLE_SUFFIX.length) + COPY_TITLE_SUFFIX;
      const copy = { ...original, id, title, edit: { ...original.edit }, createdAt: now, updatedAt: now };
      return normalizeProject({ ...project, clips: [...clips, copy], activeClipId: id, updatedAt: now })!;
    });
    return duplicated ? id : '';
  };
  const deleteClip: Workspace['deleteClip'] = (projectId, clipId) => editProject(projectId, project => {
    const savedIds = project.sceneSelection?.clipIds;
    const remaining = Array.isArray(savedIds) ? savedIds.filter(id => id !== clipId) : null;
    return normalizeProject({ ...project, clips: getProjectClips(project).filter(clip => clip.id !== clipId),
      sceneSelection: remaining === null ? project.sceneSelection : remaining.length ? { ...project.sceneSelection!, clipIds: remaining } : undefined,
      updatedAt: new Date().toISOString() })!;
  }, { removing: true });
  const addProject: Workspace['addProject'] = (project, file) => {
    // Reading video metadata can finish after the originating session has changed.
    if (!canEdit()) throw new Error('작업공간 상태가 바뀌었어요. 다시 시도해 주세요.');
    const current = currentProjects.current;
    if (current.some(item => item.id === project.id)) return;
    const next = [normalizeProject(project)!, ...current];
    const error = limitError(next);
    if (error) throw new Error(error);
    if (file) attachVideo(project.id, file);
    replaceProjects(next);
  };
  const registerProjectFile: Workspace['registerProjectFile'] = async (project, file, externalSignal, onProgress) => {
    externalSignal?.throwIfAborted();
    if (!canEdit()) throw new Error('작업공간 상태가 바뀌었어요. 다시 시도해 주세요.');
    if (!SERVER_AUTH || !user || user.guest) { addProject(project, file); return project; }
    const queue = saveQueue.current;
    if (!queue) throw new Error('작업공간을 다시 불러온 뒤 시도해 주세요.');
    const revision = sessionRevision.current;
    const ownerId = user.id;
    const controller = new AbortController(); registration.current = controller;
    const signal = externalSignal ? AbortSignal.any([controller.signal, externalSignal]) : controller.signal;
    const expectedSource = sourceUploadKey(ownerId, project);
    const current = () => revision === sessionRevision.current && saveQueue.current === queue
      && !currentProjects.current.some(item => item.id === project.id && sourceUploadKey(ownerId, item) !== expectedSource);
    const assertCurrent = () => {
      signal.throwIfAborted();
      if (!current()) throw new ApiError(409, 'WORKSPACE_ACCOUNT_CHANGED', '계정이나 원본이 바뀌었어요. 작업공간을 다시 불러와 주세요.');
    };
    const publish = (value: Project[]) => { replaceProjects(value); setSyncStatus('saved'); setSyncError(''); };
    const persist = async (value: Project) => {
      assertCurrent();
      const existing = currentProjects.current.find(item => item.id === project.id);
      const nextProject = existing ? { ...existing, ...(value.sourceUploaded ? { sourceUploaded: true } : {}) } : normalizeProject(value)!;
      const next = existing ? currentProjects.current.map(item => item.id === project.id ? nextProject : item) : [nextProject, ...currentProjects.current];
      const error = limitError(next); if (error) throw new Error(error);
      setSyncStatus('saving');
      await publishRegisteredProjects(next, value => saveWorkspace(queue, value), publish, current);
      assertCurrent(); return nextProject;
    };
    sessionOperation.current = 'upload';
    try {
      const capabilities = await workspaceApi.uploadCapabilities(signal); assertCurrent();
      if (queue.isBlocked() && syncStatus === 'error') queue.retry();
      if (capabilities.resumableSourceUploads === true) {
        const saved = await registerResumableSource(project, file, { ownerId, signal, isCurrent: current, persist, onProgress });
        assertCurrent(); return saved;
      }
      if (capabilities.sourceUploads !== true) {
        onProgress?.({ phase: 'saving', bytes: 0, total: file.size });
        const saved = await persist(project); assertCurrent(); attachVideo(project.id, file); return saved;
      }
      onProgress?.({ phase: 'uploading', bytes: 0, total: file.size });
      const currentProjectsSnapshot = currentProjects.current;
      if (!await saveWorkspace(queue, currentProjectsSnapshot)) throw new Error('작업공간 상태가 바뀌었어요.');
      assertCurrent();
      const normalized = normalizeProject({ ...project, sourceUploaded: true })!;
      const error = limitError([normalized, ...currentProjectsSnapshot]); if (error) throw new Error(error);
      const saved = await queue.registerFile(currentProjectsSnapshot, project.id, (version, owner) => workspaceApi.registerFile(file, normalized, version, owner, signal));
      await publishRegisteredProjects(saved.projects, async () => true, publish, current);
      assertCurrent(); return saved.project;
    } catch (error) {
      if (saveQueue.current === queue && queue.isBlocked()) {
        setSyncStatus(error instanceof ApiError && error.status === 409 ? 'conflict' : 'error');
        setSyncError(error instanceof Error ? error.message : '서버에 저장하지 못했어요.');
      }
      throw error;
    } finally {
      if (registration.current === controller) { registration.current = null; sessionOperation.current = null; setSaveAttempt(value => value + 1); }
    }
  };
  return <Context.Provider value={{ user, projects, theme, toasts, storageError, storageNotice, authLoading, authError, serverAuth: SERVER_AUTH, syncStatus, syncError, hasUnsavedChanges: !!saveQueue.current?.needsSave(projects),
    prepareSceneSelection, setSceneSelection, clearSceneSelection, exportScenePlan, getRenderSnapshot,
    retrySave: () => { if (!sessionOperation.current) { saveQueue.current?.retry(); setSaveAttempt(value => value + 1); } }, reloadWorkspace,
    enterDemo: () => switchUser({ id: 'guest', name: '크리에이터', email: 'guest@moment.local', guest: true }),
    login, signup, logout, updateProject, videos, replaceVideoSource, createClip, createClips, selectClip, updateClip, renameClip, moveClip, duplicateClip, deleteClip,
    addProject, registerProjectFile,
    deleteProject: id => {
      const removed = editProjects(current => current.some(project => project.id === id) ? current.filter(project => project.id !== id) : current, { removing: true });
      if (!removed) return false;
      const url = urls.current.get(id);
      if (url) URL.revokeObjectURL(url);
      urls.current.delete(id);
      setVideos(v => { const next = { ...v }; delete next[id]; return next; });
      return true;
    },
    toggleTheme: () => setTheme(t => t === 'light' ? 'dark' : 'light'), notify, dismissToast: id => setToasts(old => old.filter(t => t.id !== id)),
  }}>{children}</Context.Provider>;
}
export function useWorkspace() { const value = useContext(Context); if (!value) throw new Error('WorkspaceProvider is required'); return value; }
