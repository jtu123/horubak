import { Check, CircleAlert, Loader2 } from 'lucide-react';
import { Link } from 'react-router-dom';
import { DisabledReason } from './DisabledReason';
import { activeTranscriptionJob } from '../full-transcription-model';
import type { ProjectTranscriptState } from '../services/useProjectTranscript';
import './project-progress.css';

export type ProgressTab = 'source' | 'candidates' | 'clips' | 'jobs';
type StepState = 'done' | 'active' | 'blocked' | 'todo';
interface Action { label: string; onClick?: () => void; href?: string; disabled?: string }
interface Step { key: string; title: string; state: StepState; detail: string; action?: Action }

/** 작업 시작부터 마지막 갱신까지 걸린 시간. 완료된 작업에서는 실제 처리 시간이다. */
export function elapsedLabel(createdAt?: string | null, updatedAt?: string | null) {
  const seconds = (Date.parse(updatedAt ?? '') - Date.parse(createdAt ?? '')) / 1000;
  if (!Number.isFinite(seconds) || seconds < 0) return '';
  if (seconds < 60) return `${Math.max(1, Math.round(seconds))}초`;
  const minutes = Math.floor(seconds / 60), rest = Math.round(seconds % 60);
  return minutes < 60 ? `${minutes}분${rest ? ` ${rest}초` : ''}` : `${Math.floor(minutes / 60)}시간 ${minutes % 60}분`;
}
const clock = (seconds: number) => `${Math.floor(seconds / 60)}:${String(Math.floor(seconds % 60)).padStart(2, '0')}`;

const percent = (done: number, total: number) => total > 0 ? Math.min(100, Math.max(0, Math.round(done / total * 100))) : 0;

/**
 * 프로젝트 제작 흐름(원본 저장 → 전사 → 후보 → 클립 → 출력)을 실제 작업 상태로 보여 준다.
 * 각 단계는 다음에 할 일을 버튼으로 안내하고, 못 하는 경우에는 이유를 글로 표시한다.
 */
