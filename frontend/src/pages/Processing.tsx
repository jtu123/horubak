import { Link, Navigate, useNavigate, useParams } from 'react-router-dom';
import { ArrowLeft, ArrowRight, Check, CircleAlert, Clapperboard, FileCheck2, Image, X } from 'lucide-react';
import { useWorkspace } from '../store';
import { Poster } from '../components/Poster';
import { getProjectLabel } from '../data';
import { formatTime } from '../lib';
import { describeProject } from '../project-presentation';
export function Processing() {
  const { id } = useParams(); const { projects, updateProject, notify, videos, serverAuth, user } = useWorkspace();
  const navigate = useNavigate(); const project = projects.find(p => p.id === id);
  if (!project) return <div className="empty-state"><h1>프로젝트를 찾을 수 없어요</h1><Link className="btn primary" to="/projects">목록으로</Link></div>;
  // 이 화면의 진행률은 데모용이다. 서버 프로젝트의 실제 진행 상태(업로드·전사·추천)는 프로젝트 화면 상단에서 보여 준다.
  if (serverAuth && user && !user.guest && project.source !== 'sample') return <Navigate to={'/projects/' + encodeURIComponent(project.id)} replace />;
  const view = describeProject(project, project.edit, !!videos[project.id]);
  const ready = project.status === 'ready' || project.status === 'completed';
  const running = project.status === 'processing'; const failed = project.status === 'failed';
  const progress = Number.isFinite(project.progress) ? Math.max(0, Math.min(100, project.progress)) : 0;
  const current = ready ? 3 : Math.min(2, Math.floor(progress / 34)); const sample = project.source === 'sample';
  const sourceAvailable = sample || !!project.sourceUploaded || !!videos[project.id];
  const steps = [
    { title: '등록 정보', desc: '원본·제작 목적 확인', icon: FileCheck2 },
    { title: '원본 연결', desc: sourceAvailable ? sample ? '샘플 영상' : project.sourceUploaded ? '서버에 저장된 원본' : '이 창에서 연결된 원본' : '원본 파일 연결 필요', icon: Image },
    { title: '편집 작업공간', desc: '클립·전사·맥락 검토', icon: Clapperboard },
  ];
  return <div className="processing-page">
    <Link className="back-link" to="/projects"><ArrowLeft size={16} /> 내 프로젝트</Link>
    <div className="processing-heading"><h1>{view.statusLabel}</h1><p>프로젝트 등록 상태입니다. 전사와 영상 출력의 처리 상태는 각각 확인해 주세요.</p></div>
    <div className="processing-card">
      <div className="processing-file"><div><Poster project={project} mini /></div><span><b>{project.title}</b><small>{getProjectLabel(project)} · {project.duration ? formatTime(project.duration) : '길이 확인 필요'} · {view.sourceLabel}</small></span></div>
      {failed && <p className="notice" role="alert"><CircleAlert size={16} /><span>화면 준비를 완료하지 못했어요. 다시 시작하거나 목록으로 돌아가세요.</span></p>}
      <div className="progress-heading"><span>{ready ? '화면 준비 완료' : running ? '데모 진행률' : '중단 시점'}</span><b>{progress}<small>%</small></b></div>
      <div className="progress-track" role={running || ready ? 'progressbar' : undefined} aria-label={running || ready ? '데모 화면 준비 진행률' : undefined} aria-valuenow={running || ready ? progress : undefined} aria-valuemin={running || ready ? 0 : undefined} aria-valuemax={running || ready ? 100 : undefined}><span style={{ width: progress + '%' }} /></div>
      <div className="processing-step-list">{steps.map(({ title, desc, icon: Icon }, index) => {
        const done = index < current && (index !== 1 || sourceAvailable); const active = running && index === current;
        return <div key={title} className={done ? 'done' : active ? 'current' : ''}><span className="processing-step-icon">{done ? <Check size={18} /> : <Icon size={18} />}</span><span><b>{title}</b><small>{desc}</small></span>{done ? <Check size={16} /> : active ? <span className="tiny-spinner" aria-label="데모 준비 중" /> : null}</div>;
      })}</div>
      {!sample && <p className="notice"><CircleAlert size={16} /><span>{!sourceAvailable ? '원본 파일을 연결하면 전사와 직접 편집을 시작할 수 있어요. URL에서 원본 가져오기는 지원 전입니다.' : '프로젝트에서 전사·추천·피사체 추적의 연결 상태를 확인할 수 있어요. MP4 출력은 연결 전입니다.'}</span></p>}
      <div className="processing-actions">{ready ? <button className="btn primary full" onClick={() => navigate('/projects/' + project.id)}>프로젝트 열기 <ArrowRight size={16} /></button>
        : running ? <button className="btn secondary" onClick={() => { if (updateProject(project.id, { status: 'cancelled' })) notify('화면 준비를 취소했어요', '다시 시작으로 이어갈 수 있어요.', 'info'); }}><X size={16} /> 취소</button>
        : <button className="btn primary full" onClick={() => updateProject(project.id, { status: 'processing', startedAt: Date.now(), progress: 0 })}>다시 시작 <ArrowRight size={16} /></button>}
      </div>
    </div>
  </div>;
}
