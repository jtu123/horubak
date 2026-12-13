import { ArrowRight, MessageSquare, ShieldCheck } from 'lucide-react';
import type { savedClipCandidate } from '../../recommendation-model';
import type { useInformationAnalysis } from '../../services/information';
import type { useNaturalCommand } from '../../services/useNaturalCommand';
import type { useProjectTranscript } from '../../services/useProjectTranscript';
import type { Candidate, Clip, EditState, Project } from '../../types';
import { DisabledReason } from '../DisabledReason';
import { FullInformationPanel } from '../FullInformationPanel';
import { InformationPanel } from '../InformationPanel';

export type AiMode = 'context' | 'command' | 'screen';

/** 편집 화면 오른쪽 "AI 검토" 패널: 맥락 확인 / 말로 편집하기 / 화면 보존(자료 분석). */
export function AiInspector({ mode, onMode, project, clip, edit, sample, selected, canAnalyze, ownerId, transcriptState, rangeIssue, pinnedContextIssue,
  context, natural, onApplyNatural, onConfirmNatural, information, informationSaved, canRenderInformation, commit, onReview, onOpenSource, onSeek, onPause }: {
  mode: AiMode;
  onMode: (value: AiMode) => void;
  project: Project;
  clip: Clip;
  edit: EditState;
  sample: boolean;
  selected: ReturnType<typeof savedClipCandidate>;
  canAnalyze: boolean;
  ownerId?: string;
  transcriptState: ReturnType<typeof useProjectTranscript>;
  rangeIssue?: string | null;
  /** 추천 원본·전사가 바뀌어 맥락 확인을 할 수 없는 이유 */
  pinnedContextIssue: string | null;
  context: { loading: boolean; error: string; onCheck: () => void };
  natural: ReturnType<typeof useNaturalCommand>;
  onApplyNatural: () => void;
  /** 해석된 변경을 사용자가 확인하고 적용할 때 */
  onConfirmNatural: () => void;
  information: ReturnType<typeof useInformationAnalysis>;
  informationSaved: boolean;
  canRenderInformation: boolean;
  commit: (patch: Partial<EditState>) => boolean;
  onReview: (candidate: Candidate) => void;
  onOpenSource: () => void;
  onSeek: (value: number) => void;
  onPause: () => void;
}) {
  const contextBlocked = !canAnalyze || !transcriptState.contextReady || transcriptState.analyzing || context.loading || !!rangeIssue || !!pinnedContextIssue;
  return <>
    <div className="v3-ai-modes" role="group" aria-label="AI 기능">
      <button aria-pressed={mode === 'context'} onClick={() => onMode('context')}>맥락</button>
      <button aria-pressed={mode === 'command'} onClick={() => onMode('command')}>자연어</button>
      <button aria-pressed={mode === 'screen'} onClick={() => onMode('screen')}>화면 보존</button>
    </div>

    {mode === 'context' && <div className="v3-ai-content">
      <ShieldCheck size={26} />
      <h3>{edit.contextApplied ? '보정안을 적용했어요' : '앞뒤 맥락을 확인해요'}</h3>
      {sample ? <>
        <p>{selected?.warning?.description ?? '샘플의 원본 근거를 확인하고 구간을 결정해 주세요.'}</p>
        {selected?.warning && <button className="btn secondary full" onClick={() => onReview(selected)}>보정 전후 비교<ArrowRight size={14} /></button>}
      </> : <>
        <p>클립 앞뒤의 말이 중간에 잘리지 않았는지 확인해요.</p>
        <button type="button" className="btn secondary full" disabled={contextBlocked} onClick={context.onCheck}>
          {context.loading ? '맥락 검토 중…' : '앞뒤 말 잘림 확인'}<ShieldCheck size={14} />
        </button>
        {!canAnalyze ? <DisabledReason>로그인 후 사용할 수 있습니다.</DisabledReason>
          : transcriptState.analyzing ? <DisabledReason>자막을 만드는 중입니다. 끝나면 사용할 수 있습니다.</DisabledReason>
            : !transcriptState.contextReady && <span className="v3-tool-footnote">자막을 만든 뒤 사용할 수 있습니다. [전체 영상] 탭에서 자막을 먼저 만들어 주세요.</span>}
        {rangeIssue && <p className="field-error">{rangeIssue}</p>}
        {pinnedContextIssue && <p className="field-error" role="status">{pinnedContextIssue}</p>}
        {context.error && <p className="field-error" role="alert">{context.error}</p>}
      </>}
      <button className="text-link" onClick={onOpenSource}>원본 근거 열기<ArrowRight size={13} /></button>
    </div>}

    {mode === 'command' && <div className="v3-ai-content" aria-busy={natural.loading}>
      <MessageSquare size={26} />
      <h3>말로 편집하기</h3>
      <p>구간·자막 위치·자막 크기·화면 비율을 한 번에 한 가지씩 요청해 주세요.</p>
      <label className="field-label" htmlFor="natural-command">편집 요청</label>
      <textarea id="natural-command" className="text-input" rows={3} maxLength={500} disabled={natural.loading} value={natural.command}
        onChange={event => natural.setCommand(event.target.value)} placeholder="예: 자막을 위로 옮겨줘" aria-describedby="natural-command-status" />
      <button type="button" className="btn secondary full" disabled={natural.loading || !natural.command.trim()}
        title={!natural.command.trim() ? '편집 요청을 먼저 입력해 주세요.' : undefined} onClick={onApplyNatural}>
        {natural.loading ? '명령 해석 중…' : '명령 해석'}
      </button>
      {natural.pending && <div className="natural-confirm" role="alert">
        <p><b>이렇게 바꿀까요?</b><br />{natural.pending.summary}</p>
        <div className="natural-confirm-actions">
          <button type="button" className="btn primary" onClick={onConfirmNatural}>적용</button>
          <button type="button" className="btn secondary" onClick={natural.dismiss}>취소</button>
        </div>
      </div>}
      <p id="natural-command-status" className="v3-tool-footnote" role="status" aria-live="polite">{natural.message}</p>
    </div>}

    {mode === 'screen' && <>
      <InformationPanel clip={clip} state={information} enabled={canAnalyze && !!transcriptState.source} saved={informationSaved}
        canRender={canRenderInformation} onApply={patch => commit({ ...patch, autoCrop: undefined })} onTime={onSeek} />
      <FullInformationPanel project={project} source={transcriptState.source} enabled={canAnalyze} ownerId={ownerId} initialTime={clip.edit.start} onPause={onPause} />
    </>}
  </>;
}
