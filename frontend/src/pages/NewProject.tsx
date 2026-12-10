import { useEffect, useRef, useState } from 'react';
import type { FormEvent } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import { ArrowLeft, AudioLines, Check, Clapperboard, Image, Info, Link2, Monitor, Music2 } from 'lucide-react';
import { UploadZone } from '../components/lucian/UploadZone';
import { PillTabs } from '../components/lucian/PillTabs';
import { RegistrationSourcePreview } from '../components/RegistrationSourcePreview';
import { useWorkspace } from '../store';
import { createSportsSample, SPORTS_SAMPLES } from '../sports-samples';
import { formatSize, formatTime, MAX_SOURCE_URL_LENGTH, validateSourceUrl, validateVideo } from '../lib';
import { readVideoDuration, useVideoProbe } from '../video-metadata';
import type { RegistrationProgress } from '../services/project-registration';
import type { ContentSignal, Project } from '../types';
import '../styles/registration-redesign.css';

const SIGNALS: Array<{ key: ContentSignal; label: string; Icon: typeof Image }> = [
  { key: 'visual', label: '장면·행동', Icon: Image }, { key: 'speech', label: '발화·대화', Icon: AudioLines },
  { key: 'music', label: '음악·소리', Icon: Music2 }, { key: 'screen', label: '화면·자료', Icon: Monitor },
];
const titleFromFile = (file?: File) => file?.name.replace(/\.[^.]+$/, '').slice(0, 80) ?? '';
const RECIPES = [
  { key: 'highlight', purpose: '하이라이트', label: '하이라이트 클립' },
  { key: 'summary', purpose: '짧은 요약', label: '핵심 요약' },
  { key: 'social', purpose: 'SNS 콘텐츠', label: 'SNS 콘텐츠' },
  { key: 'manual', purpose: '직접 편집', label: '직접 편집' },
];

