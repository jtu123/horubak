import { useEffect, useState } from 'react';
import type { CSSProperties, ReactNode } from 'react';
import { Link } from 'react-router-dom';
import { ArrowRight, Check, ChevronLeft, ChevronRight, Clapperboard, Download, FolderOpen, Grid2X2, Layers3, Link2, List, Palette, Plus, Search, ShieldCheck, Star, Users } from 'lucide-react';
import { useWorkspace } from '../store';
import { getProjectLabel } from '../data';
import { getProjectClips } from '../workspace-model';
import { describeProject } from '../project-presentation';
import { downloadText, formatTime } from '../lib';
import { PillTabs } from '../components/lucian/PillTabs';
import { SourcePoster } from '../components/SourcePoster';
import { Modal } from '../components/Modal';
import { outputAvailability } from '../output-availability';
import { MP4_RENDER_ENABLED, preferencesApi } from '../services/api';
import { useMediaConfig } from '../services/useMediaConfig';
import { recommendationSourceIssue } from '../recommendation-model';
import type { Project } from '../types';
import '../styles/library-reference.css';
import '../styles/publishing-reference.css';
import '../styles/team-reference.css';

function Heading({ title, description, actions }: { title: string; description?: string; actions?: ReactNode }) {
  return <header className="page-heading utility-heading"><div><h1>{title}</h1>{description && <p>{description}</p>}</div>{actions && <div className="utility-heading-actions">{actions}</div>}</header>;
}
function StatusNote({ children }: { children: ReactNode }) {
  return <div className="utility-status-note"><span className="utility-status-dot" aria-hidden="true" /><span>{children}</span></div>;
}
function EmptyRow({ children, columns }: { children: ReactNode; columns: number }) {
  return <tr><td colSpan={columns}><div className="utility-table-empty">{children}</div></td></tr>;
}
const DATE = new Intl.DateTimeFormat('ko-KR', { year: 'numeric', month: '2-digit', day: '2-digit' });
function updatedDate(value: string) { const timestamp = Date.parse(value); return Number.isFinite(timestamp) ? DATE.format(timestamp) : '—'; }
function projectPath(project: Project) { return '/projects/' + encodeURIComponent(project.id); }
function sourceLocation(project: Project) {
  return project.source === 'sample' ? '샘플' : project.sourceUploaded ? '서버 파일' : project.source === 'url' ? '등록된 URL' : '로컬 파일';
}
interface CalendarMonth { year: number; month: number }
const CALENDAR_TIME_ZONE = 'Asia/Seoul';
const CALENDAR_DAY = new Intl.DateTimeFormat('sv-SE', { timeZone: CALENDAR_TIME_ZONE, year: 'numeric', month: '2-digit', day: '2-digit' });
function currentCalendarMonth(): CalendarMonth {
  const [year, month] = CALENDAR_DAY.format(new Date()).split('-').map(Number);
  return { year, month: month - 1 };
}
function moveCalendarMonth(current: CalendarMonth, offset: number): CalendarMonth {
  const date = new Date(Date.UTC(current.year, current.month + offset, 1));
  return { year: date.getUTCFullYear(), month: date.getUTCMonth() };
}
function calendarWeeks(current: CalendarMonth): Date[][] {
  const firstWeekday = new Date(Date.UTC(current.year, current.month, 1)).getUTCDay();
  const days = new Date(Date.UTC(current.year, current.month + 1, 0)).getUTCDate();
  const rows = Math.ceil((firstWeekday + days) / 7);
  return Array.from({ length: rows }, (_, week) => Array.from({ length: 7 }, (_, day) => new Date(Date.UTC(current.year, current.month, 1 - firstWeekday + week * 7 + day))));
}
interface BrandPreset { name: string; color: string; caption: string }
const DEFAULT_BRAND: BrandPreset = { name: '나의 브랜드', color: '#3182f6', caption: 'clean' };
const validBrand = (value: unknown): value is BrandPreset => {
  const brand = value as BrandPreset | null;
  return !!brand && typeof brand.name === 'string' && !!brand.name.trim() && brand.name.trim().length <= 40
    && typeof brand.color === 'string' && /^#[\da-f]{6}$/i.test(brand.color) && ['clean', 'bold', 'minimal'].includes(brand.caption);
};
function loadLocalBrand(key: string): BrandPreset | null {
  try { const saved = JSON.parse(localStorage.getItem(key) ?? 'null'); return validBrand(saved) ? saved : null; } catch { return null; }
}

