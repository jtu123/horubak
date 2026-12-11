import { request } from './api';

export interface ProjectVersion { id: string; versionNumber: number; label: string; createdAt: string }
export interface RenderResult { id: string; clipId: string | null; versionId: string | null; displayName: string; status: 'completed' | 'failed'; errorMessage: string | null; createdAt: string; downloadUrl: string | null }

export const projectHistoryApi = {
  versions: (projectId: string, signal?: AbortSignal) => request<{ versions: ProjectVersion[] }>(`/api/projects/${encodeURIComponent(projectId)}/versions`, { signal }),
  saveVersion: (projectId: string, version: number, label?: string, signal?: AbortSignal) => request<{ version: ProjectVersion }>(`/api/projects/${encodeURIComponent(projectId)}/versions`, { method: 'POST', body: JSON.stringify({ version, label }), signal }),
  restore: (projectId: string, versionId: string, version: number, signal?: AbortSignal) => request<{ project: unknown }>(`/api/projects/${encodeURIComponent(projectId)}/versions/${encodeURIComponent(versionId)}/restore`, { method: 'POST', body: JSON.stringify({ version }), signal }),
  results: (projectId: string, signal?: AbortSignal) => request<{ results: RenderResult[] }>(`/api/projects/${encodeURIComponent(projectId)}/render-results`, { signal }),
};
