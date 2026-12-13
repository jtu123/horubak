import { useEffect, useId, useRef } from 'react';
import type { ReactNode, RefObject } from 'react';
import { X } from 'lucide-react';
import '../styles/editor-tracking-dialog.css';

/** Closing the native dialog preserves its children and their tracking session. */
export function EditorTrackingDialog({ open, onClose, children, returnFocusRef }: {
  open: boolean;
  onClose: () => void;
  children: ReactNode;
  returnFocusRef?: RefObject<HTMLElement | null>;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const opener = useRef<HTMLElement | null>(null);
  const titleId = useId();

  useEffect(() => {
    const element = dialog.current;
    if (!element) return;
    if (open) {
      if (!element.open) {
        opener.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
        element.showModal();
      }
    } else if (element.open) {
      element.querySelectorAll('video').forEach(video => video.pause());
      element.close();
      const target = opener.current?.isConnected ? opener.current : returnFocusRef?.current;
      if (target?.isConnected) target.focus({ preventScroll: true });
    }
  }, [open, returnFocusRef]);

  useEffect(() => () => {
    const element = dialog.current;
    if (!element?.open) return;
    element.close();
    const target = opener.current?.isConnected ? opener.current : returnFocusRef?.current;
    if (target?.isConnected) target.focus({ preventScroll: true });
  }, [returnFocusRef]);

  return <dialog ref={dialog} className="editor-tracking-dialog" aria-labelledby={titleId}
    onCancel={event => { event.preventDefault(); onClose(); }}
    onClick={event => {
      if (event.target !== event.currentTarget) return;
      const bounds = event.currentTarget.getBoundingClientRect();
      if (event.clientX < bounds.left || event.clientX > bounds.right || event.clientY < bounds.top || event.clientY > bounds.bottom) onClose();
    }}>
    <div className="editor-tracking-dialog-heading">
      <h2 id={titleId}>인물 따라가기</h2>
      <button type="button" className="icon-button" aria-label="닫기" onClick={onClose} autoFocus><X size={18} /></button>
    </div>
    <div className="editor-tracking-dialog-content">{children}</div>
  </dialog>;
}