/** 로그인 계정은 서버에 저장한다. 예전에 이 브라우저에만 저장한 키트는 처음 열 때 계정으로 옮긴다. 데모는 브라우저에 저장한다. */
function useBrandPreset(key: string, onServer: boolean) {
  const [brand, setBrand] = useState<BrandPreset>(() => onServer ? DEFAULT_BRAND : loadLocalBrand(key) ?? DEFAULT_BRAND);
  const [loading, setLoading] = useState(onServer);
  useEffect(() => {
    if (!onServer) return;
    let active = true;
    (async () => {
      try {
        const { brand: stored } = await preferencesApi.brand();
        const local = loadLocalBrand(key);
        let value = validBrand(stored) ? stored : null;
        if (!value && local) {
          value = (await preferencesApi.saveBrand({ ...local, name: local.name.trim() })).brand;
          try { localStorage.removeItem(key); } catch { /* 옮긴 뒤 남아도 서버 값이 우선한다. */ }
        }
        if (active && value) setBrand(value);
      } catch { /* 불러오지 못하면 기본값으로 편집하고, 저장할 때 오류를 보여 준다. */ }
      finally { if (active) setLoading(false); }
    })();
    return () => { active = false; };
  }, [key, onServer]);
  const save = async (value: BrandPreset) => {
    const next = { ...value, name: value.name.trim() };
    if (onServer) return (await preferencesApi.saveBrand(next)).brand;
    localStorage.setItem(key, JSON.stringify(next));
    return next;
  };
  return { brand, setBrand, loading, save };
}

