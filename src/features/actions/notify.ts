// Single place where this module raises toasts (src/state/ui.ts owns the toast store).

import { useUi } from '@/state/ui';

export type NotifyKind = 'info' | 'success' | 'error';

export function notify(message: string, kind: NotifyKind = 'info'): void {
  useUi.getState().showToast({ message, kind });
}
