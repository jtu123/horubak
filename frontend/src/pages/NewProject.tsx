import { useState } from 'react';
import type { FormEvent } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import { ArrowLeft, ArrowRight, AudioLines, Check, Clapperboard, Image, Info, Link2, Monitor, Music2, Scissors } from 'lucide-react';
import { UploadZone } from '../components/lucian/UploadZone';
import { PillTabs } from '../components/lucian/PillTabs';
import { useWorkspace } from '../store';
import { createSportsSample, SPORTS_SAMPLES } from '../sports-samples';
import { formatTime, MAX_SOURCE_URL_LENGTH, validateSourceUrl, validateVideo } from '../lib';
import { readVideoDuration, useVideoProbe } from '../video-metadata';
import type { ContentSignal, Project } from '../types';

const SIGNALS: Array<{ key: ContentSignal; label: string; Icon: typeof Image }> = [
  { key: 'visual', label: '장면·행동', Icon: Image }, { key: 'speech', label: '발화·대화', Icon: AudioLines },
  { key: 'music', label: '음악·소리', Icon: Music2 }, { key: 'screen', label: '화면·자료', Icon: Monitor },
];
const titleFromFile = (file?: File) => file?.name.replace(/\.[^.]+$/, '').slice(0, 80) ?? '';
const RECIPES = [
  { key: 'highlight', purpose: '하이라이트', label: '하이라이트 클립', description: '남기고 싶은 순간을 짧은 클립으로', Icon: Clapperboard },
  { key: 'summary', purpose: '짧은 요약', label: '핵심 요약', description: '긴 이야기에서 중요한 내용만', Icon: AudioLines },
  { key: 'manual', purpose: '직접 편집', label: '직접 편집', description: '원하는 구간과 구도를 직접 지정', Icon: Scissors },
];

