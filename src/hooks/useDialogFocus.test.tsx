import { act, create, type ReactTestRenderer } from 'react-test-renderer';
import { afterEach, expect, it, vi } from 'vitest';
import { useDialogFocus } from './useDialogFocus';

let renderer: ReactTestRenderer | undefined;
afterEach(() => { act(() => renderer?.unmount()); renderer = undefined; vi.unstubAllGlobals(); });

function fixture(withControls = false, initiallyVisible = true, initiallyMounted = true, explicitKeyboard = false) {
  let mounted = initiallyMounted;
  const listeners = new Set<(event: KeyboardEvent) => void>();
  const frames = new Map<number, () => void>();
  const microtasks: Array<() => void> = [];
  const skipKeyboardRestoreRef = { current: false };
  let frame = 0;
  let activeElement: Element | null = null;
  class Element {
    children: Element[] = [];
    visible = true; isConnected = true; disabled = false; focus = vi.fn(() => { activeElement = this; });
    getClientRects() { return this.visible ? [{}] : []; }
    getAttribute() { return null; }
    querySelectorAll() { return this.children; }
    contains(element: Element) { return element === this || this.children.includes(element); }
  }
  const previous = new Element(); const dialog = new Element(); const close = vi.fn();
  const newerDialog = new Element();
  const body = new Element(); const documentElement = new Element(); const parentHost = new Element();
  dialog.visible = initiallyVisible;
  const first = new Element(); const last = new Element();
  if (withControls) dialog.children = [first, last];
  activeElement = explicitKeyboard ? body : previous;
  vi.stubGlobal('HTMLElement', Element); vi.stubGlobal('document', { body, documentElement, get activeElement() { return activeElement; } });
  vi.stubGlobal('window', {
    queueMicrotask: (callback: () => void) => microtasks.push(callback),
    requestAnimationFrame: (callback: () => void) => { frames.set(++frame, callback); return frame; },
    cancelAnimationFrame: (id: number) => frames.delete(id),
    addEventListener: (_type: string, listener: (event: KeyboardEvent) => void) => listeners.add(listener),
    removeEventListener: (_type: string, listener: (event: KeyboardEvent) => void) => listeners.delete(listener),
  });
  function Probe({ open = true }: { open?: boolean }) {
    const { dialogRef } = useDialogFocus<HTMLDivElement>(open, close, explicitKeyboard ? {
      keyboardLauncher: previous as unknown as HTMLButtonElement,
      returnViaParentHost: parentHost as unknown as HTMLElement,
      skipKeyboardRestoreRef,
    } : {});
    return mounted ? <div ref={dialogRef} /> : null;
  }
  act(() => { renderer = create(<Probe />, { createNodeMock: () => dialog }); });
  return { dialog, previous, newerDialog, documentElement, parentHost, close, listeners, first, last, active: () => activeElement,
    mountHost() { mounted = true; act(() => renderer!.update(<Probe />)); },
    open(value: boolean) { act(() => renderer!.update(<Probe open={value} />)); },
    skipKeyboardRestoreRef,
    microtasks() { microtasks.splice(0).forEach(callback => callback()); },
    frame() { const pending = [...frames.values()]; frames.clear(); pending.forEach(callback => callback()); },
    key(key: string, shiftKey = false) { const preventDefault = vi.fn(); listeners.forEach(listener => listener({ key, shiftKey, preventDefault } as unknown as KeyboardEvent)); return preventDefault; },
  };
}

it('leaves Tab and Escape alone while its retained screen is hidden, then resumes when visible', () => {
  const f = fixture(false, false); f.frame();
  expect(f.dialog.focus).not.toHaveBeenCalled();
  expect(f.key('Tab')).not.toHaveBeenCalled(); expect(f.key('Escape')).not.toHaveBeenCalled();
  expect(f.close).not.toHaveBeenCalled();
  f.dialog.visible = true;
  expect(f.key('Tab')).toHaveBeenCalledTimes(1); expect(f.dialog.focus).toHaveBeenCalledTimes(1);
  expect(f.key('Escape')).toHaveBeenCalledTimes(1); expect(f.close).toHaveBeenCalledTimes(1);
});

it('does not restore focus into a hidden previous screen during cleanup', () => {
  const f = fixture(); f.frame(); expect(f.dialog.focus).toHaveBeenCalledTimes(1);
  f.previous.visible = false;
  act(() => renderer!.unmount()); renderer = undefined; f.frame();
  expect(f.previous.focus).not.toHaveBeenCalled(); expect(f.listeners.size).toBe(0);
});

it('continues to restore a visible connected previous target', () => {
  const f = fixture(); f.frame();
  act(() => renderer!.unmount()); renderer = undefined; f.frame();
  expect(f.previous.focus).toHaveBeenCalledTimes(1);
});