export function LibraryPage() {
  const { projects, user, notify, serverAuth } = useWorkspace();
  const [tab, setTab] = useState('assets');
  const [query, setQuery] = useState('');
  const [collection, setCollection] = useState('all');
  const [layout, setLayout] = useState<'grid' | 'list'>('grid');
  const key = 'horubak.brand.' + user!.id + '.v1';
  const brandOnServer = serverAuth && !user!.guest;
  const { brand, setBrand, loading: brandLoading, save: saveBrand } = useBrandPreset(key, brandOnServer);
  const [savingBrand, setSavingBrand] = useState(false);
  const [saved, setSaved] = useState(false);
  const [error, setError] = useState('');
  const change = (patch: Partial<BrandPreset>) => { setBrand(value => ({ ...value, ...patch })); setSaved(false); setError(''); };
  const search = query.trim().toLocaleLowerCase();
  const collectionProjects = projects.filter(project => collection !== 'favorite' || project.favorite);
  const sources = collectionProjects.filter(project => `${project.title} ${project.sourceName}`.toLocaleLowerCase().includes(search));
  const clips = collectionProjects.flatMap(project => getProjectClips(project).map(clip => ({ project, clip })))
    .filter(({ project, clip }) => `${project.title} ${clip.title}`.toLocaleLowerCase().includes(search));
  const count = tab === 'assets' ? sources.length : clips.length;
  return <div className="workspace-page utility-page library-page library-reference">
    <Heading title="라이브러리" actions={<><Link className={'btn ' + (tab === 'brand' ? 'secondary' : 'primary')} to="/projects/new"><Plus size={15} />영상 추가</Link>{tab === 'brand' && <button className="btn primary" type="submit" form="library-brand-form" disabled={savingBrand || brandLoading}>{saved ? <><Check size={15} />저장됨</> : savingBrand ? '저장 중…' : '변경 사항 저장'}</button>}</>} />
    <PillTabs label="라이브러리 보기" value={tab} onChange={setTab} options={[{ value: 'assets', label: '미디어' }, { value: 'clips', label: '클립 컬렉션' }, { value: 'brand', label: '브랜드 키트' }]} />
    {tab !== 'brand' ? <>
      <div className="utility-library-toolbar">
        <label className="utility-search"><Search size={16} aria-hidden="true" /><input type="search" aria-label={tab === 'assets' ? '미디어 검색' : '클립 검색'} placeholder={tab === 'assets' ? '미디어 검색' : '클립 검색'} value={query} onChange={event => setQuery(event.target.value)} /></label>
        <label className="utility-select-label"><span className="sr-only">컬렉션</span><select value={collection} onChange={event => setCollection(event.target.value)}><option value="all">모든 프로젝트</option><option value="favorite">즐겨찾는 프로젝트</option></select></label>
        <span className="utility-result-count" role="status">{count}개</span>
        <div className="utility-view-switch" role="group" aria-label="라이브러리 배치"><button type="button" aria-label="그리드 보기" aria-pressed={layout === 'grid'} onClick={() => setLayout('grid')}><Grid2X2 size={17} /></button><button type="button" aria-label="목록 보기" aria-pressed={layout === 'list'} onClick={() => setLayout('list')}><List size={18} /></button></div>
      </div>
      {count === 0 ? <div className="utility-empty"><FolderOpen size={25} aria-hidden="true" /><h2>{search || collection === 'favorite' ? '일치하는 항목이 없어요' : tab === 'clips' ? '저장된 클립이 없어요' : '아직 미디어가 없어요'}</h2><p>{search || collection === 'favorite' ? '검색어나 컬렉션을 변경해 보세요.' : tab === 'clips' ? '프로젝트에서 선택한 구간을 클립으로 저장하세요.' : '영상 파일이나 링크로 프로젝트를 시작하세요.'}</p><Link className="btn secondary" to={tab === 'clips' ? '/projects' : '/projects/new'}>{tab === 'clips' ? '프로젝트 열기' : '영상 추가'}<ArrowRight size={14} /></Link></div>
        : layout === 'grid' ? <div className={'utility-media-grid ' + (tab === 'clips' ? 'is-clips' : '')}>
          {tab === 'assets' ? sources.map(project => <Link key={project.id} className="utility-media-card" to={projectPath(project) + '?tab=source'}><div className="utility-media-preview"><SourcePoster project={project} /><span className="utility-media-duration">{project.duration ? formatTime(project.duration) : '길이 미확인'}</span>{project.favorite && <span className="utility-media-favorite" aria-label="즐겨찾기"><Star size={13} fill="currentColor" /></span>}</div><b title={project.sourceName}>{project.sourceName}</b><span>{sourceLocation(project)}<span aria-hidden="true">·</span>{updatedDate(project.updatedAt)}</span></Link>)
            : clips.map(({ project, clip }) => <Link key={project.id + ':' + clip.id} className="utility-media-card" to={projectPath(project) + '/editor?clip=' + encodeURIComponent(clip.id)}><div className="utility-media-preview"><SourcePoster project={project} candidateId={clip.edit.candidateId} start={clip.edit.start} blockedReason={recommendationSourceIssue(clip, null)} /><span className="utility-media-duration">{formatTime(Math.max(0, clip.edit.end - clip.edit.start))}</span></div><b title={clip.title}>{clip.title}</b><span>{project.title}</span></Link>)}
        </div> : <div className="utility-table-wrap"><table className="utility-table"><thead><tr><th>{tab === 'assets' ? '미디어' : '클립'}</th><th>{tab === 'assets' ? '저장 위치' : '프로젝트'}</th><th>길이</th><th>수정일</th><th><span className="sr-only">열기</span></th></tr></thead><tbody>
          {tab === 'assets' ? sources.map(project => <tr key={project.id}><td><Link className="utility-media-cell" to={projectPath(project) + '?tab=source'}><span className="utility-media-thumb"><SourcePoster project={project} /></span><span><b>{project.sourceName}</b><small>{getProjectLabel(project)}</small></span></Link></td><td>{sourceLocation(project)}</td><td className="utility-numeric">{project.duration ? formatTime(project.duration) : '—'}</td><td>{updatedDate(project.updatedAt)}</td><td><Link className="icon-button" aria-label={project.title + ' 원본 열기'} to={projectPath(project) + '?tab=source'}><ArrowRight size={16} /></Link></td></tr>)
            : clips.map(({ project, clip }) => <tr key={project.id + ':' + clip.id}><td><Link className="utility-media-cell" to={projectPath(project) + '/editor?clip=' + encodeURIComponent(clip.id)}><span className="utility-media-thumb"><SourcePoster project={project} candidateId={clip.edit.candidateId} start={clip.edit.start} blockedReason={recommendationSourceIssue(clip, null)} /></span><b>{clip.title}</b></Link></td><td>{project.title}</td><td className="utility-numeric">{formatTime(Math.max(0, clip.edit.end - clip.edit.start))}</td><td>{updatedDate(clip.updatedAt)}</td><td><Link className="icon-button" aria-label={clip.title + ' 편집'} to={projectPath(project) + '/editor?clip=' + encodeURIComponent(clip.id)}><ArrowRight size={16} /></Link></td></tr>)}
        </tbody></table></div>}
      <p className="utility-footnote">{tab === 'assets' ? '로컬 원본은 브라우저를 닫은 뒤 다시 연결해야 할 수 있어요.' : '즐겨찾기는 프로젝트 기준입니다.'}</p>
    </> : <div className="utility-brand-layout"><form id="library-brand-form" className="library-brand-form" onSubmit={async event => { event.preventDefault(); if (!brand.name.trim() || savingBrand || brandLoading) return; setSavingBrand(true); try { setBrand(await saveBrand(brand)); setSaved(true); notify('브랜드 프리셋을 저장했어요', brandOnServer ? '계정에 저장돼 다른 브라우저에서도 같아요.' : '현재 브라우저에 저장됩니다.'); } catch (failure) { setError(brandOnServer ? (failure instanceof Error && failure.message ? failure.message : '서버에 저장하지 못했어요.') : '브라우저에 저장하지 못했어요.'); } finally { setSavingBrand(false); } }}>
      <section className="library-brand-section"><div className="utility-panel-heading"><h2>브랜드 설정</h2><span className="tiny-tag">{brandOnServer ? '내 계정' : '이 브라우저'}</span></div><label className="field-label" htmlFor="brand-name">키트 이름</label><input className="text-input" id="brand-name" maxLength={40} required value={brand.name} onChange={event => change({ name: event.target.value })} /></section>
      <fieldset className="library-brand-section brand-colors"><legend className="field-label">포인트 색상</legend><div>{['#3182f6', '#1d6b53', '#a34961', '#555e71', '#177e95'].map(color => <button type="button" className={brand.color === color ? 'selected' : ''} key={color} aria-label={color + ' 색상'} aria-pressed={brand.color === color} style={{ backgroundColor: color }} onClick={() => change({ color })}>{brand.color === color && <Check size={15} />}</button>)}</div></fieldset>
      <fieldset className="library-brand-section utility-caption-field"><legend className="field-label">자막 스타일</legend><div className="brand-template-picker">{[{ value: 'clean', label: '기본' }, { value: 'bold', label: '강조' }, { value: 'minimal', label: '미니멀' }].map(item => <button type="button" key={item.value} aria-pressed={brand.caption === item.value} onClick={() => change({ caption: item.value })}>{item.label}</button>)}</div></fieldset>
      <div className="utility-brand-save"><p className="utility-footnote">{brandOnServer ? '계정에 저장됩니다.' : '이 브라우저에 저장됩니다.'} 클립 적용·영상 합성은 연결 전입니다.</p>{error && <p className="field-error" role="alert">{error}</p>}</div>
    </form><section className="library-brand-section utility-brand-preview" aria-label="브랜드 스타일 미리보기"><div className="utility-panel-heading"><h2>미리보기</h2><span className="tiny-tag">9:16</span></div><div className={'utility-brand-canvas ' + brand.caption} style={{ '--brand-color': brand.color } as CSSProperties}><span className="utility-preview-brand">{brand.name || '나의 브랜드'}</span><Palette size={35} className="utility-preview-icon" aria-hidden="true" /><div className="utility-preview-caption">기억하고 싶은<br /><b>바로 그 순간.</b></div><small>자막 스타일 예시</small></div></section></div>}
  </div>;
}

