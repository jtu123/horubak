import { FileText, Film, Info } from 'lucide-react';
import { getProjectEvidence } from '../../data';
import { formatTime } from '../../lib';
import type { getSportsSample } from '../../sports-samples';
import type { RecommendationInput } from '../../services/recommendations';
import type { useProjectTranscript } from '../../services/useProjectTranscript';
import type { useRecommendations } from '../../services/useRecommendations';
import type { EditState, Project } from '../../types';
import { SourceEventSearch } from '../SourceEventSearch';
import { TranscriptAnalysis } from '../TranscriptAnalysis';
import { SourceReconnect, VideoPreview } from '../VideoPreview';

/**
 * "원본 탐색" 탭: 원본 장면 검색, 원본 미리보기, 전사·장면 근거 목록.
 * 재생 위치(time)와 재생 여부(playing)는 후보 미리보기 창과 함께 쓰므로 ProjectHub가 갖는다.
 */
export function SourceTab({ project, sample, match, canAnalyze, ownerId, videoUrl, recommendations, transcriptState, sourceEdit,
  time, playing, onTime, onPlaying, sourceVersion, onSeek, onSourceReady, onInput, onResults }: {
  project: Project;
  sample: boolean;
  match: ReturnType<typeof getSportsSample>;
  canAnalyze: boolean;
  ownerId?: string;
  videoUrl?: string;
  recommendations: ReturnType<typeof useRecommendations>;
  transcriptState: ReturnType<typeof useProjectTranscript>;
  sourceEdit: EditState;
  time: number;
  playing: boolean;
  onTime: (value: number) => void;
  onPlaying: (value: boolean) => void;
  sourceVersion?: string;
  /** 근거 줄을 눌렀을 때: 그 시점으로 이동하고 재생을 멈춘다. */
  onSeek: (start: number) => void;
  onSourceReady: (uploadId: string) => void;
  onInput: (input: RecommendationInput) => void;
  onResults: () => void;
}) {
  const transcript = transcriptState.items;
  const evidence = getProjectEvidence(project);
  const sourceLabel = match ? '경기 샘플 영상' : sample ? '샘플 이미지' : project.sourceUploaded ? '서버 원본' : project.source === 'url' ? '등록된 URL' : '로컬 원본';

  return <>
    <SourceEventSearch project={project} enabled={canAnalyze} state={recommendations} onSourceReady={onSourceReady} onInput={onInput} onResults={onResults} />
    <div className="v3-source-layout">
      <section className="v3-source-player">
        <div className="v3-panel-caption"><Film size={16} /><h2>원본 미리보기</h2><span>{sourceLabel}</span></div>
        <VideoPreview project={project} edit={sourceEdit} time={time} playing={playing} onTime={onTime} onPlaying={onPlaying} sourceVersion={sourceVersion} />
        <SourceReconnect project={project} />
      </section>
      <section className="v3-source-evidence">
        <TranscriptAnalysis project={project} videoUrl={videoUrl} enabled={canAnalyze} ownerId={ownerId} transcript={transcriptState} onSourceReady={onSourceReady} />
        <div className="v3-panel-caption"><h2>{transcript.length ? '원본 발화' : '장면·이벤트'}</h2><span>{transcript.length || evidence.length}개 근거</span></div>
        {transcript.length
          ? transcript.map(item => <button key={item.id} className="v3-evidence-row" onClick={() => onSeek(item.start)}>
            <span>{formatTime(item.start)}<b>{item.speaker}</b></span><p>{item.text}</p>
          </button>)
          : evidence.length
            ? evidence.map(item => <button key={item.id} className="v3-evidence-row" onClick={() => onSeek(item.start)}>
              <span>{formatTime(item.start)}<b>{item.kind === 'sound' ? '소리' : '장면'}</b></span><h3>{item.title}</h3><p>{item.description}</p>
            </button>)
            : <div className="v3-evidence-empty">
              <FileText size={28} />
              <h3>{transcriptState.loading || transcriptState.windowLoading ? '전사 불러오는 중…' : transcriptState.job ? '다른 전사 구간도 확인할 수 있어요' : '저장된 전사가 없어요'}</h3>
              <p>{transcriptState.job ? '위의 전사 구간 이동에서 확인할 위치를 선택하세요.' : '한국어 전사를 시작하거나 원본에서 직접 구간을 지정하세요.'}</p>
            </div>}
        {sample && !transcript.length && <div className="v3-inline-note"><Info size={14} />{match ? '표시 시간은 샘플 영상 기준입니다.' : '음성 없는 영상의 장면 근거 예시입니다.'}</div>}
      </section>
    </div>
  </>;
}