it('keeps an initial reverse Tab inside a dialog focused on its own container', () => {
  const f = fixture(true); f.frame();
  expect(f.active() === f.dialog).toBe(true);
  expect(f.key('Tab')).not.toHaveBeenCalled();
  expect(f.key('Tab', true)).toHaveBeenCalledOnce();
  expect(f.active()).toBe(f.last);
  expect(f.key('Tab')).toHaveBeenCalledOnce();
  expect(f.active()).toBe(f.first);
});


it('owns focus before a frame so immediate hidden-screen navigation remembers the dialog', () => {
  const f = fixture(true);
  const navigationOrigin = f.active();
  // The retained form becomes hidden before the first animation frame.
  f.dialog.visible = false;
  f.frame();
  f.dialog.visible = true;
  navigationOrigin?.focus();
  expect(f.active() === f.dialog).toBe(true);
  expect(f.key('Escape')).toHaveBeenCalledOnce();
  expect(f.close).toHaveBeenCalledOnce();
});

it('cancels stale cleanup focus when the same dialog lifecycle immediately restarts', () => {
  const f = fixture(true); f.frame();
  f.open(false);
  f.open(true);
  f.frame();
  expect(f.active() === f.dialog).toBe(true);
  // A repeated setup must keep the original launcher, not the dialog itself.
  f.open(false); f.frame();
  expect(f.active() === f.previous).toBe(true);
});

it('does not let an unmounted dialog restore focus over a newly focused dialog', () => {
  const f = fixture(true); f.frame();
  act(() => renderer!.unmount()); renderer = undefined;
  f.newerDialog.focus();
  f.frame();
  expect(f.active() === f.newerDialog).toBe(true);
  expect(f.previous.focus).not.toHaveBeenCalled();
});

it('continues tracking a late-mounted host with the default contract', () => {
  const f = fixture(true, true, false);
  expect(f.active()).toBe(f.previous);
  expect(f.key('Escape')).not.toHaveBeenCalled();
  f.mountHost();
  expect(f.key('Tab')).toHaveBeenCalledOnce();
  expect(f.active()).toBe(f.first);
  expect(f.key('Escape')).toHaveBeenCalledOnce();
  expect(f.close).toHaveBeenCalledOnce();
});

it('does not take or restore focus for an opted-in missing host', () => {
  const addEventListener = vi.fn();
  const requestAnimationFrame = vi.fn();
  const onClose = vi.fn();
  vi.stubGlobal('window', { addEventListener, requestAnimationFrame });
  function PendingDialog() {
    useDialogFocus<HTMLDivElement>(true, onClose, { requireHostOnOpen: true });
    return null;
  }
  act(() => { renderer = create(<PendingDialog />); });
  expect(addEventListener).not.toHaveBeenCalled();
  act(() => { renderer?.unmount(); renderer = undefined; });
  expect(requestAnimationFrame).not.toHaveBeenCalled();
  expect(onClose).not.toHaveBeenCalled();
});

it('restores the actual keyboard launcher after the browser briefly focuses the document', () => {
  const f = fixture(true, true, true, true);
  f.open(false);
  f.documentElement.focus();
  f.microtasks();
  expect(f.active()).toBe(f.previous);
  expect(f.previous.focus).toHaveBeenCalledWith({ preventScroll: true });
});

it('restores the actual picker trigger after temporary focus on its exact parent dialog host', () => {
  const f = fixture(true, true, true, true);
  f.open(false);
  f.parentHost.focus();
  f.microtasks();
  expect(f.active()).toBe(f.previous);
});

it.each([false, true])('never overrides deliberate newer focus for an explicit keyboard launcher (%s)', (beforeClose) => {
  const f = fixture(true, true, true, true);
  if (beforeClose) f.newerDialog.focus();
  f.open(false);
  if (!beforeClose) f.newerDialog.focus();
  f.microtasks();
  expect(f.active()).toBe(f.newerDialog);
  expect(f.previous.focus).not.toHaveBeenCalled();
});

it('cancels queued keyboard restoration if the dialog opens again before the commit settles', () => {
  const f = fixture(true, true, true, true);
  f.open(false);
  f.open(true);
  f.microtasks();
  expect(f.active()).toBe(f.dialog);
  expect(f.previous.focus).not.toHaveBeenCalled();
});

it('does not return to the grid when the closing sheet intentionally opens another screen', () => {
  const f = fixture(true, true, true, true);
  f.skipKeyboardRestoreRef.current = true;
  f.open(false);
  f.documentElement.focus();
  f.microtasks();
  f.frame();
  expect(f.active()).toBe(f.documentElement);
  expect(f.previous.focus).not.toHaveBeenCalled();
});
