// Keyboard behavior shared by dialogs, menus, tabs and sliders.

import { KeyboardEvent as ReactKeyboardEvent, RefObject, useEffect, useLayoutEffect, useRef } from 'react';

const FOCUSABLE = 'button:not(:disabled), a[href], input:not(:disabled):not([type="hidden"]):not([hidden]), select:not(:disabled), textarea:not(:disabled), [tabindex]:not([tabindex="-1"])';
const focusables = (root: Element) => [...root.querySelectorAll<HTMLElement>(FOCUSABLE)].filter((el) => el.tabIndex >= 0 && el.checkVisibility());

// Arrow keys step frames and Space plays, even right after a click on a slider
// or a button. Someone who moved the focus there with Tab means the control.
let viaTab = false;
window.addEventListener('keydown', (e) => { if (e.key === 'Tab') viaTab = true; }, true);
window.addEventListener('pointerdown', () => { viaTab = false; }, true);
export const keyboardFocus = () => viaTab;

const SLIDER_KEYS = new Set(['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown', 'Home', 'End', 'PageUp', 'PageDown']);
// On the document: after the controls' own handlers, before the app's shortcuts (on the window).
document.addEventListener('keydown', (e) => {
  if (!viaTab || e.metaKey || e.ctrlKey || e.altKey) return;
  const el = e.target as HTMLElement;
  if (el.matches?.('input[type="range"]') ? SLIDER_KEYS.has(e.key) : el.matches?.('button, a[href], [role="button"], input[type="checkbox"], input[type="color"]') && (e.key === ' ' || e.key === 'Enter')) e.stopPropagation();
});

/** onKeyDown for a row of tabs: the arrow keys move between them once the row has keyboard focus. */
export function tabKeys(e: ReactKeyboardEvent<HTMLElement>) {
  const step = { ArrowRight: 1, ArrowDown: 1, ArrowLeft: -1, ArrowUp: -1 }[e.key];
  if (!viaTab || (!step && e.key !== 'Home' && e.key !== 'End')) return;
  const tabs = [...e.currentTarget.querySelectorAll<HTMLElement>('[role="tab"], .rail-btn')];
  const i = tabs.indexOf(document.activeElement as HTMLElement);
  if (i < 0) return;
  e.preventDefault();
  e.stopPropagation();
  const next = tabs[e.key === 'Home' ? 0 : e.key === 'End' ? tabs.length - 1 : (i + step! + tabs.length) % tabs.length];
  next.focus();
  next.click();
}

// ---------------------------------------------------------------- dialogs

let cameFrom: EventTarget | null = null; // where the focus was before its last move
document.addEventListener('focusin', (e) => { cameFrom = e.relatedTarget; }, true);

const open: object[] = []; // the last one is on top and owns the keys

/**
 * Dialog keys and focus: Escape closes the top dialog, Tab stays inside it, and
 * the focus goes back to where it was. An open menu or an element with
 * data-esc inside (a value being typed, a shortcut being recorded) gets Escape first.
 */
export function useDialog(ref: RefObject<HTMLElement>, onClose?: () => void) {
  const close = useRef(onClose);
  close.current = onClose;
  useLayoutEffect(() => {
    const box = ref.current;
    if (!box) return;
    const me = {};
    // An autoFocus field has the focus by now.
    const before = (box.contains(document.activeElement) ? cameFrom : document.activeElement) as HTMLElement | null;
    open.push(me);
    if (!box.contains(document.activeElement)) box.focus({ preventScroll: true });
    const key = (e: KeyboardEvent) => {
      if (open[open.length - 1] !== me) return;
      if (e.key === 'Escape') {
        if (box.querySelector('[data-esc], .menu')) return;
        e.preventDefault();
        e.stopImmediatePropagation();
        close.current?.();
      } else if (e.key === 'Tab') {
        const all = focusables(box);
        const i = all.indexOf(document.activeElement as HTMLElement);
        if (i < 0 ? all.length : i === (e.shiftKey ? 0 : all.length - 1)) {
          e.preventDefault();
          all[e.shiftKey ? all.length - 1 : 0].focus();
        }
      }
    };
    window.addEventListener('keydown', key, true);
    return () => {
      window.removeEventListener('keydown', key, true);
      open.splice(open.indexOf(me), 1);
      // Closing by clicking something else keeps that focus.
      if (before?.isConnected && (document.activeElement === document.body || !document.activeElement?.isConnected || box.contains(document.activeElement))) before.focus({ preventScroll: true });
    };
  }, []);
}

// ---------------------------------------------------------------- menus

const MENU = '.menu, .tx-menu';
const menuIn = (el: HTMLElement | null) => (el?.matches(MENU) ? el : el?.querySelector<HTMLElement>(MENU));

/**
 * A button with a menu under or over it. Returns the ref for the wrapper that
 * holds both. While open: a press outside or Escape closes it, the up and down
 * keys move through it, and it is nudged to stay inside the window.
 */
export function useMenu<T extends HTMLElement = HTMLDivElement>(isOpen: boolean, close: () => void): RefObject<T> {
  const ref = useRef<T>(null);
  const latest = useRef(close);
  latest.current = close;
  useEffect(() => {
    if (!isOpen) return;
    const off = (e: PointerEvent) => { if (!ref.current?.contains(e.target as Node)) latest.current(); };
    const key = (e: KeyboardEvent) => {
      const menu = menuIn(ref.current);
      if (!menu) return;
      if (e.key === 'Escape') {
        if (menu.querySelector('[data-esc]')) return;
        e.preventDefault();
        e.stopImmediatePropagation();
        latest.current();
        ref.current?.querySelector<HTMLElement>('[aria-expanded]')?.focus({ preventScroll: true });
      } else if ((e.key === 'ArrowDown' || e.key === 'ArrowUp') && !(e.target as HTMLElement).matches?.('input[type="range"], select, textarea')) {
        e.preventDefault();
        e.stopImmediatePropagation();
        viaTab = true;
        const items = focusables(menu);
        const i = items.indexOf(document.activeElement as HTMLElement);
        const d = e.key === 'ArrowDown' ? 1 : -1;
        items[i < 0 ? (d > 0 ? 0 : items.length - 1) : (i + d + items.length) % items.length]?.focus();
      }
    };
    window.addEventListener('pointerdown', off, true);
    window.addEventListener('keydown', key, true);
    return () => { window.removeEventListener('pointerdown', off, true); window.removeEventListener('keydown', key, true); };
  }, [isOpen]);
  useLayoutEffect(() => {
    const menu = isOpen && menuIn(ref.current);
    if (!menu) return;
    menu.style.translate = menu.style.maxHeight = '';
    const r = menu.getBoundingClientRect();
    const dx = r.left < 8 ? 8 - r.left : r.right > innerWidth - 8 ? innerWidth - 8 - r.right : 0;
    if (dx) menu.style.translate = `${dx}px 0`;
    const tall = r.top < 8 ? r.bottom - 8 : r.bottom > innerHeight - 8 ? innerHeight - 8 - r.top : 0;
    if (tall) menu.style.maxHeight = `${tall}px`;
  });
  return ref;
}
