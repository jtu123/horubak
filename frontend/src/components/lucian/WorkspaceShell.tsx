// Adapted from Lucian UX/UI #040 · MIT (c) 2026 Seokwoooo · https://lucianlabs.dev/uxui-prompt/#040
import { useEffect, useRef, useState } from 'react';
import { Link, Outlet, useLocation, useNavigate } from 'react-router-dom';
import { ArrowUpRight, BarChart3, ChevronDown, ChevronRight, CircleHelp, Clapperboard, FolderOpen, Info, Library, ListVideo, LogOut, MoreHorizontal, PanelLeftClose, PanelLeftOpen, Plus, Search, Send, Settings2, ShieldCheck, Users, X } from 'lucide-react';
import { useWorkspace } from '../../store';
import { Modal } from '../Modal';
import { openCommandPalette } from './CommandPalette';
import { ThemeToggle } from './ThemeToggle';
import '../../styles/workspace-v3.css';

const PRIMARY = [
  { label: '프로젝트', path: '/projects', Icon: FolderOpen },
  { label: '라이브러리', path: '/library', Icon: Library },
  { label: '작업센터', path: '/jobs', Icon: ListVideo },
];
const MORE = [
  { label: '게시·예약', path: '/publishing', Icon: Send },
  { label: '팀·검토', path: '/team', Icon: Users },
  { label: '성과', path: '/analytics', Icon: BarChart3 },
];