export function NewProject() {
  const { addProject, notify, registerProjectFile } = useWorkspace();
  const navigate = useNavigate();
  const [params] = useSearchParams();
  const [method, setMethod] = useState<'file' | 'url' | 'sample'>(params.get('method') === 'url' ? 'url' : 'file');
  const [file, setFile] = useState<File>();
  const [url, setUrl] = useState('');
  const [title, setTitle] = useState('');
  const [sampleMatch, setSampleMatch] = useState(SPORTS_SAMPLES[0]);
  const [sampleTitle, setSampleTitle] = useState<string>();
  const [purpose, setPurpose] = useState(RECIPES.find(recipe => recipe.key === params.get('purpose'))?.purpose ?? '하이라이트');
  const [focus, setFocus] = useState('');
  const [signals, setSignals] = useState<ContentSignal[]>([]);
  const [error, setError] = useState('');
  const [phase, setPhase] = useState<'idle' | 'probing' | 'registering'>('idle');
  const probe = useVideoProbe();
  const busy = phase !== 'idle';
  const registering = phase === 'registering';
  const projectTitle = method === 'sample' ? sampleTitle ?? sampleMatch.title : title;

  const cancelProbe = () => { probe.cancel(); setPhase('idle'); };
  const changeFile = (next?: File) => {
    setFile(next);
    setTitle(current => !current.trim() || current === titleFromFile(file) ? titleFromFile(next) : current);
  };
  const selectFile = (next: File) => {
    cancelProbe();
    const invalid = validateVideo(next);
    setError(invalid ?? '');
    changeFile(invalid ? undefined : next);
  };
  const chooseMethod = (next: 'file' | 'url' | 'sample') => { cancelProbe(); setMethod(next); setError(''); };
  async function submit(event: FormEvent) {
    event.preventDefault();
    if (busy) return;
    if (method === 'file' && !file) { setError('원본 영상을 선택해 주세요.'); return; }
    if (method === 'url') { const invalid = validateSourceUrl(url); if (invalid) { setError(invalid); return; } }
    if (!projectTitle.trim()) { setError('프로젝트 이름을 입력해 주세요.'); return; }
    const signal = probe.start();
    setPhase('probing');
    setError('');
    try {
      const now = new Date().toISOString();
      const sample = method === 'sample' ? createSportsSample(sampleMatch, now) : undefined;
      const duration = method === 'file' && file ? await readVideoDuration(file, signal) : sample?.duration ?? 0;
      if (signal.aborted) return;
      const project: Project = {
        ...(sample ?? {}),
        id: crypto.randomUUID(), title: projectTitle.trim(), genre: 'general', source: method,
        sourceName: method === 'file' ? file!.name : method === 'url' ? url.trim() : sample!.sourceName,
        sourceUrl: method === 'url' ? url.trim() : undefined,
        fileSize: method === 'file' ? file?.size : undefined,
        clips: undefined, activeClipId: undefined,
        duration, favorite: false, status: 'ready', progress: 100, createdAt: now, updatedAt: now,
        contentProfile: { purpose, focus: focus.trim() || sample?.contentProfile?.focus, signals: signals.length ? signals : sample?.contentProfile?.signals ?? [] },
      };
      let savedProject = project;
      if (method === 'file' && file) {
        setPhase('registering');
        savedProject = await registerProjectFile(project, file, signal);
      } else addProject(project);
      if (signal.aborted) return;
      notify(method === 'sample' ? '샘플 프로젝트를 만들었어요' : '프로젝트를 만들었어요', method === 'sample' ? '미리 준비한 장면 후보를 확인해 보세요.' : savedProject.sourceUploaded ? '원본 파일을 서버에 저장했어요.' : '원본 확인과 수동 클립 편집을 시작할 수 있어요.');
      navigate('/projects/' + encodeURIComponent(savedProject.id));
    } catch (error) {
      if (!signal.aborted) setError(error instanceof Error ? error.message : '프로젝트를 만들지 못했어요. 다시 시도해 주세요.');
    } finally {
      if (!signal.aborted) setPhase('idle');
    }
  }

  return <div className="new-project new-project-v3 opus-registration">
    <Link to="/projects" className="back-link"><ArrowLeft size={15} />프로젝트</Link>
    <div className="page-heading"><div><h1>새 영상 만들기</h1><p>작업을 선택하고 원본을 가져오세요. 최대 4GB·10시간까지 등록할 수 있어요.</p></div></div>
    <div className="opus-recipe-picker" role="group" aria-label="제작 작업 선택">{RECIPES.map(({ key, purpose: recipePurpose, label, description, Icon }) => <button type="button" key={key} className={purpose === recipePurpose ? 'is-selected' : ''} aria-pressed={purpose === recipePurpose} disabled={registering} onClick={() => { cancelProbe(); setPurpose(recipePurpose); }}><Icon size={21} /><span><b>{label}</b><small>{description}</small></span>{purpose === recipePurpose && <Check size={16} />}</button>)}</div>
    <div className="registration-layout">
      <form id="new-project-form" className="registration-card" aria-busy={busy} onSubmit={submit} onChangeCapture={() => { if (phase === 'probing') cancelProbe(); }}>
        <section className="form-section" inert={registering}><div className="form-section-title"><h2>원본 영상</h2><small>MP4 · MOV · 최대 4GB·10시간</small></div>
          <PillTabs label="영상 등록 방식" value={method} onChange={chooseMethod} options={[{ value: 'file', label: '파일 업로드' }, { value: 'url', label: '영상 URL' }, { value: 'sample', label: '샘플' }]} />
          {method === 'file' ? <><UploadZone file={file} onFile={selectFile} onRemove={() => { cancelProbe(); changeFile(undefined); }} /><p className="form-hint"><Info size={13} />서버 업로드가 지원되지 않는 환경에서는 이 창에서만 원본을 재생할 수 있어요.</p></> : method === 'url' ? <div className="url-entry"><label className="field-label" htmlFor="source-url">영상 주소</label><div className="input-with-icon"><Link2 size={17} /><input id="source-url" type="url" placeholder="https://..." maxLength={MAX_SOURCE_URL_LENGTH} value={url} onChange={event => { setUrl(event.target.value); setError(''); }} /></div><p className="form-hint">주소를 저장합니다. 링크에서 원본 가져오기는 아직 지원하지 않아요.</p></div> : <div className="sports-sample-field">
            <img src={sampleMatch.thumbnail} alt="" />
            <div><label className="field-label" htmlFor="sample-match">경기 선택</label>
              <select id="sample-match" className="text-input" value={sampleMatch.id} onChange={event => {
                const match = SPORTS_SAMPLES.find(item => item.id === event.target.value);
                if (match) setSampleMatch(match);
              }}>{SPORTS_SAMPLES.map(match => <option key={match.id} value={match.id}>{match.competition} · {match.title}</option>)}</select>
            </div>
            <p className="form-hint"><Info size={13} />{formatTime(sampleMatch.duration)} · 실제 경기 현장 영상 · 무음</p>
          </div>}
        </section>
        <section className="form-section" inert={registering}><div className="form-section-title"><h2>클립 설정</h2><small>선택 사항</small></div>
          <label className="field-label" htmlFor="clip-focus">남기고 싶은 순간</label><input className="text-input" id="clip-focus" maxLength={160} placeholder="예: 결정적인 플레이, 제품을 소개하는 장면" value={focus} onChange={event => setFocus(event.target.value)} />
          <details className="opus-advanced-settings"><summary>영상 특성·제작 목적</summary>
          <div className="project-purpose-row"><label><span className="field-label">제작 목적</span><select className="text-input" aria-label="제작 목적" value={purpose} onChange={event => setPurpose(event.target.value)}><option>하이라이트</option><option>짧은 요약</option><option>SNS 콘텐츠</option><option>직접 편집</option></select></label></div>
          <fieldset className="content-signals"><legend>영상 특성 <span>여러 개 선택 가능</span></legend><div>{SIGNALS.map(({ key, label, Icon }) => <label key={key} className={signals.includes(key) ? 'selected' : ''}><input type="checkbox" checked={signals.includes(key)} onChange={() => setSignals(current => current.includes(key) ? current.filter(value => value !== key) : [...current, key])} /><Icon size={15} /><span>{label}</span>{signals.includes(key) && <Check size={13} />}</label>)}</div><small>직접 지정한 정보입니다. 자동 장면 추출을 실행하지는 않아요.</small></fieldset>
          </details>
        </section>
        <section className="form-section" inert={registering}><div className="form-section-title"><h2>프로젝트 이름</h2></div><label className="sr-only" htmlFor="project-name">프로젝트 이름</label><input className="text-input" id="project-name" required maxLength={80} placeholder="프로젝트 이름" value={projectTitle} onChange={event => { if (method === 'sample') setSampleTitle(event.target.value); else setTitle(event.target.value); setError(''); }} /></section>
        {error && <p className="field-error" role="alert">{error}</p>}
      </form>
      <aside className="opus-registration-summary" aria-label="프로젝트 설정 요약"><span className="opus-summary-label">제작 설정</span><h2>{RECIPES.find(recipe => recipe.purpose === purpose)?.label ?? purpose}</h2><dl><div><dt>원본</dt><dd>{method === 'sample' ? sampleMatch.title : method === 'file' ? file?.name ?? '파일 선택 전' : url.trim() || '링크 입력 전'}</dd></div><div><dt>프로젝트</dt><dd>{projectTitle.trim() || '이름 입력 전'}</dd></div><div><dt>요청</dt><dd>{focus.trim() || '직접 구간 선택'}</dd></div></dl><div className="opus-summary-note"><Info size={15} /><p>{method === 'sample' ? '준비된 샘플 후보로 편집 흐름을 확인할 수 있어요.' : '프로젝트에서 전사·피사체 추적·목적 기반 추천의 연결 상태를 확인할 수 있어요. MP4 출력은 아직 연결 전입니다.'}</p></div><button className="btn primary full" form="new-project-form" type="submit" disabled={busy}>{registering ? '프로젝트 등록 중…' : busy ? '원본 확인 중…' : '프로젝트 만들기'}<ArrowRight size={16} /></button><Link className="text-link opus-summary-cancel" to="/projects">{registering ? '프로젝트 목록' : '취소'}</Link></aside>
    </div>
  </div>;
}
