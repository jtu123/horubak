import { useEffect, useRef, useState } from 'react';
import type { FormEvent } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import { ArrowLeft, Clapperboard, Link2 } from 'lucide-react';
import { UploadZone } from '../components/lucian/UploadZone';
import { PillTabs } from '../components/lucian/PillTabs';
import { RegistrationSourcePreview } from '../components/RegistrationSourcePreview';
import { useWorkspace } from '../store';
import { formatSize, formatTime, MAX_SOURCE_URL_LENGTH, validateSourceUrl, validateVideo } from '../lib';
import { readVideoDuration, useVideoProbe } from '../video-metadata';
import type { RegistrationProgress } from '../services/project-registration';
import type { Genre, Project } from '../types';
import { CONTENT_TYPES, contentTypeLabel, recipePurpose } from '../content-presets';
import '../styles/registration-redesign.css';

const titleFromFile = (file?: File) => file?.name.replace(/\.[^.]+$/, '').slice(0, 80) ?? '';
const RECIPES = [
  { key: 'highlight', purpose: '하이라이트', label: '하이라이트 클립' },
  { key: 'summary', purpose: '짧은 요약', label: '핵심 요약' },
  { key: 'social', purpose: 'SNS 콘텐츠', label: 'SNS 콘텐츠' },
  { key: 'manual', purpose: '직접 편집', label: '직접 편집' },
];