export function JobsPage() {
  const { projects, videos, updateProject, notify, serverAuth, user } = useWorkspace();
  const [tab, setTab] = useState('preparation');
  const authenticated = serverAuth && !!user && !user.guest;
  const media = useMediaConfig(authenticated && tab === 'render', user?.id);
  const output = outputAvailability({ enabled: MP4_RENDER_ENABLED, authenticated, config: media.config, error: media.error });
  return <div className="workspace-page utility-page jobs-page"><Heading title="작업센터" /><PillTabs label="작업 유형" value={tab} onChange={setTab} options={[{ value: 'preparation', label: '프로젝트 준비' }, { value: 'render', label: '영상 출력' }]} />
    <StatusNote>{tab === 'render' ? output.state === 'ready' ? '출력은 각 클립의 내보내기에서 시작할 수 있어요.' : output.state === 'error' ? output.detail : output.label : '프로젝트의 화면 준비 상태입니다. 전사·맥락 분석 결과는 각 프로젝트에서 확인할 수 있어요.'}</StatusNote>
    <div className="utility-table-wrap"><table className="utility-table"><thead><tr><th>프로젝트</th><th>유형</th><th>상태</th><th>수정일</th><th><span className="sr-only">작업</span></th></tr></thead><tbody>
      {tab === 'render' ? <EmptyRow columns={5}><Clapperboard size={22} aria-hidden="true" /><span>출력 이력은 준비 중이에요.</span><Link className="text-link" to="/projects">프로젝트 보기<ArrowRight size={14} /></Link></EmptyRow>
        : projects.length ? projects.map(project => { const info = describeProject(project, project.edit, !!videos[project.id]); return <tr key={project.id}><td><Link className="utility-row-title" to={projectPath(project)}>{project.title}</Link><small className="utility-cell-note">{getProjectClips(project).length}개 클립 · {getProjectLabel(project)}</small></td><td>화면 준비</td><td><span className={'project-status ' + project.status}><span />{info.statusLabel}</span></td><td>{updatedDate(project.updatedAt)}</td><td className="utility-row-action">{project.status === 'processing' ? <button className="btn secondary" onClick={() => { if (updateProject(project.id, { status: 'cancelled' })) notify('화면 준비를 취소했어요'); }}>취소</button> : ['failed', 'cancelled'].includes(project.status) ? <button className="btn secondary" onClick={() => { if (updateProject(project.id, { status: 'processing', progress: 0, startedAt: Date.now() })) notify('데모 화면 준비를 다시 시작해요'); }}>다시 시작</button> : <Link className="icon-button" to={projectPath(project)} aria-label={project.title + ' 열기'}><ArrowRight size={16} /></Link>}</td></tr>; })
          : <EmptyRow columns={5}>등록한 프로젝트가 없어요.<Link className="text-link" to="/projects/new">영상 추가<ArrowRight size={14} /></Link></EmptyRow>}
    </tbody></table></div>
  </div>;
}