export function NewProject() {
  const { addProject, notify, registerProjectFile, user } = useWorkspace();
  const navigate = useNavigate();
  const [params] = useSearchParams();
  const [method, setMethod] = useState<'file' | 'url' | 'sample'>(params.get('method') === 'url' ? 'url' : 'file');
  const [file, setFile] = useState<File>();
  const [previewDuration, setPreviewDuration] = useState<number>();
  const replacementInput = useRef<HTMLInputElement>(null);
  const [url, setUrl] = useState('');
  const [title, setTitle] = useState('');
  const [sampleMatch, setSampleMatch] = useState(SPORTS_SAMPLES[0]);
  const [sampleTitle, setSampleTitle] = useState<string>();
  const [purpose, setPurpose] = useState(RECIPES.find(recipe => recipe.key === params.get('purpose'))?.purpose ?? '하이라이트');
  const [focus, setFocus] = useState('');
  const [signals, setSignals] = useState<ContentSignal[]>([]);
  const [error, setError] = useState('');
  const [phase, setPhase] = useState<'idle' | 'probing' | 'registering'>('idle');
  const probe = useVideoProbe(user?.id);
  const draft = useRef<{ project: Project; file: File; ownerId?: string } | null>(null);
  const [draftLocked, setDraftLocked] = useState(false);
  const [uploadProgress, setUploadProgress] = useState<RegistrationProgress | null>(null);
  useEffect(() => { draft.current = null; setDraftLocked(false); setUploadProgress(null); setPhase('idle'); }, [user?.id]);
  const busy = phase !== 'idle';
  const registering = phase === 'registering';
  const projectTitle = method === 'sample' ? sampleTitle ?? sampleMatch.title : title;

  const cancelProbe = () => { probe.cancel(); setPhase('idle'); };
  const cancelRegistration = () => { cancelProbe(); setError('전송을 중단했어요. 같은 파일로 다시 시도하면 이어 올릴 수 있어요. 저장된 프로젝트와 업로드는 유지됩니다.'); };
  const changeFile = (next?: File) => {
    setFile(next);
    setPreviewDuration(undefined);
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
      const duration = draft.current?.project.duration ?? (method === 'file' && file ? await readVideoDuration(file, signal) : sample?.duration ?? 0);
      if (signal.aborted) return;
      const project: Project = draft.current?.project ?? {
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
        if (draft.current && (draft.current.file !== file || draft.current.ownerId !== user?.id)) throw new Error('계정이나 원본이 바뀌었어요. 새 프로젝트에서 다시 시작해 주세요.');
        draft.current = { project, file, ownerId: user?.id }; setDraftLocked(true);
        setPhase('registering');
        savedProject = await registerProjectFile(project, file, signal, progress => { if (!signal.aborted) setUploadProgress(progress); });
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

  const purposeLabel = RECIPES.find(recipe => recipe.purpose === purpose)?.label ?? purpose;
  const sourceDuration = method === 'sample' ? sampleMatch.duration : method === 'file' ? previewDuration : undefined;

  return <div className="new-project new-project-v3 opus-registration registration-redesign">
    <header className="reg-page-heading">
      <Link to="/projects" className="back-link" aria-label="프로젝트로 돌아가기"><ArrowLeft size={20} aria-hidden="true" /></Link>
      <h1 title={method === 'file' ? file?.name : undefined}>{method === 'file' && file ? file.name : '새 영상 만들기'}</h1>
    </header>
    <div className="registration-layout">
      <form id="new-project-form" className="registration-card" aria-busy={busy} onSubmit={submit} onChangeCapture={() => { if (phase === 'probing') cancelProbe(); }}>
        <section className="form-section reg-source-section" inert={registering || draftLocked}><div className="form-section-title"><h2>원본 영상</h2><small>MP4 · MOV · 최대 4GB · 10시간</small></div>
          <PillTabs label="영상 등록 방식" value={method} onChange={chooseMethod} options={[{ value: 'file', label: '파일 업로드' }, { value: 'url', label: '영상 URL' }, { value: 'sample', label: '샘플' }]} />
          {method === 'file' ? <>
            <input ref={replacementInput} type="file" accept=".mp4,.mov,video/mp4,video/quicktime" hidden aria-label="교체할 원본 영상 선택" disabled={registering || draftLocked} onChange={event => { const next = event.target.files?.[0]; if (next) selectFile(next); event.target.value = ''; }} />
            {file ? <div onDragOver={event => { if (event.dataTransfer.types.includes('Files')) event.preventDefault(); }} onDrop={event => { event.preventDefault(); if (registering || draftLocked) return; const next = event.dataTransfer.files[0]; if (next) selectFile(next); }}><RegistrationSourcePreview file={file} disabled={registering || draftLocked} onDurationChange={setPreviewDuration} onRemove={() => { cancelProbe(); changeFile(undefined); }} onReplace={() => replacementInput.current?.click()} /></div> : <UploadZone onFile={selectFile} onRemove={() => { cancelProbe(); changeFile(undefined); }} />}
          </> : method === 'url' ? <div className="url-entry"><label className="field-label" htmlFor="source-url">영상 주소</label><div className="input-with-icon"><Link2 size={17} /><input id="source-url" type="url" placeholder="https://..." maxLength={MAX_SOURCE_URL_LENGTH} value={url} onChange={event => { setUrl(event.target.value); setError(''); }} /></div><p className="form-hint">주소 저장만 지원해요. 링크에서 원본 가져오기는 미지원이에요.</p></div> : <div className="sports-sample-field">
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
        <section className="form-section reg-settings-section" inert={registering || draftLocked}>
          <div className="reg-recipe-select"><Clapperboard size={21} aria-hidden="true" /><label htmlFor="creation-purpose">제작 방식</label><select id="creation-purpose" value={purpose} onChange={event => setPurpose(event.target.value)}>{RECIPES.map(({ key, purpose: recipePurpose, label }) => <option key={key} value={recipePurpose}>{label}</option>)}</select></div>
          <div className="reg-settings-body"><h2>제작 설정</h2>
            <fieldset className="content-signals"><legend>영상 특성 <span>선택 사항</span></legend><div>{SIGNALS.map(({ key, label, Icon }) => <label key={key} className={signals.includes(key) ? 'selected' : ''}><input type="checkbox" checked={signals.includes(key)} onChange={() => setSignals(current => current.includes(key) ? current.filter(value => value !== key) : [...current, key])} /><Icon size={15} aria-hidden="true" /><span>{label}</span>{signals.includes(key) && <Check size={13} aria-hidden="true" />}</label>)}</div></fieldset>
            <label className="field-label reg-focus-label" htmlFor="clip-focus">남기고 싶은 순간 <span>선택 사항</span></label>
            <textarea className="text-input reg-focus" id="clip-focus" maxLength={160} rows={3} placeholder="예: 결정적인 플레이" value={focus} onChange={event => setFocus(event.target.value)} />
            <div className="reg-name-section"><label className="field-label" htmlFor="project-name">프로젝트 이름</label><input className="text-input" id="project-name" required maxLength={80} placeholder="프로젝트 이름" value={projectTitle} onChange={event => { if (method === 'sample') setSampleTitle(event.target.value); else setTitle(event.target.value); setError(''); }} /></div>
          </div>
        </section>
        {uploadProgress && <div role="status" aria-live="polite" className="reg-upload-progress"><p>{registering ? uploadProgress.phase === 'saving' ? '프로젝트를 서버에 저장하고 있어요.' : uploadProgress.phase === 'verifying' ? '서버 원본을 확인하고 있어요.' : '원본 영상을 올리고 있어요.' : '등록한 프로젝트를 유지하고 있어요. 같은 파일로 재시도할 수 있어요.'}</p>{uploadProgress.phase === 'uploading' && <><progress aria-label="원본 업로드" max={uploadProgress.total} value={uploadProgress.bytes} /><span>{Math.floor(uploadProgress.bytes / uploadProgress.total * 100)}%</span></>}</div>}
      </form>
      <aside className="reg-summary" aria-label="프로젝트 설정 요약">
        <h2>요약</h2>
        <dl className="reg-summary-facts"><div><dt>입력 방식</dt><dd>{method === 'file' ? '파일 업로드' : method === 'url' ? '영상 URL' : '샘플 영상'}</dd></div><div><dt>원본 길이</dt><dd>{sourceDuration === undefined ? '—' : formatTime(sourceDuration)}</dd></div>{method === 'file' && file && <div><dt>파일 크기</dt><dd>{formatSize(file.size)}</dd></div>}<div><dt>제작 목적</dt><dd>{purposeLabel}</dd></div></dl>
        {error && <p className="field-error reg-error" role="alert">{error}</p>}
        <button className="btn primary full reg-submit" form="new-project-form" type="submit" disabled={busy}>{registering ? '원본 저장 중…' : busy ? '원본 확인 중…' : draftLocked ? '같은 파일로 재시도' : '프로젝트 만들기'}</button>
        <p className="reg-summary-note">{method === 'sample' ? '샘플은 준비된 후보로 편집을 시작해요.' : <>등록 후 전사·추적·추천은 별도로 실행해요.{method === 'file' && <><br />서버 업로드 미지원 환경에서는 원본이 브라우저에만 연결돼요.</>}</>}</p>
        {busy ? <button type="button" className="text-link reg-cancel" onClick={cancelRegistration}>전송 취소</button> : <Link className="text-link reg-cancel" to="/projects">{draftLocked ? '프로젝트 목록' : '취소'}</Link>}
      </aside>
    </div>
  </div>;
}
