import { Image } from 'expo-image';
import { memo, useEffect, useState } from 'react';
import type { StyleProp, ViewStyle } from 'react-native';

import { coverArtUrl, coverCacheKey, pickCoverSize } from '@/api/urls';
import { useArtwork } from '@/artwork/hooks';
import { useArtworkStore } from '@/artwork/runtime';
import { useIsOffline, useLocalArt } from '@/downloads';
import { useSession } from '@/state/session';
import { CoverArt } from '@/ui';

/** Credentialed cover URL + stable cache key for a Subsonic cover id (built at render, never stored). */
export function useCoverSource(coverArt: string | null | undefined, size: number): { uri: string; cacheKey: string } | null {
  const account = useSession((s) => s.account);
  const artwork = useArtwork(account?.id, coverArt);
  if (!account || !coverArt) return null;
  const bucket = pickCoverSize(size);
  const base = coverCacheKey(account, coverArt, bucket);
  return { uri: artwork.localUri ?? coverArtUrl(account, coverArt, bucket, undefined, artwork.suffix), cacheKey: artwork.suffix ? `${base}:${artwork.suffix}` : base };
}

/** Absolute credential-free image URL (artist images) with an account-scoped cache key. */
export function useImageSource(uri: string | null | undefined): { uri: string; cacheKey: string } | null {
  const accountId = useSession((s) => s.account?.id);
  const epoch = useArtworkStore(s => s.accountId === accountId ? s.epoch : '');
  if (!uri || !accountId) return null;
  return { uri, cacheKey: `${accountId}:img:${epoch}:${uri.replace(/[?#].*$/, '')}` };
}

/** Cover id first, then an absolute image URL (artist images). */
export function useArtSource(coverArt: string | null | undefined, uri: string | null | undefined, size: number) {
  const cover = useCoverSource(coverArt, size);
  const image = useImageSource(cover ? null : uri);
  return cover ?? image;
}

/** What CoverArt / SongRow / SquareCard need: a saved file, or a remote URL with its cache key. */
export interface ArtSource {
  uri: string | null;
  cacheKey: string | null;
  localUri: string | null;
}

const NO_ART: ArtSource = { uri: null, cacheKey: null, localUri: null };

/** The expo-image disk-cache file for `cacheKey` (resolved only while `cacheKey` is set). */
function useCachedImageFile(cacheKey: string | null | undefined): string | null {
  const [found, setFound] = useState<{ key: string; path: string | null } | null>(null);
  useEffect(() => {
    if (!cacheKey) return;
    let live = true;
    Image.getCachePathAsync(cacheKey)
      .then((path) => {
        if (live) setFound({ key: cacheKey, path: path ? (path.startsWith('/') ? `file://${path}` : path) : null });
      })
      .catch(() => {
        if (live) setFound({ key: cacheKey, path: null });
      });
    return () => {
      live = false;
    };
  }, [cacheKey]);
  return cacheKey && found?.key === cacheKey ? found.path : null;
}

/**
 * Prefer artwork already resolved to a local URI, then artwork saved with downloads. Offline mode
 * can also show the image cache file. If no local image exists, use the placeholder until online.
 */
export function useArt(coverArt: string | null | undefined, uri: string | null | undefined, size: number): ArtSource {
  const localArt = useLocalArt(coverArt);
  const offline = useIsOffline();
  const remote = useArtSource(coverArt, uri, size);
  const cached = useCachedImageFile(offline && !localArt ? remote?.cacheKey : null);
  if (remote && /^(file:|blob:)/.test(remote.uri)) return { uri: null, cacheKey: remote.cacheKey, localUri: remote.uri };
  if (localArt) return { uri: null, cacheKey: remote?.cacheKey ?? null, localUri: localArt };
  if (offline) return cached ? { uri: null, cacheKey: null, localUri: cached } : NO_ART;
  return remote ? { uri: remote.uri, cacheKey: remote.cacheKey, localUri: null } : NO_ART;
}

export const Cover = memo(function Cover({
  coverArt,
  size,
  radius = 6,
  round,
  uri,
  recyclingKey,
  style,
  accessibilityLabel,
}: {
  coverArt?: string | null;
  size: number;
  radius?: number;
  round?: boolean;
  /** Absolute, credential-free image URL (artist images) used when there is no cover id. */
  uri?: string | null;
  recyclingKey?: string;
  style?: StyleProp<ViewStyle>;
  accessibilityLabel?: string;
}) {
  const source = useArt(coverArt, uri, size);
  return (
    <CoverArt
      uri={source.uri}
      cacheKey={source.cacheKey}
      localUri={source.localUri}
      size={size}
      radius={radius}
      round={round}
      recyclingKey={recyclingKey ?? source.cacheKey ?? source.localUri}
      fallbackIcon={round ? 'artist' : 'music'}
      style={style}
      accessibilityLabel={accessibilityLabel}
    />
  );
});
