import { ApiError } from './api';
import { fullTrackingApi, uploadResumable } from './full-tracking';
import { sourceUploadKey, withSourceUpload } from './source-upload';
import { sameStoredSource } from '../full-tracking-model';
import type { FullSource } from '../full-tracking-model';
import type { Project } from '../types';

export interface RegistrationProgress { phase: 'saving' | 'uploading' | 'verifying'; bytes: number; total: number }
interface RegistrationOptions {
  ownerId: string; signal: AbortSignal; isCurrent: () => boolean;
  persist: (project: Project) => Promise<Project>;
  onProgress?: (progress: RegistrationProgress) => void;
}

/** Registration stores an original; analysis jobs are deliberately outside this transaction. */
export async function registerResumableSource(project: Project, file: File, options: RegistrationOptions,
  api: Pick<typeof fullTrackingApi, 'source' | 'init' | 'complete'> = fullTrackingApi, upload = uploadResumable): Promise<Project> {
  const { signal, isCurrent, persist, onProgress } = options;
  const current = () => {
    signal.throwIfAborted();
    if (!isCurrent()) throw new ApiError(409, 'WORKSPACE_ACCOUNT_CHANGED', '계정이나 원본이 바뀌었어요. 작업공간을 다시 불러와 주세요.');
  };
  const matches = (source: FullSource) => {
    if (source.filename.normalize('NFC') !== file.name.normalize('NFC') || source.size !== file.size || Math.abs(source.duration - project.duration) > .5) {
      throw new ApiError(409, 'SOURCE_CHANGED', '등록한 영상과 서버 원본이 달라요. 같은 원본으로 다시 시도해 주세요.');
    }
  };
  current(); onProgress?.({ phase: 'saving', bytes: 0, total: file.size });
  await persist(project); current();
  const original = await withSourceUpload(sourceUploadKey(options.ownerId, project), signal, async () => {
    const existing = await api.source(project.id, signal); current();
    if (existing.source) { matches(existing.source); return existing.source; }
    const session = existing.upload && Date.parse(existing.upload.expiresAt) > Date.now() ? existing.upload : await api.init(project.id, file, signal);
    current(); onProgress?.({ phase: 'uploading', bytes: 0, total: file.size });
    await upload(file, session, signal, bytes => { if (isCurrent() && !signal.aborted) onProgress?.({ phase: 'uploading', bytes, total: file.size }); });
    current(); onProgress?.({ phase: 'verifying', bytes: file.size, total: file.size });
    const source = await api.complete(project.id, session.uploadId, signal); current(); matches(source); return source;
  });
  current(); onProgress?.({ phase: 'verifying', bytes: file.size, total: file.size });
  const verified = await api.source(project.id, signal); current();
  if (!sameStoredSource(original, verified.source)) throw new ApiError(409, 'SOURCE_CHANGED', '서버 원본이 바뀌었어요. 다시 확인해 주세요.');
  const saved = await persist({ ...project, sourceUploaded: true }); current();
  return saved;
}

/** Expose a new registration only after ACK; a cancelled transfer must not erase that ACK. */
export async function publishRegisteredProjects(projects: Project[], save: (projects: Project[]) => Promise<boolean>,
  publish: (projects: Project[]) => void, isCurrent: () => boolean): Promise<void> {
  if (!await save(projects) || !isCurrent()) throw new ApiError(409, 'WORKSPACE_ACCOUNT_CHANGED', '작업공간 상태가 바뀌었어요. 다시 불러와 주세요.');
  publish(projects);
}
