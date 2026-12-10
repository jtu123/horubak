import { useEffect, useId, useLayoutEffect, useRef, useState } from 'react';
import type { KeyboardEvent } from 'react';
import { createPortal } from 'react-dom';
import { Copy, MoreHorizontal, Pencil, Trash2 } from 'lucide-react';
import '../styles/clip-actions-menu.css';

interface ClipActionsMenuProps {
  title: string;
  onRename: () => void;
  onDuplicate: () => void;
  onDelete: () => void;
}

export function ClipActionsMenu({ title, onRename, onDuplicate, onDelete }: ClipActionsMenuProps) {
  const id = useId();
  const trigger = useRef<HTMLButtonElement>(null);
  const menu = useRef<HTMLDivElement>(null);
  const initialFocus = useRef<'first' | 'last'>('first');
  const [open, setOpen] = useState(false);
  const [position, setPosition] = useState<{ left: number; top: number } | null>(null);

  function close(refocus: boolean) {
    setOpen(false);
    setPosition(null);
    if (refocus) trigger.current?.focus();
  }

  function focusItem(last: boolean) {
    const items = menu.current?.querySelectorAll<HTMLButtonElement>('[role="menuitem"]');
    items?.[last ? items.length - 1 : 0]?.focus();
  }

  function show(focus: 'first' | 'last' = 'first') {
    initialFocus.current = focus;
    setPosition(null);
    setOpen(true);
  }

  useLayoutEffect(() => {
    if (!open || !menu.current || !trigger.current) return;
    const anchor = trigger.current.getBoundingClientRect();
    const bounds = menu.current.getBoundingClientRect();
    const inset = 8;
    const top = anchor.bottom + 6 + bounds.height <= window.innerHeight - inset
      ? anchor.bottom + 6 : anchor.top - bounds.height - 6;
    setPosition({
      left: Math.max(inset, Math.min(anchor.right - bounds.width, window.innerWidth - bounds.width - inset)),
      top: Math.max(inset, Math.min(top, window.innerHeight - bounds.height - inset)),
    });
  }, [open]);

  useLayoutEffect(() => {
    if (open && position) focusItem(initialFocus.current === 'last');
  }, [open, position]);

  useEffect(() => {
    if (!open) return;
    const outside = (event: Event) => {
      const target = event.target;
      if (!(target instanceof Node) || menu.current?.contains(target) || trigger.current?.contains(target)) return;
      close(false);
    };
    const escape = (event: globalThis.KeyboardEvent) => {
      if (event.key !== 'Escape') return;
      event.preventDefault();
      close(true);
    };
    const resize = () => close(false);
    const scroll = (event: Event) => {
      if (event.target instanceof Node && menu.current?.contains(event.target)) return;
      close(false);
    };
    document.addEventListener('pointerdown', outside);
    document.addEventListener('focusin', outside);
    document.addEventListener('keydown', escape);
    window.addEventListener('resize', resize);
    window.addEventListener('scroll', scroll, true);
    return () => {
      document.removeEventListener('pointerdown', outside);
      document.removeEventListener('focusin', outside);
      document.removeEventListener('keydown', escape);
      window.removeEventListener('resize', resize);
      window.removeEventListener('scroll', scroll, true);
    };
  }, [open]);

  function menuKey(event: KeyboardEvent<HTMLDivElement>) {
    if (event.key === 'Escape') {
      event.preventDefault();
      event.stopPropagation();
      close(true);
      return;
    }
    if (event.key === 'Tab') {
      // Restore the trigger first so normal Tab/Shift+Tab continue in card order.
      close(true);
      return;
    }
    if (!['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key)) return;
    event.preventDefault();
    const items = [...event.currentTarget.querySelectorAll<HTMLButtonElement>('[role="menuitem"]')];
    const current = items.indexOf(document.activeElement as HTMLButtonElement);
    const next = event.key === 'Home' ? 0 : event.key === 'End' ? items.length - 1
      : (current + (event.key === 'ArrowDown' ? 1 : -1) + items.length) % items.length;
    items[next]?.focus();
  }

  const actions = [
    { label: '이름 변경', Icon: Pencil, run: onRename },
    { label: '복제', Icon: Copy, run: onDuplicate },
    { label: '삭제', Icon: Trash2, run: onDelete },
  ];

  return <>
    <button ref={trigger} type="button" className="icon-button" aria-label={title + ' 더보기'}
      aria-haspopup="menu" aria-expanded={open} aria-controls={open ? id : undefined}
      onClick={() => open ? close(true) : show()}
      onKeyDown={event => {
        if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') return;
        event.preventDefault();
        const last = event.key === 'ArrowUp';
        if (open) focusItem(last);
        else show(last ? 'last' : 'first');
      }}><MoreHorizontal size={17} aria-hidden="true" /></button>
    {open && typeof document !== 'undefined' && createPortal(<div ref={menu} id={id}
      className="hub-clip-menu-popover" role="menu" aria-label={title + ' 작업'} onKeyDown={menuKey}
      style={{ left: position?.left ?? 0, top: position?.top ?? 0, visibility: position ? 'visible' : 'hidden' }}>
      {actions.map(({ label, Icon, run }, index) => <button type="button" key={label} role="menuitem" tabIndex={-1}
        className={index === 2 ? 'is-danger' : undefined} aria-label={title + ' ' + label}
        onClick={() => { close(true); run(); }}><Icon size={16} aria-hidden="true" /><span>{label}</span></button>)}
    </div>, document.body)}
  </>;
}