export function NewProject() {
  const { addProject, notify, registerProjectFile, user, serverAuth } = useWorkspace();
  const [autoTranscribe, setAutoTranscribe] = useState(true);
  const canAutoTranscribe = serverAuth && !!user && !user.guest;
  const navigate = useNavigate();
  const [params] = useSearchParams();
  const [method, setMethod] = useState<'file' | 'url'>(params.get('method') === 'url' ? 'url' : 'file');
  const [file, setFile] = useState<File>();
  const [previewDuration, setPreviewDuration] = useState<number>();
  const replacementInput = useRef<HTMLInputElement>(null);
  const [url, setUrl] = useState('');
  const [title, setTitle] = useState('');
  const [purpose, setPurpose] = useState(RECIPES.find(recipe => recipe.key === params.get('purpose'))?.purpose ?? '하이라이트');
  // 영상 종류는 AI에 보내지 않는다. 추천 패널에서 어떤 목적 예시를 먼저 보여 줄지 정한다.
  const [genre, setGenre] = useState<Genre>('general');
  const [error, setError] = useState('');
  const [phase, setPhase] = useState<'idle' | 'probing' | 'registering'>('idle');
  const probe = useVideoProbe(user?.id);
  const draft = useRef<{ project: Project; file: File; ownerId?: string } | null>(null);
  const [draftLocked, setDraftLocked] = useState(false);
  const [uploadProgress, setUploadProgress] = useState<RegistrationProgress | null>(null);
  useEffect(() => { draft.current = null; setDraftLocked(false); setUploadProgress(null); setPhase('idle'); }, [user?.id]);
  const busy = phase !== 'idle';
  const registering = phase === 'registering';
  const projectTitle = title;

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
  const chooseMethod = (next: 'file' | 'url') => { cancelProbe(); setMethod(next); setError(''); };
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
      const duration = draft.current?.project.duration ?? (method === 'file' && file ? await readVideoDuration(file, signal) : 0);
      if (signal.aborted) return;
      const project: Project = draft.current?.project ?? {
        id: crypto.randomUUID(), title: projectTitle.trim(), genre, source: method,
        sourceName: method === 'file' ? file!.name : url.trim(),
        sourceUrl: method === 'url' ? url.trim() : undefined,
        fileSize: method === 'file' ? file?.size : undefined,
        clips: undefined, activeClipId: undefined,
        duration, favorite: false, status: 'ready', progress: 100, createdAt: now, updatedAt: now,
        // "하이라이트" 같은 한 단어 대신, 영상 종류에 맞는 구체적인 목적 문장을 저장한다.
        contentProfile: { purpose: recipePurpose(genre, purpose), signals: [] },
      };
      let savedProject = project;
      if (method === 'file' && file) {
        if (draft.current && (draft.current.file !== file || draft.current.ownerId !== user?.id)) throw new Error('계정이나 원본이 바뀌었어요. 새 프로젝트에서 다시 시작해 주세요.');
        draft.current = { project, file, ownerId: user?.id }; setDraftLocked(true);
        setPhase('registering');
        savedProject = await registerProjectFile(project, file, signal, progress => { if (!signal.aborted) setUploadProgress(progress); });
      } else addProject(project);
      if (signal.aborted) return;
      notify('프로젝트를 만들었어요', savedProject.sourceUploaded ? '원본 파일을 서버에 저장했어요.' : '원본 확인과 수동 클립 편집을 시작할 수 있어요.');
      const startTranscript = method === 'file' && canAutoTranscribe && autoTranscribe && savedProject.sourceUploaded;
      navigate('/projects/' + encodeURIComponent(savedProject.id) + (startTranscript ? '?start=transcript' : ''));
    } catch (error) {
      if (!signal.aborted) setError(error instanceof Error ? error.message : '프로젝트를 만들지 못했어요. 다시 시도해 주세요.');
    } finally {
      if (!signal.aborted) setPhase('idle');
    }
  }

  const purposeLabel = RECIPES.find(recipe => recipe.purpose === purpose)?.label ?? purpose;
  const sourceDuration = method === 'file' ? previewDuration : undefined;

  return <div className="new-project new-project-v3 opus-registration registration-redesign">
    <header className="reg-page-heading">
      <Link to="/projects" className="back-link" aria-label="프로젝트로 돌아가기"><ArrowLeft size={20} aria-hidden="true" /></Link>
      <h1 title={method === 'file' ? file?.name : undefined}>{method === 'file' && file ? file.name : '새 영상 만들기'}</h1>
    </header>
    <div className="registration-layout">
      <form id="new-project-form" className="registration-card" aria-busy={busy} onSubmit={submit} onChangeCapture={() => { if (phase === 'probing') cancelProbe(); }}>
        <section className="form-section reg-source-section" inert={registering || draftLocked}><div className="form-section-title"><h2>원본 영상</h2><small>MP4 · MOV · 최대 4GB · 10시간</small></div>
          <PillTabs label="영상 등록 방식" value={method} onChange={chooseMethod} options={[{ value: 'file', label: '파일 업로드' }, { value: 'url', label: '영상 URL' }]} />
          {method === 'file' ? <>
            <input ref={replacementInput} type="file" accept=".mp4,.mov,video/mp4,video/quicktime" hidden aria-label="교체할 원본 영상 선택" disabled={registering || draftLocked} onChange={event => { const next = event.target.files?.[0]; if (next) selectFile(next); event.target.value = ''; }} />
            {file ? <div onDragOver={event => { if (event.dataTransfer.types.includes('Files')) event.preventDefault(); }} onDrop={event => { event.preventDefault(); if (registering || draftLocked) return; const next = event.dataTransfer.files[0]; if (next) selectFile(next); }}><RegistrationSourcePreview file={file} disabled={registering || draftLocked} onDurationChange={setPreviewDuration} onRemove={() => { cancelProbe(); changeFile(undefined); }} onReplace={() => replacementInput.current?.click()} /></div> : <UploadZone onFile={selectFile} onRemove={() => { cancelProbe(); changeFile(undefined); }} />}
          </> : <div className="url-entry"><label className="field-label" htmlFor="source-url">영상 주소</label><div className="input-with-icon"><Link2 size={17} /><input id="source-url" type="url" placeholder="https://..." maxLength={MAX_SOURCE_URL_LENGTH} value={url} onChange={event => { setUrl(event.target.value); setError(''); }} /></div><p className="form-hint">주소 저장만 지원해요. 링크에서 원본 가져오기는 미지원이에요.</p></div>}
        </section>
        <section className="form-section reg-settings-section" inert={registering || draftLocked}>
          <div className="reg-recipe-select"><Clapperboard size={21} aria-hidden="true" /><label htmlFor="creation-purpose">제작 방식</label><select id="creation-purpose" value={purpose} onChange={event => setPurpose(event.target.value)}>{RECIPES.map(({ key, purpose: recipePurpose, label }) => <option key={key} value={recipePurpose}>{label}</option>)}</select></div>
          <div className="reg-settings-body"><h2>제작 설정</h2>
            <div className="reg-name-section"><label className="field-label" htmlFor="content-type">영상 종류</label>
              <select className="text-input" id="content-type" value={genre} onChange={event => setGenre(event.target.value as Genre)}>
                {CONTENT_TYPES.map(type => <option key={type.value} value={type.value}>{type.label}</option>)}
              </select>
              <p className="form-hint">고른 종류에 맞는 추천 목적 예시를 먼저 보여 드려요.</p></div>
            <div className="reg-name-section"><label className="field-label" htmlFor="project-name">프로젝트 이름</label><input className="text-input" id="project-name" required maxLength={80} placeholder="프로젝트 이름" value={projectTitle} onChange={event => { setTitle(event.target.value); setError(''); }} /></div>
            {method === 'file' && canAutoTranscribe && <label className="reg-auto-transcribe"><input type="checkbox" checked={autoTranscribe} onChange={event => setAutoTranscribe(event.target.checked)} /><span><b>업로드 후 한국어 전사 자동 시작</b><small>자막 다운로드와 맥락 검토에 필요해요. 영상 길이에 따라 시간이 걸려요.</small></span></label>}
          </div>
        </section>
        {uploadProgress && <div role="status" aria-live="polite" className="reg-upload-progress"><p>{registering ? uploadProgress.phase === 'saving' ? '프로젝트를 서버에 저장하고 있어요.' : uploadProgress.phase === 'verifying' ? '서버 원본을 확인하고 있어요.' : '원본 영상을 올리고 있어요.' : '등록한 프로젝트를 유지하고 있어요. 같은 파일로 재시도할 수 있어요.'}</p>{uploadProgress.phase === 'uploading' && <><progress aria-label="원본 업로드" max={uploadProgress.total} value={uploadProgress.bytes} /><span>{Math.floor(uploadProgress.bytes / uploadProgress.total * 100)}%</span></>}</div>}
      </form>
      <aside className="reg-summary" aria-label="프로젝트 설정 요약">
        <h2>요약</h2>
        <dl className="reg-summary-facts"><div><dt>입력 방식</dt><dd>{method === 'file' ? '파일 업로드' : '영상 URL'}</dd></div><div><dt>원본 길이</dt><dd>{sourceDuration === undefined ? '—' : formatTime(sourceDuration)}</dd></div>{method === 'file' && file && <div><dt>파일 크기</dt><dd>{formatSize(file.size)}</dd></div>}<div><dt>영상 종류</dt><dd>{contentTypeLabel(genre)}</dd></div><div><dt>제작 목적</dt><dd>{purposeLabel}</dd></div></dl>
        {error && <p className="field-error reg-error" role="alert">{error}</p>}
        <button className="btn primary full reg-submit" form="new-project-form" type="submit" disabled={busy}>{registering ? '원본 저장 중…' : busy ? '원본 확인 중…' : draftLocked ? '같은 파일로 재시도' : '프로젝트 만들기'}</button>
        <p className="reg-summary-note">{method === 'url'
          ? 'URL 원본 가져오기는 아직 지원하지 않아요. URL 프로젝트는 전사·추천·MP4 출력을 사용할 수 없고, 구간 메모와 편집 정보만 저장돼요.'
          : canAutoTranscribe && autoTranscribe ? '업로드가 끝나면 한국어 전사를 바로 시작해요. 추천 후보는 프로젝트 화면에서 목적을 입력해 만들어요.' : '등록 후 전사·추천은 프로젝트 화면에서 시작해요.'}
          {method === 'file' && !canAutoTranscribe && <><br />서버 업로드 미지원 환경에서는 원본이 브라우저에만 연결돼요.</>}</p>
        {busy ? <button type="button" className="text-link reg-cancel" onClick={cancelRegistration}>전송 취소</button> : <Link className="text-link reg-cancel" to="/projects">{draftLocked ? '프로젝트 목록' : '취소'}</Link>}
      </aside>
    </div>
  </div>;
}
