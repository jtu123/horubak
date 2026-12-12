/** Legacy presets remain readable; new video projects use the general profile. */
export type Genre = 'lecture' | 'speech' | 'podcast' | 'general';
export type ContentSignal = 'speech' | 'visual' | 'music' | 'screen';
export type AspectRatio = '9:16' | '1:1' | '16:9' | '4:5';
export interface ContentProfile { purpose: string; focus?: string; signals: ContentSignal[] }
export type ProjectStatus = 'ready' | 'processing' | 'completed' | 'cancelled' | 'failed';
export interface TranscriptWord { startSeconds: number; endSeconds: number; text: string }
export interface Utterance { id: string; start: number; end: number; text: string; speaker: string; words?: TranscriptWord[] }
export interface RecommendationEvidence { id: string; kind: 'speech' | 'scene' | 'sound' | 'track'; start: number; end: number; description: string }
export interface RecommendationRef {
  jobId: string; resultVersion: number; candidateId: string; inputHash: string; sourceUploadId: string; sourceSha256: string;
  transcript?: { jobId: string; sourceSha256: string } | null;
}
export interface CandidateAssessment {
  candidateId: string; status: 'evaluated' | 'unevaluated'; score: number | null; rank: number | null;
  ratings: { purpose: number; evidence: number; clarity: number } | null; reason: string; evidenceIds: string[];
}
export interface Candidate {
  id: string;
  title: string;
  summary: string;
  start: number;
  end: number;
  reason: string;
  evidenceIds: string[];
  score?: number | null;
  evidenceKind?: 'speech' | 'scene' | 'sound';
  evidence?: RecommendationEvidence[];
  warnings?: string[];
  recommendationRef?: RecommendationRef;
  assessment?: CandidateAssessment;
  warning?: { title: string; description: string; evidence: string; correctedStart: number; correctedEnd: number };
}
export interface VisualEvidence { id: string; start: number; end: number; title: string; description: string; kind: 'scene' | 'sound' }
export interface SceneSelectionSource {
  uploadId: string; generation: string; checksum: string; size: number; duration: number;
}
export interface SceneSelection {
  schemaVersion: 1; source: SceneSelectionSource; clipIds: string[];
}
export type SubtitlePosition = 'top' | 'center' | 'bottom';
/** 맥락 보정을 적용한 근거: 이유와 보정 전후 원본 시간(초), 적용 시각. */
export interface ContextCorrection {
  source: 'ai' | 'sample'; reason: string;
  beforeStart: number; beforeEnd: number; afterStart: number; afterEnd: number; appliedAt: string;
}

export interface EditState {
  candidateId: string;
  start: number;
  end: number;

  // 자막
  subtitle: string;
  subtitleSize: number;
  subtitleColor: string;
  subtitleVisible: boolean;

  // SFR-011 자막 강조
  subtitleHighlightKeywords: string[];
  subtitleHighlightColor: string;
  subtitleBold: boolean;
  subtitleWordHighlight?: boolean;

  // SFR-012 자막 스타일
  subtitlePosition: SubtitlePosition;

  // 화면 구도
  autoCrop?: { version: 1; jobId: string };
  cropX: number;
  cropY: number;
  scale: number;
  contextApplied: boolean;
  contextCorrection?: ContextCorrection;
  layout: 'speaker' | 'material' | 'split' | 'full';
  informationAnalysisId?: string;
  aspectRatio?: AspectRatio;
  showSafeArea?: boolean;
}
export interface Project {
  id: string;
  title: string;
  genre: Genre;
  status: ProjectStatus;
  duration: number;
  createdAt: string;
  updatedAt: string;
  favorite: boolean;
  source: 'sample' | 'file' | 'url';
  sourceName: string;
  sportsSampleId?: string;
  sourceUrl?: string;
  sourceUploaded?: boolean;
  fileSize?: number;
  startedAt?: number;
  progress: number;
  edit?: EditState;
  schemaVersion?: 3;
  legacyGenre?: string;
  contentProfile?: ContentProfile;
  clips?: Clip[];
  activeClipId?: string;
  dismissedCandidateIds?: string[];
  sceneSelection?: SceneSelection;
}
export interface WorkspaceRenderSnapshot { ownerId: string; version: number; project: Project }
export interface Clip {
  id: string; title: string; edit: EditState; createdAt: string; updatedAt: string;
  recommendationRef?: RecommendationRef;
  recommendationCandidate?: Omit<Candidate, 'recommendationRef'>;
}
export interface DemoUser { id: string; name: string; email: string; username?: string; guest: boolean; role?: 'user' | 'admin' }
export interface DemoAccount { id: string; name: string; email: string; username?: string; salt: string; passwordHash: string }
export interface ToastMessage { id: number; title: string; description?: string; kind: 'success' | 'error' | 'info' }
export const GENRES: Record<Genre, string> = { lecture: '강의', speech: '연설', podcast: '팟캐스트', general: '영상' };