export function PublishingPage() {
  const [view, setView] = useState('calendar');
  const [month, setMonth] = useState<CalendarMonth>(currentCalendarMonth);
  const [channelsOpen, setChannelsOpen] = useState(false);
  const today = CALENDAR_DAY.format(new Date());
  const monthLabel = `${month.year}년 ${month.month + 1}월`;
  const weeks = calendarWeeks(month);
  return <div className="workspace-page utility-page publishing-reference">
    <header className="page-heading publishing-heading"><div className="publishing-title-actions"><h1>게시·예약</h1><button className="btn primary" disabled title="외부 채널 게시 API가 연결되지 않았습니다."><Plus size={15} />게시 예약</button></div><div className="publishing-header-tools"><span className="utility-calendar-timezone">서울 · UTC+9</span><button type="button" className="btn secondary" aria-haspopup="dialog" aria-expanded={channelsOpen} onClick={() => setChannelsOpen(true)}><Link2 size={15} />채널 관리</button></div></header>
    <p className="publishing-connection-note" role="status">외부 채널 연결과 자동 게시·예약은 연결 전입니다.</p>
    <div className="utility-calendar-toolbar"><PillTabs label="게시 일정 보기" value={view} onChange={setView} options={[{ value: 'calendar', label: '캘린더' }, { value: 'list', label: '목록' }]} /></div>
    <section className="publishing-content">
      {view === 'calendar' ? <><div className="publishing-calendar-surface">
        <div className="utility-calendar-navigation"><div className="utility-calendar-month"><button className="icon-button" type="button" aria-label="이전 달" onClick={() => setMonth(current => moveCalendarMonth(current, -1))}><ChevronLeft size={17} /></button><h2 aria-live="polite">{monthLabel}</h2><button className="icon-button" type="button" aria-label="다음 달" onClick={() => setMonth(current => moveCalendarMonth(current, 1))}><ChevronRight size={17} /></button></div><button className="btn secondary" type="button" onClick={() => setMonth(currentCalendarMonth())}>오늘</button></div>
        {/* Observed O10 monthly calendar structure; existing date semantics stay unchanged. */}
        <div className="utility-calendar-wrap"><table className="utility-calendar"><caption className="sr-only">{monthLabel} 게시 일정. 시간대 {CALENDAR_TIME_ZONE}. 외부 게시 미연결로 예약된 게시물이 없습니다.</caption><thead><tr>{['일', '월', '화', '수', '목', '금', '토'].map(day => <th key={day} scope="col" aria-label={day + '요일'}>{day}</th>)}</tr></thead><tbody>{weeks.map(week => <tr key={week[0].toISOString()}>{week.map(date => { const key = date.toISOString().slice(0, 10); return <td key={key} className={date.getUTCMonth() !== month.month ? 'is-adjacent-month' : ''}><time dateTime={key} aria-current={key === today ? 'date' : undefined}>{date.getUTCDate()}</time></td>; })}</tr>)}</tbody></table></div>
        </div><p className="utility-footnote">예약된 게시물이 없습니다. 채널 연결 전에는 예약·게시할 수 없습니다.</p>
      </> : <><div className="utility-panel-heading"><h2>게시 대기열</h2><span className="utility-muted">0개</span></div><div className="utility-table-wrap"><table className="utility-table"><thead><tr><th>클립</th><th>채널</th><th>예약 시각</th><th>상태</th></tr></thead><tbody><EmptyRow columns={4}>예약된 게시물이 없어요.<Link className="text-link" to="/projects">편집한 클립 확인<ArrowRight size={14} /></Link></EmptyRow></tbody></table></div></>}
    </section>
    {channelsOpen && <Modal title="소셜 채널" onClose={() => setChannelsOpen(false)}><div className="publishing-channels">{['YouTube', 'TikTok', 'Instagram'].map(channel => <div className="utility-channel-row" key={channel}><b>{channel}</b><span className="tiny-tag">미연결</span></div>)}</div><p className="utility-footnote">소셜 로그인과 게시 권한은 별도입니다. 현재 로그인 계정으로 영상을 게시하지 않습니다.</p></Modal>}
  </div>;
}

