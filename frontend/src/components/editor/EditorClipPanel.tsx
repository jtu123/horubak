import { Link } from 'react-router-dom';
import { ArrowRight, Check, ChevronDown, Info, Plus, ScanLine, Search } from 'lucide-react';
import { getProjectEvidence } from '../../data';
import { formatTime } from '../../lib';
import type { useProjectTranscript } from '../../services/useProjectTranscript';
import type { Clip, Project } from '../../types';
import { PillTabs } from '../lucian/PillTabs';
import { TranscriptAnalysis } from '../TranscriptAnalysis';

export type EditorLeftTab = 'clips' | 'source';

/** 편집 화면 왼쪽: "내 클립"(저장한 클립 바꾸기) / "전사·근거"(원본 발화 목록, 누르면 그 시점으로 이동). */
export function EditorClipPanel({ project, clip, clips, tab, onTab, transcriptState, canAnalyze, ownerId, videoUrl, sample,
  query, onQuery, time, onSeek, onSwitchClip, onSourceReady }: {
  project: Project;
  clip: Clip;
  clips: Clip[];
  tab: EditorLeftTab;
  onTab: (value: EditorLeftTab) => void;
  transcriptState: ReturnType<typeof useProjectTranscript>;
  canAnalyze: boolean;
  ownerId?: string;
  videoUrl?: string;
  sample: boolean;
  query: string;
  onQuery: (value: string) => void;
  time: number;
  onSeek: (start: number) => void;
  onSwitchClip: (clipId: string) => void;
  onSourceReady: (uploadId: string) => void;
}) {
  const transcript = transcriptState.items;
  const evidence = getProjectEvidence(project);
  const needle = query.trim().toLocaleLowerCase('ko-KR');
  const visibleTranscript = transcript.filter(item => item.text.toLocaleLowerCase('ko-KR').includes(needle));
  const current = (item: { start: number; end: number }) => time >= item.start && time < item.end ? ' is-current' : '';

  return <aside className="candidate-panel editor-panel v3-editor-explorer">
    <PillTabs label="편집 탐색" value={tab} onChange={onTab} options={[{ value: 'clips', label: '내 클립' }, { value: 'source', label: '전사·근거' }]} />
    {tab === 'clips' ? <>
      <div className="panel-subheading"><span>저장한 클립</span><b>{clips.length}</b></div>
      <div className="v3-editor-clips">
        {clips.map((item, index) => <button key={item.id} className={'v3-editor-clip' + (item.id === clip.id ? ' selected' : '')}
          aria-pressed={item.id === clip.id} onClick={() => onSwitchClip(item.id)}>
          <span className="v3-editor-clip-index">{String(index + 1).padStart(2, '0')}</span>
          <span><b>{item.title}</b><small>{formatTime(item.edit.start)} — {formatTime(item.edit.end)}</small></span>
          {item.id === clip.id && <Check size={14} />}
        </button>)}
      </div>
      <Link className="v3-explorer-link" to={'/projects/' + project.id + '?tab=candidates'}><Plus size={14} />다른 후보에서 클립 만들기<ArrowRight size={14} /></Link>
    </> : <>
      <div className="panel-subheading"><span>{transcript.length ? '발화 근거' : '장면·이벤트 근거'}</span><b>{transcript.length || evidence.length}</b></div>
      <details className="reference-transcript-analysis" open={!transcriptState.job || transcriptState.analyzing || !!transcriptState.error || !!transcriptState.job?.error}>
        <summary>{transcriptState.job?.state === 'completed' ? '전체 한국어 전사 완료' : '전체 영상 한국어 전사'}<ChevronDown size={13} /></summary>
        <TranscriptAnalysis project={project} videoUrl={videoUrl} enabled={canAnalyze} ownerId={ownerId} transcript={transcriptState} onSourceReady={onSourceReady} />
      </details>
      <div className="opus-transcript-search">
        <Search size={14} />
        <input type="search" aria-label="현재 전사 페이지 검색" placeholder="현재 페이지 검색" value={query} onChange={event => onQuery(event.target.value)} />
      </div>
      <div className="v3-editor-evidence">
        {transcript.length ? <>
          {visibleTranscript.map(item => <button key={item.id} className={'v3-evidence-row' + current(item)} onClick={() => onSeek(item.start)}>
            <span>{formatTime(item.start)}<b>{item.speaker}</b></span><p>{item.text}</p>
          </button>)}
          {!visibleTranscript.length && <p className="opus-transcript-no-results" role="status">일치하는 발화가 없어요.</p>}
        </> : evidence.length
          ? evidence.map(item => <button key={item.id} className={'v3-evidence-row' + current(item)} onClick={() => onSeek(item.start)}>
            <span>{formatTime(item.start)}<b>{item.kind === 'sound' ? '소리' : '장면'}</b></span><h3>{item.title}</h3><p>{item.description}</p>
          </button>)
          : <div className="v3-evidence-empty">
            <ScanLine size={26} />
            <h3>{transcriptState.loading || transcriptState.windowLoading ? '전사 불러오는 중…' : transcriptState.job ? '다른 전사 구간도 확인할 수 있어요' : '저장된 전사가 없어요'}</h3>
            <p>{transcriptState.job ? '위의 전사 구간 이동에서 확인할 위치를 선택하세요.' : '한국어 전사를 시작하거나 원본에서 직접 구간을 지정하세요.'}</p>
          </div>}
      </div>
      {sample && !transcript.length && <div className="v3-inline-note"><Info size={13} />음성 없는 영상의 샘플입니다.</div>}
    </>}
  </aside>;
}