export function WorkspaceShell() {
  const { user, logout, storageError, storageNotice, serverAuth, syncStatus, syncError, retrySave, reloadWorkspace, notify } = useWorkspace();
  const serverUser = serverAuth && !user?.guest;
  const administrator = serverUser && user?.role === 'admin';
  const [signingOut, setSigningOut] = useState(false);
  const [recovery, setRecovery] = useState<'reload' | 'discard' | null>(null);
  const [reloading, setReloading] = useState(false);
  const [dismissedNotice, setDismissedNotice] = useState('');
  const [help, setHelp] = useState(false);
  const [account, setAccount] = useState(false);
  const [expanded, setExpanded] = useState(false);
  const location = useLocation();
  const navigate = useNavigate();
  const [more, setMore] = useState(true);
  const accountRoot = useRef<HTMLDivElement>(null);
  const accountButton = useRef<HTMLButtonElement>(null);
  const activeItem = [...PRIMARY, ...MORE, { label: '설정', path: '/settings' }].find(item => location.pathname.startsWith(item.path));
  const pageTitle = location.pathname === '/admin' ? '관리자' : location.pathname.endsWith('/new') ? '새 영상' : location.pathname.includes('/processing') ? '처리 현황' : location.pathname.includes('/editor') ? '클립 편집' : location.pathname.includes('/results') ? '편집 결과' : activeItem?.label ?? '프로젝트';
  const signOut = async (discardUnsaved = false) => {
    if (signingOut) return;
    setSigningOut(true);
    try { await logout({ discardUnsaved }); navigate('/login'); }
    catch (error) { notify('로그아웃을 완료하지 못했어요', error instanceof Error ? error.message : '서버 연결과 저장 상태를 확인해 주세요.', 'error'); }
    finally { setSigningOut(false); }
  };

  useEffect(() => { setAccount(false); if (MORE.some(item => location.pathname.startsWith(item.path))) setMore(true); }, [location.pathname, location.search]);
  useEffect(() => {
    if (!account) return;
    accountRoot.current?.querySelector<HTMLButtonElement>('[role="menuitem"]')?.focus();
    const pointer = (event: PointerEvent) => { if (!accountRoot.current?.contains(event.target as Node)) setAccount(false); };
    const key = (event: KeyboardEvent) => { if (event.key === 'Escape') { event.preventDefault(); setAccount(false); accountButton.current?.focus(); } };
    document.addEventListener('pointerdown', pointer);
    document.addEventListener('keydown', key);
    return () => { document.removeEventListener('pointerdown', pointer); document.removeEventListener('keydown', key); };
  }, [account]);

  return <div className={'ux app-shell workspace-v3 reference-workspace opus-workspace' + (expanded ? ' rail-expanded' : '') + (location.pathname.endsWith('/editor') ? ' is-editor' : '')}>
    <a className="skip-link" href="#main-content">본문으로 건너뛰기</a>
    <aside className="app-sidebar">
      <Link className="sidebar-brand rail-brand" to="/projects" aria-label="호루박 홈" title="호루박 홈"><Clapperboard size={22} /><span className="rail-brand-name">호루박</span></Link>
      <button className="rail-toggle" aria-label={expanded ? '메뉴 접기' : '메뉴 펼치기'} aria-expanded={expanded} aria-controls="workspace-navigation" title={expanded ? '메뉴 접기' : '메뉴 펼치기'} onClick={() => setExpanded(value => !value)}>{expanded ? <PanelLeftClose size={17} /> : <PanelLeftOpen size={17} />}</button>
      <div className="workspace-name"><span className="workspace-monogram" aria-hidden="true">{user?.name.slice(0, 1)}</span><span><b>개인 작업공간</b><small>{user?.guest ? '샘플 게스트' : user?.name}</small></span></div>
      <Link className="opus-create-link" to="/projects/new" title="새 영상" aria-label="새 영상"><Plus size={20} /><span className="sidebar-label">새 영상</span></Link>
      <nav className="sidebar-nav" id="workspace-navigation" aria-label="주 메뉴">
        {PRIMARY.map(({ label, path, Icon }) => <Link key={path} to={path} aria-label={label} title={label} data-label={label} aria-current={location.pathname.startsWith(path) ? 'page' : undefined}><Icon size={18} /><span className="sidebar-label">{label}</span></Link>)}
        <button className="sidebar-more" onClick={() => setMore(value => !value)} aria-label="더보기" title="더보기" data-label="더보기" aria-expanded={more} aria-controls="workspace-more"><MoreHorizontal size={18} /><span className="sidebar-label">더보기</span><ChevronDown size={14} className={more ? 'expanded' : ''} /></button>
        {more && <div className="sidebar-extra" id="workspace-more">{MORE.map(({ label, path, Icon }) => <Link key={path} to={path} aria-label={label} title={label} data-label={label} aria-current={location.pathname.startsWith(path) ? 'page' : undefined}><Icon size={18} /><span className="sidebar-label">{label}</span></Link>)}</div>}
      </nav>
      <div className="sidebar-bottom">
        <div className="workspace-demo-state"><span /><div><b>{serverUser ? '서버 작업공간' : '브라우저 데모'}</b><small>{serverUser ? '편집 정보가 서버에 저장돼요' : '작업은 이 브라우저에 저장돼요'}</small></div></div>
        {administrator && <Link className="sidebar-help" to="/admin" aria-label="관리자" title="관리자" data-label="관리자" aria-current={location.pathname === '/admin' ? 'page' : undefined}><ShieldCheck size={17} /><span className="sidebar-label">관리자</span></Link>}
        <Link className="sidebar-help" to="/settings" aria-label="설정" title="설정" data-label="설정" aria-current={location.pathname === '/settings' ? 'page' : undefined}><Settings2 size={17} /><span className="sidebar-label">설정</span></Link>
        <button className="sidebar-help" onClick={() => setHelp(true)} aria-label="사용 안내" title="사용 안내" data-label="사용 안내"><CircleHelp size={17} /><span className="sidebar-label">사용 안내</span><ArrowUpRight size={13} /></button>
      </div>
    </aside>
    <div className="app-main">
      <header className="topbar">
        <div className="topbar-location"><Link className="topbar-workspace" to="/projects"><span className="workspace-monogram" aria-hidden="true">{user?.name.slice(0, 1)}</span><span>개인 작업공간</span></Link><div className="breadcrumb"><ChevronRight size={12} /><span>{pageTitle}</span></div></div>
        <div className="topbar-actions">
          {!serverUser && <span className="opus-local-mode" title="이 주소의 샘플 작업은 현재 브라우저에 저장됩니다.">브라우저 데모</span>}
          {serverUser && <span className="workspace-sync-state" data-state={syncStatus} role="status">{syncStatus === 'saving' ? '저장 중…' : syncStatus === 'error' ? '저장 실패' : syncStatus === 'conflict' ? '변경 확인 필요' : '동기화됨'}</span>}
          <button className="command-trigger" onClick={openCommandPalette} title="빠른 실행 (Ctrl+Shift+K)" aria-label="빠른 실행 열기"><Search size={15} /><span>빠른 실행</span><kbd>Ctrl ⇧ K</kbd></button>
          <ThemeToggle />
          <div className="account-wrap" ref={accountRoot}>
            <button ref={accountButton} className="account-trigger" aria-label="계정 메뉴" aria-haspopup="menu" aria-expanded={account} onClick={() => setAccount(value => !value)}><span className="account-avatar" aria-hidden="true">{user?.name.slice(0, 1)}</span><ChevronDown size={13} /></button>
            {account && <div className="account-menu" role="menu" aria-label="계정" onKeyDown={event => {
              const controls = [...event.currentTarget.querySelectorAll<HTMLButtonElement>('[role="menuitem"]')];
              const index = controls.indexOf(document.activeElement as HTMLButtonElement);
              if (event.key === 'ArrowDown' || event.key === 'ArrowUp') { event.preventDefault(); controls[(index + (event.key === 'ArrowDown' ? 1 : -1) + controls.length) % controls.length]?.focus(); }
              if (event.key === 'Tab') setAccount(false);
            }}><div className="account-info"><b>{user?.name}</b><small>{user?.guest ? '샘플 게스트' : user?.email}</small></div><button role="menuitem" onClick={() => { accountButton.current?.focus(); setAccount(false); navigate('/settings'); }}><Settings2 size={16} />설정</button><button role="menuitem" onClick={() => { accountButton.current?.focus(); setAccount(false); setHelp(true); }}><CircleHelp size={16} />사용 안내</button><button role="menuitem" disabled={signingOut} onClick={() => { void signOut(); }}><LogOut size={16} />{signingOut ? '로그아웃 중…' : '로그아웃'}</button></div>}
          </div>
        </div>
      </header>
      {storageError && <div className="storage-error" role="alert">브라우저 저장 공간을 사용할 수 없어요. 변경 내용은 이 창에서만 유지됩니다.</div>}
      {serverUser && syncError && <div className="workspace-sync" role="alert"><span>{syncError}</span>{syncStatus !== 'conflict' && <button className="btn secondary" disabled={signingOut} onClick={retrySave}>저장 재시도</button>}<button className="btn secondary" disabled={signingOut} onClick={() => setRecovery('reload')}>서버 내용 불러오기</button><Link className="text-link" to="/settings">편집 정보 백업</Link><button className="btn secondary" disabled={signingOut || syncStatus === 'saving'} onClick={() => setRecovery('discard')}>저장하지 않고 로그아웃</button></div>}
      {storageNotice && storageNotice !== dismissedNotice && <div className="storage-recovery-note" role="status"><Info size={15} /><span>{storageNotice}</span><button className="icon-button" aria-label="저장 안내 닫기" onClick={() => setDismissedNotice(storageNotice)}><X size={15} /></button></div>}
      <main id="main-content" className="page-content" tabIndex={-1} inert={signingOut}><Outlet /></main>
    </div>
    {help && <Modal title="원본에서 클립까지" onClose={() => setHelp(false)}><div className="guide-steps">{['원본 영상과 제작 목적 선택', '전사와 원본을 비교하며 구간 확인', '클립을 편집하고 제공되는 파일 내려받기'].map((text, index) => <div key={text}><span>{index + 1}</span>{text}</div>)}</div><div className="notice"><CircleHelp size={16} /><span>{serverUser ? '계정과 편집 정보는 서버에 저장됩니다. 영상 업로드와 분석은 각 화면의 연결 상태를 확인해 주세요. MP4 출력과 소셜 게시는 아직 연결되지 않았습니다.' : '브라우저 데모입니다. 샘플과 로컬 영상으로 편집할 수 있고, 작업은 이 브라우저에 저장됩니다.'}</span></div><button className="btn primary full" style={{ marginTop: 20 }} onClick={() => setHelp(false)}>확인</button></Modal>}
    {recovery === 'reload' && <Modal title="서버 내용 불러오기" onClose={() => { if (!reloading) setRecovery(null); }}><div className="admin-change"><p>아직 저장되지 않은 변경은 서버 내용으로 바뀝니다. 필요한 편집 정보는 설정에서 먼저 백업해 주세요.</p><button className="btn primary" disabled={reloading} onClick={async () => { setReloading(true); try { await reloadWorkspace(); setRecovery(null); notify('서버 내용을 불러왔어요'); } catch (error) { notify('불러오지 못했어요', error instanceof Error ? error.message : '', 'error'); } finally { setReloading(false); } }}>{reloading ? '불러오는 중…' : '서버 내용으로 교체'}</button></div></Modal>}
    {recovery === 'discard' && <Modal title="저장하지 않고 로그아웃할까요?" onClose={() => { if (!signingOut) setRecovery(null); }}>
      <p>서버에 저장하지 못한 변경 내용은 사라집니다. 필요한 편집 정보는 먼저 백업해 주세요.</p>
      <div className="modal-actions">
        {!signingOut && <Link className="btn secondary" to="/settings" onClick={() => setRecovery(null)}>편집 정보 백업</Link>}
        <button className="btn secondary" disabled={signingOut} onClick={() => setRecovery(null)}>취소</button>
        <button className="btn danger" disabled={signingOut} onClick={() => { void signOut(true); }}>{signingOut ? '로그아웃 중…' : '저장하지 않고 로그아웃'}</button>
      </div>
    </Modal>}
  </div>;
}
