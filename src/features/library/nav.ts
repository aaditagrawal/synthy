// Typed navigation helpers for the browse screens.
//
// Routes that exist on disk use object hrefs so typed routes check them. Routes owned by sibling
// agents that may not be generated into .expo/types/router.d.ts yet (downloads, history, radio,
// settings, browse) go through `pushPath`, which builds the URL string and widens it to Href.

import { router, type Href } from 'expo-router';

import type { BrowseKind } from './browse';

function pushPath(path: string): void {
  router.push(path as Href);
}

export function openAlbum(id: string): void {
  router.push({ pathname: '/album/[id]', params: { id } });
}

export function openArtist(id: string): void {
  router.push({ pathname: '/artist/[id]', params: { id } });
}

export function openPlaylist(id: string): void {
  router.push({ pathname: '/playlist/[id]', params: { id } });
}

export function openGenre(name: string): void {
  router.push({ pathname: '/genre/[name]', params: { name } });
}

export function openBrowse(kind: BrowseKind, range?: { from: number; to: number }): void {
  const query = range ? `?from=${range.from}&to=${range.to}` : '';
  pushPath(`/browse/${encodeURIComponent(kind)}${query}`);
}

/** Saved positions in long tracks (parity W17). Static route next to browse/[kind]. */
export function openBookmarks(): void {
  pushPath('/browse/bookmarks');
}

/** Shared links management (parity W18). Static route next to settings/[section]. */
export function openShares(): void {
  pushPath('/settings/shares');
}

export function openLiked(): void {
  router.push('/liked');
}

export function openDownloads(): void {
  pushPath('/downloads');
}

export function openHistory(): void {
  pushPath('/history');
}

export function openRadio(): void {
  pushPath('/radio');
}

export function openSettings(section?: string): void {
  pushPath(section ? `/settings/${encodeURIComponent(section)}` : '/settings');
}

export function goBack(): void {
  if (router.canGoBack()) router.back();
  else router.replace('/(tabs)');
}
