import { Link } from 'react-router-dom';
import { ArrowRight, Film, Layers3, ScanLine } from 'lucide-react';
import type { useProjectTranscript } from '../../services/useProjectTranscript';
import type { Clip, Project } from '../../types';
import { RenderJobList } from '../RenderJobList';

/** "작업·출력" 탭: 클립 편집 정보, 한국어 전사, MP4 출력(진행 중인 출력 목록 포함)의 현재 상태. */
export function JobsTab({ project, sample, clipCount, active, saveLabel, transcriptState, outputReady, outputLabel, renderJobsEnabled, onShowClips, onShowSource }: {
  project: Project;
  sample: boolean;
  clipCount: number;
  active?: Clip;
  saveLabel: string;
  transcriptState: ReturnType<typeof useProjectTranscript>;
  outputReady: boolean;
  outputLabel: string;
  renderJobsEnabled: boolean;
  onShowClips: () => void;
  onShowSource: () => void;
}) {
  const transcriptLabel = sample ? '제작 흐름 확인용 · 실제 AI 분석 결과가 아닙니다.'
    : transcriptState.analyzing ? '원본을 전사하고 있어요.'
      : transcriptState.items.length ? '저장된 발화 ' + (transcriptState.job?.segmentCount ?? transcriptState.windowItems.length) + '개 · 편집에서 맥락 검토 가능'
        : '[전체 영상] 탭에서 자막을 만들어 주세요.';

  return <>
    <div className="v3-section-heading"><div><h2>작업·출력</h2><p>편집 저장과 영상 출력은 별도의 단계입니다.</p></div></div>
    <div className="v3-project-job">
      <div className="v3-job-icon"><Layers3 size={21} /></div>
      <div><h3>클립 편집 정보</h3><p>{clipCount}개 클립 · {saveLabel}</p></div>
      <button className="btn secondary" onClick={onShowClips}>클립 보기<ArrowRight size={14} /></button>
    </div>
    <div className="v3-project-job">
      <div className="v3-job-icon"><ScanLine size={21} /></div>
      <div><h3>{sample ? '샘플 분석 자료' : '한국어 전사'}</h3><p>{transcriptLabel}</p></div>
      {!sample ? <button className="btn secondary" onClick={onShowSource}>전사 보기<ArrowRight size={14} /></button> : <span className="tiny-tag">샘플</span>}
    </div>
    <div className="v3-project-job">
      <div className="v3-job-icon"><Film size={21} /></div>
      <div>
        <h3>MP4 영상 출력</h3>
        {!outputReady && <p role="status">{outputLabel}</p>}
        <RenderJobList projectId={project.id} enabled={renderJobsEnabled} />
      </div>
      {active && <Link className="btn secondary" to={'/projects/' + project.id + '/results?clip=' + encodeURIComponent(active.id)}>내보내기<ArrowRight size={14} /></Link>}
    </div>
  </>;
}
