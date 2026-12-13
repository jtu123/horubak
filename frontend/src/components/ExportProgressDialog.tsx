import { useEffect, useId, useRef } from 'react';
import type { ReactNode, RefObject } from 'react';
import { Link } from 'react-router-dom';
import { Check, CircleAlert } from 'lucide-react';
import type { ClipExportStatus } from '../services/useClipExports';

export function ExportProgressDialog({ open, status, preview, onClose, onCancel, returnFocusRef, resultPath, background = false }: {
  open: boolean; status: ClipExportStatus; preview: ReactNode; onClose: () => void; onCancel: () => void;
  returnFocusRef: RefObject<HTMLButtonElement | null>; resultPath: string;
  /** 서버가 출력을 이어 가는 백그라운드 출력이면 창을 닫아도 출력은 계속된다. */
  background?: boolean;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const title = useId();
  const busy = status.state === 'rendering';
  const heading = busy ? '내보내기' : status.state === 'failed' ? 'MP4 렌더링 실패' : status.state === 'cancelled' ? 'MP4 출력을 취소했어요' : 'MP4 영상을 만들고 내려받았어요';
  useEffect(() => {
    const node = dialog.current;
    if (!node) return;
    if (open && !node.open) node.showModal();
    if (!open && node.open) { node.close(); returnFocusRef.current?.focus(); }
  }, [open, returnFocusRef]);
  useEffect(() => () => { dialog.current?.close(); }, []);
  return <dialog ref={dialog} className="clip-export-progress" aria-labelledby={title}
    onCancel={event => { event.preventDefault(); onClose(); }}>
    {open && <div className="clip-export-progress-preview" aria-hidden="true">{preview}</div>}
    <div className="clip-export-progress-copy" data-state={status.state}>
      {status.state === 'completed' ? <Check size={30} aria-hidden="true" /> : status.state === 'failed' ? <CircleAlert size={28} aria-hidden="true" /> : null}
      <h2 id={title}>{heading}</h2>
      {status.message && status.message !== heading && <p role={status.state === 'failed' ? 'alert' : 'status'}>{status.message}</p>}
      {busy && (status.progress === undefined ? <progress aria-label="MP4 출력 진행" />
        : <progress aria-label="MP4 출력 진행" value={status.progress} max={1} />)}
      {busy && background && <p className="muted">창을 닫아도 출력은 계속되며, 완료되면 결과 화면의 출력 기록에서 받을 수 있어요. 이 창이 열려 있으면 완료 즉시 내려받아요.</p>}
    </div>
    <div className="clip-export-progress-actions">
      {busy ? <>
        <button type="button" className="btn secondary" autoFocus onClick={onCancel}>영상 만들기 취소</button>
        {background && <button type="button" className="btn secondary" onClick={onClose}>창 닫기 (출력은 계속)</button>}
      </> : <>
        <button type="button" className="btn secondary" autoFocus onClick={onClose}>편집으로 돌아가기</button>
        {status.state === 'completed' && <Link className="btn primary" to={resultPath}>클립 목록</Link>}
      </>}
    </div>
  </dialog>;
}
