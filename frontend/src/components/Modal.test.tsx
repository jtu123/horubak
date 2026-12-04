import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Modal } from './Modal';

const lifecycle = vi.hoisted(() => ({ effects: [] as Array<() => void | (() => void)> }));
vi.mock('react', async importOriginal => ({
  ...await importOriginal<typeof import('react')>(),
  useEffect: (effect: () => void | (() => void)) => { lifecycle.effects.push(effect); },
  useRef: <T,>(current: T) => ({ current }),
}));

function mountModal(withFallback = true) {
  const body = { name: 'body' };
  let activeElement: unknown;
  const dialog = {
    open: false,
    showModal() { this.open = true; activeElement = this; },
    close() { this.open = false; activeElement = body; },
  };
  // Model the platform boundary: detached or modal-inert elements cannot receive focus.
  const focusable = () => ({
    isConnected: true,
    focus() { if (this.isConnected && !dialog.open) activeElement = this; },
  });
  const trigger = focusable();
  const fallback = focusable();
  activeElement = trigger;
  vi.stubGlobal('document', { get activeElement() { return activeElement; } });
  const props = {
    title: '클립 이름 변경', children: null, onClose: () => {},
    fallbackFocusRef: withFallback ? { current: fallback as unknown as HTMLElement } : undefined,
  };
  const element = Modal(props);
  element.props.ref.current = dialog;
  const cleanup = lifecycle.effects[0]();
  if (!cleanup) throw new Error('Modal did not register its unmount cleanup');
  return { trigger, fallback, body, dialog, unmount: cleanup, get activeElement() { return activeElement; } };
}

beforeEach(() => { lifecycle.effects = []; });
afterEach(() => { vi.unstubAllGlobals(); });

describe('Modal focus restoration', () => {
  it('focuses the live search input after a filtered rename removes the opening button', () => {
    const modal = mountModal();
    modal.trigger.isConnected = false;
    modal.unmount();
    expect(modal.activeElement).toBe(modal.fallback);
    expect(modal.dialog.open).toBe(false);
  });

  it('keeps focus on the opening button when it remains after saving or cancelling', () => {
    const modal = mountModal();
    modal.unmount();
    expect(modal.activeElement).toBe(modal.trigger);
  });

  it('preserves opening-button restoration for callers without a fallback', () => {
    const modal = mountModal(false);
    modal.unmount();
    expect(modal.activeElement).toBe(modal.trigger);
  });

  it('does not focus a detached fallback when the page also disappears', () => {
    const modal = mountModal();
    modal.trigger.isConnected = false;
    modal.fallback.isConnected = false;
    modal.unmount();
    expect(modal.activeElement).toBe(modal.body);
  });
});
