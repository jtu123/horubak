import { ApiError, workspaceApi } from '../services/api';
import type { ServerWorkspace, WorkspaceChanges } from '../services/api';
import type { Project } from '../types';
import { normalizeProject } from '../workspace-model';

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

export type SaveQueue = ReturnType<typeof createWorkspaceSaveQueue>;
