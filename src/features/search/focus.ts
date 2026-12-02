// The active Search tab owns its input. The dock can request focus without coupling to its view.
const listeners = new Set<() => void>();

export function requestSearchFocus(): void {
  for (const listener of listeners) listener();
}

export function onSearchFocus(listener: () => void): () => void {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}