export function TeamPage() {
  const { user, serverAuth } = useWorkspace();
  return <div className="workspace-page utility-page team-reference"><Heading title="팀·검토" actions={<button className="btn primary" disabled title="팀 초대 기능은 아직 연결되지 않았습니다."><Plus size={15} />멤버 초대</button>} />
    <StatusNote>개인 작업공간입니다. 팀 초대·검토 링크·댓글·승인은 연결 전입니다.</StatusNote>
    <div className="utility-panel-heading"><h2>내 계정</h2><span className="utility-muted">1명</span></div><div className="utility-table-wrap"><table className="utility-table"><thead><tr><th>멤버</th><th>권한</th><th>작업공간</th><th>상태</th></tr></thead><tbody><tr><td><span className="utility-member"><span className="utility-member-avatar" aria-hidden="true">{user?.name.slice(0, 1) || <Users size={16} />}</span><span><b>{user?.name || '게스트'} <small>나</small></b><small>{user?.guest ? '샘플 게스트' : user?.email}</small></span></span></td><td>{user?.role === 'admin' ? '관리자' : '개인 계정'}</td><td>{serverAuth && !user?.guest ? '서버 작업공간' : '브라우저 데모'}</td><td><span className="utility-state-active">이용 중</span></td></tr></tbody></table></div>
    <section className="utility-divided-section"><div><h2>클립 검토</h2><p>현재 편집 버전은 프로젝트에서 직접 확인할 수 있어요.</p></div><Link className="btn secondary" to="/projects">프로젝트 보기<ArrowRight size={14} /></Link></section>
  </div>;
}