export function ProjectProgress({ signedIn, sourceStored, transcript, recommendation, candidateCount, clipCount, editable, output, onGo, onStartTranscript }: {
  signedIn: boolean; sourceStored: boolean; transcript: ProjectTranscriptState;
  recommendation: { state: string | null; configured: boolean | null; reason: string | null; createdAt?: string | null; updatedAt?: string | null };
  candidateCount: number; clipCount: number; editable: boolean;
  output: { ready: boolean; label: string; href: string | null };
  onGo: (tab: ProgressTab) => void; onStartTranscript: () => void;
}) {
  const job = transcript.job;
  const transcriptActive = transcript.analyzing || activeTranscriptionJob(job);
  const transcriptBlocked = !signedIn ? '로그인 후 사용할 수 있습니다.'
    : transcript.configured === false ? '전사 서버가 연결되지 않았습니다. AI 서버 실행 상태를 확인해 주세요.'
      : !transcript.supported ? '최대 4GiB·10시간의 MP4·MOV 원본만 전사할 수 있습니다.'
        : !sourceStored ? '원본 영상이 서버에 저장되지 않았습니다. 원본 탐색에서 원본을 연결해 주세요.' : '';
  const steps: Step[] = [
    transcript.operation === 'upload' || transcript.operation === 'preparing'
      ? { key: 'source', title: '원본 저장·전처리', state: 'active', detail: transcript.operation === 'upload' ? '원본 업로드 중' : '원본 길이·형식 확인 중' }
    : sourceStored
      ? { key: 'source', title: '원본 저장·전처리', state: 'done',
        detail: transcript.source ? `확인 완료 · ${clock(transcript.source.duration)} · ${transcript.source.width}×${transcript.source.height}` : '서버에 보관됨' }
      : { key: 'source', title: '원본 저장·전처리', state: 'blocked', detail: '원본 영상이 서버에 저장되지 않았습니다.',
        action: { label: '원본 연결', onClick: () => onGo('source'), disabled: signedIn ? undefined : '로그인 후 사용할 수 있습니다.' } },
    job?.state === 'completed'
      ? { key: 'transcript', title: '한국어 전사', state: 'done', detail: `발화 ${job.segmentCount}개` + (elapsedLabel(job.createdAt, job.updatedAt) ? ` · 처리 ${elapsedLabel(job.createdAt, job.updatedAt)}` : ''), action: { label: '전사 보기', onClick: () => onGo('source') } }
      : transcriptActive
        ? { key: 'transcript', title: '한국어 전사', state: 'active',
          detail: job && job.duration > 0 ? `진행 중 ${percent(job.processedSeconds, job.duration)}%` : transcript.operation === 'upload' ? '원본 업로드 중' : '시작하는 중',
          action: { label: '진행 보기', onClick: () => onGo('source') } }
        : job && ['failed', 'cancelled', 'interrupted'].includes(job.state)
          ? { key: 'transcript', title: '한국어 전사', state: 'blocked', detail: job.state === 'cancelled' ? '전사가 중단됐어요.' : '전사를 완료하지 못했어요.',
            action: { label: '다시 시도', onClick: () => onGo('source') } }
          : { key: 'transcript', title: '한국어 전사', state: 'todo', detail: transcript.loading ? '확인하는 중' : '자막·맥락 검토에 필요해요.',
            action: { label: '전사 시작', onClick: onStartTranscript, disabled: transcriptBlocked || (transcript.loading ? '전사 상태를 확인하는 중입니다.' : undefined) } },
    candidateCount > 0
      ? { key: 'candidates', title: '추천 후보', state: 'done', detail: `후보 ${candidateCount}개` + (recommendation.state === 'completed' && elapsedLabel(recommendation.createdAt, recommendation.updatedAt) ? ` · 처리 ${elapsedLabel(recommendation.createdAt, recommendation.updatedAt)}` : ''), action: { label: '후보 보기', onClick: () => onGo('candidates') } }
      : recommendation.state && ['queued', 'running', 'cancelling'].includes(recommendation.state)
        ? { key: 'candidates', title: '추천 후보', state: 'active', detail: '후보를 찾는 중', action: { label: '진행 보기', onClick: () => onGo('candidates') } }
        : { key: 'candidates', title: '추천 후보', state: recommendation.state === 'failed' ? 'blocked' : 'todo',
          detail: recommendation.state === 'failed' ? '추천을 완료하지 못했어요.' : '목적을 입력하면 AI가 구간을 찾아요.',
          action: { label: '후보 만들기', onClick: () => onGo('candidates'),
            disabled: !signedIn ? '로그인 후 사용할 수 있습니다.' : recommendation.configured === false ? (recommendation.reason ?? '추천 서버가 연결되지 않았습니다.') : undefined } },
    clipCount > 0
      ? { key: 'clips', title: '클립 편집', state: 'done', detail: `클립 ${clipCount}개`, action: { label: '클립 보기', onClick: () => onGo('clips') } }
      : { key: 'clips', title: '클립 편집', state: 'todo', detail: '후보를 고르거나 직접 구간을 만드세요.',
        action: { label: '클립 만들기', onClick: () => onGo(candidateCount > 0 ? 'candidates' : 'clips'),
          disabled: editable ? undefined : '30초 이상의 원본이 준비된 뒤 클립을 만들 수 있습니다.' } },
    { key: 'output', title: 'MP4 출력', state: 'todo', detail: clipCount === 0 ? '클립을 만든 뒤 출력할 수 있어요.' : output.label,
      action: clipCount > 0 && output.href ? { label: '내보내기', href: output.href, disabled: output.ready ? undefined : output.label } : undefined },
  ];
  return <nav className="project-progress" aria-label="제작 단계">
    <ol>{steps.map((step, index) => <li key={step.key} className={'is-' + step.state} aria-current={step.state === 'active' ? 'step' : undefined}>
      <span className="project-progress-mark" aria-hidden="true">{step.state === 'done' ? <Check size={14} /> : step.state === 'active' ? <Loader2 size={14} className="spin" /> : step.state === 'blocked' ? <CircleAlert size={14} /> : index + 1}</span>
      <span className="project-progress-text"><b>{step.title}</b><small>{step.detail}</small></span>
      {step.action && <ActionButton action={step.action} />}
    </li>)}</ol>
  </nav>;
}

function ActionButton({ action }: { action: Action }) {
  return <span className="project-progress-action">
    {action.href && !action.disabled
      ? <Link className="text-link" to={action.href}>{action.label}</Link>
      : <button type="button" className="text-link" disabled={!!action.disabled} onClick={action.onClick} title={action.disabled}>{action.label}</button>}
    {action.disabled && <DisabledReason>{action.disabled}</DisabledReason>}
  </span>;
}
