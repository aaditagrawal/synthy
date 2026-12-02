// App-wide UI state: last active tab (persisted), toasts, generic sheets, bottom-chrome
// visibility and the notifications dot. Error toasts never auto-dismiss (prior-art a.3).

import { create } from 'zustand';

import { kv } from './storage';

export type TabKey = 'home' | 'search' | 'library' | 'profile';
export const TAB_KEYS: readonly TabKey[] = ['home', 'search', 'library', 'profile'];

export type ToastKind = 'info' | 'success' | 'error';

export interface ToastAction {
  label: string;
  onPress(): void;
}

export interface Toast {
  id: string;
  message: string;
  kind: ToastKind;
  action?: ToastAction;
  /** null = stays until dismissed. */
  durationMs: number | null;
  createdAt: number;
}

export interface ToastInput {
  message: string;
  kind?: ToastKind;
  action?: ToastAction;
  /** Default: 3 s for info/success (4.5 s with an action), sticky (null) for errors. */
  durationMs?: number | null;
}

export interface SheetState {
  name: string;
  payload?: unknown;
}

export interface UiState {
  lastTab: TabKey;
  toast: Toast | null;
  sheet: SheetState | null;
  /** Number of active requests to hide the MiniPlayer + tab bar (full-screen sheets, etc.). */
  chromeLocks: number;
  hasUnseenActivity: boolean;
  dockHeights: { tabs: number | null; chrome: number | null };
  setDockHeight(kind: 'tabs' | 'chrome', height: number): void;
  setLastTab(tab: TabKey): void;
  /** Shows a toast (replacing the current one) and returns its id. */
  showToast(t: ToastInput | string): string;
  /** Hides the toast; with an id, only if it is still the current toast. */
  hideToast(id?: string): void;
  openSheet(name: string, payload?: unknown): void;
  closeSheet(name?: string): void;
  /** Hides the bottom chrome until the returned release function is called. */
  lockChrome(): () => void;
  setUnseenActivity(unseen: boolean): void;
}

const TAB_KEY = 'beatly.lastTab';

function loadTab(): TabKey {
  const raw = kv.getSync(TAB_KEY);
  return TAB_KEYS.includes(raw as TabKey) ? (raw as TabKey) : 'home';
}

let toastSeq = 0;
let toastTimer: ReturnType<typeof setTimeout> | null = null;

function defaultDuration(t: ToastInput): number | null {
  if (t.durationMs !== undefined) return t.durationMs;
  if (t.kind === 'error') return null;
  return t.action ? 4500 : 3000;
}

export const useUi = create<UiState>()((set, get) => ({
  lastTab: loadTab(),
  toast: null,
  sheet: null,
  chromeLocks: 0,
  hasUnseenActivity: false,
  dockHeights: { tabs: null, chrome: null },
  setDockHeight(kind, height) {
    if (!Number.isFinite(height) || height <= 0 || get().dockHeights[kind] === height) return;
    set({ dockHeights: { ...get().dockHeights, [kind]: height } });
  },

  setLastTab(tab) {
    if (get().lastTab === tab) return;
    set({ lastTab: tab });
    kv.setSync(TAB_KEY, tab);
  },

  showToast(input) {
    const t: ToastInput = typeof input === 'string' ? { message: input } : input;
    const toast: Toast = {
      id: `t${++toastSeq}`,
      message: t.message,
      kind: t.kind ?? 'info',
      action: t.action,
      durationMs: defaultDuration(t),
      createdAt: Date.now(),
    };
    if (toastTimer) clearTimeout(toastTimer);
    toastTimer = null;
    set({ toast });
    if (toast.durationMs !== null) {
      toastTimer = setTimeout(() => get().hideToast(toast.id), toast.durationMs);
    }
    return toast.id;
  },

  hideToast(id) {
    const current = get().toast;
    if (!current || (id !== undefined && current.id !== id)) return;
    if (toastTimer) clearTimeout(toastTimer);
    toastTimer = null;
    set({ toast: null });
  },

  openSheet(name, payload) {
    set({ sheet: { name, payload } });
  },

  closeSheet(name) {
    const current = get().sheet;
    if (!current || (name !== undefined && current.name !== name)) return;
    set({ sheet: null });
  },

  lockChrome() {
    set({ chromeLocks: get().chromeLocks + 1 });
    let released = false;
    return () => {
      if (released) return;
      released = true;
      set({ chromeLocks: Math.max(0, get().chromeLocks - 1) });
    };
  },

  setUnseenActivity(unseen) {
    if (get().hasUnseenActivity !== unseen) set({ hasUnseenActivity: unseen });
  },
}));

/** Imperative toast API for non-React modules. */
export function showToast(t: ToastInput | string): string {
  return useUi.getState().showToast(t);
}

export function hideToast(id?: string): void {
  useUi.getState().hideToast(id);
}