export function AnalyticsPage() {
  const { projects, user, serverAuth } = useWorkspace();
  const clips = projects.reduce((count, project) => count + getProjectClips(project).length, 0);
  const sourceSeconds = projects.reduce((sum, project) => sum + (Number.isFinite(project.duration) && project.duration > 0 ? project.duration : 0), 0);
  const statuses = [{ status: 'processing', label: '화면 준비 중' }, { status: 'ready', label: '편집 준비' }, { status: 'completed', label: '편집 확인됨' }, { status: 'failed', label: '준비 실패' }, { status: 'cancelled', label: '준비 취소' }];
  return <div className="workspace-page utility-page"><Heading title="작업 현황" description={serverAuth && !user?.guest ? '내 서버 작업공간 기준' : '현재 브라우저의 프로젝트 기준'} />
    <div className="utility-metrics"><div><FolderOpen size={17} /><span>프로젝트</span><b>{projects.length}<small>개</small></b></div><div><Layers3 size={17} /><span>저장된 클립</span><b>{clips}<small>개</small></b></div><div><Clapperboard size={17} /><span>등록 원본 길이</span><b>{formatTime(sourceSeconds)}</b></div></div>
    <div className="utility-split-layout"><section><div className="utility-panel-heading"><h2>프로젝트 상태</h2><Link className="text-link" to="/jobs">작업센터<ArrowRight size={14} /></Link></div><div className="utility-table-wrap"><table className="utility-table"><thead><tr><th>상태</th><th>프로젝트</th><th>비율</th></tr></thead><tbody>{statuses.map(({ status, label }) => { const count = projects.filter(project => project.status === status).length; return <tr key={status}><td>{label}</td><td className="utility-numeric">{count}개</td><td className="utility-numeric">{projects.length ? Math.round(count / projects.length * 100) + '%' : '—'}</td></tr>; })}</tbody></table></div></section>
      <aside className="utility-side-panel"><div className="utility-panel-heading"><h2>게시 성과</h2><span className="tiny-tag">미연결</span></div><p className="utility-side-copy">조회수와 참여율은 외부 채널 연결 후 제공할 수 있습니다.</p><div className="utility-unavailable-metrics"><span>조회수<b>—</b></span><span>참여율<b>—</b></span></div><Link className="text-link" to="/publishing">게시 연결 상태<ArrowRight size={14} /></Link></aside></div>
  </div>;
}

export function SettingsPage() {
  const { user, projects, theme, toggleTheme, notify, serverAuth, syncStatus } = useWorkspace();
  const serverUser = serverAuth && !user?.guest;
  return <div className="workspace-page utility-page settings-page"><Heading title="설정" />
    <section className="utility-settings-section"><div className="utility-settings-label"><h2>내 작업공간</h2><p>계정과 편집 정보의 저장 위치입니다.</p></div><div className="utility-settings-body"><div className="settings-fact"><span>이름</span><b>{user?.name}</b></div><div className="settings-fact"><span>계정</span><b>{user?.guest ? '샘플 게스트' : user?.email}</b></div><div className="settings-fact"><span>저장 위치</span><b>{serverUser ? '서버 DB' : '현재 브라우저'}</b></div>{serverUser && <p className="utility-footnote" role="status">{syncStatus === 'saved' ? '편집 정보가 서버에 저장됐어요.' : syncStatus === 'saving' ? '서버에 저장 중이에요.' : '상단에서 서버 저장 상태를 확인해 주세요.'}</p>}</div></section>
    <section className="utility-settings-section"><div className="utility-settings-label"><h2>화면 테마</h2><p>작업공간의 밝기를 선택하세요.</p></div><div className="utility-settings-body"><div className="settings-theme" role="group" aria-label="화면 테마"><button aria-pressed={theme === 'light'} onClick={() => { if (theme !== 'light') toggleTheme(); }}>라이트</button><button aria-pressed={theme === 'dark'} onClick={() => { if (theme !== 'dark') toggleTheme(); }}>다크</button></div></div></section>
    <section className="utility-settings-section"><div className="utility-settings-label"><h2>작업 백업</h2><p>프로젝트와 클립 편집 정보를 JSON으로 저장합니다.</p></div><div className="utility-settings-body"><button className="btn secondary" onClick={() => { downloadText('horubak-workspace-backup.json', JSON.stringify({ schemaVersion: 3, exportedAt: new Date().toISOString(), mode: serverUser ? 'server-workspace' : 'browser-demo', projects }, null, 2), 'application/json;charset=utf-8'); notify('작업 백업을 내려받았어요'); }}><Download size={15} />편집 정보 백업</button><p className="utility-footnote">원본 영상 파일과 계정 비밀번호는 포함하지 않습니다.</p></div></section>
    <section className="utility-settings-section"><div className="utility-settings-label"><h2>서비스 연결</h2><p>기능별 제공 범위를 확인하세요.</p></div><div className="utility-settings-body"><div className="settings-link-state"><span><ShieldCheck size={16} />계정·편집 저장</span><small>{serverUser ? '서버 연결' : '브라우저 데모'}</small></div><div className="settings-link-state"><span><Clapperboard size={16} />전사·추천·피사체 추적</span><small>프로젝트에서 확인</small></div><div className="settings-link-state"><span><Link2 size={16} />외부 게시·API·웹훅</span><small>연결 전</small></div><div className="settings-link-state"><span><ShieldCheck size={16} />사용량·플랜·결제</span><small>연결 전</small></div><p className="utility-footnote">{serverUser ? '원본과 분석은 각 프로젝트의 연결·실행 상태를 기준으로 표시됩니다.' : '샘플은 브라우저에 저장됩니다. 서버 기능은 계정으로 로그인해 이용하세요.'}</p></div></section>
    <div className="utility-product-note">호루박<span>AI 결합 영상물 하이라이트 숏폼 자동 제작 시스템</span></div>
  </div>;
}
