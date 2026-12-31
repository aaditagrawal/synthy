import { memo, useMemo } from 'react';
import type { StyleProp, ViewStyle } from 'react-native';

import { coverArtUrl, coverCacheKey, pickCoverSize } from '@/api/urls';
import { useArtwork } from '@/artwork/hooks';
import { useLocalArt } from '@/downloads/hooks';
import { useIsOffline } from '@/downloads/network';
import { useSession } from '@/state/session';
import { CoverArt } from '@/ui/components/CoverArt';
import type { IconName } from '@/ui/icons';

import { useCachedImagePath } from './useCachedImage';

export interface CoverProps {
  coverArt: string | null | undefined;
  size?: number;
  width?: number;
  height?: number;
  radius?: number;
  round?: boolean;
  recyclingKey?: string;
  fallbackIcon?: IconName;
  priority?: 'low' | 'normal' | 'high';
  style?: StyleProp<ViewStyle>;
  accessibilityLabel?: string;
}

export interface CoverSource {
  uri: string | null;
  cacheKey: string | null;
  localUri: string | null;
}

/**
 * Artwork source for presentational ui components that take uri/cacheKey/localUri (SongRow, …). Saved offline art
 * first; offline (Offline mode or no connectivity) only art already on the device is used, so no credentialed
 * cover request is sent (parity W04); otherwise the server cover with a credential-free cache key.
 */
export function useCoverSource(coverArt: string | null | undefined, displayPt: number): CoverSource {
  const account = useSession((s) => s.account);
  const saved = useLocalArt(coverArt);
  const artwork = useArtwork(account?.id, coverArt);
  const localUri = artwork.localUri ?? saved;
  const offline = useIsOffline();
  const bucket = pickCoverSize(displayPt);
  const base = account && coverArt ? coverCacheKey(account, coverArt, bucket) : null;
  const cacheKey = base && artwork.suffix ? `${base}:${artwork.suffix}` : base;
  const cachedPath = useCachedImagePath(offline && !localUri ? cacheKey : null);
  // React Compiler does not memoize this call, and signing the URL (salt/token query pairs) ran on every render.
  const uri = useMemo(
    () => (account && coverArt && !localUri && !offline ? coverArtUrl(account, coverArt, bucket, undefined, artwork.suffix) : null),
    [account, coverArt, bucket, artwork.suffix, localUri, offline],
  );
  if (localUri) return { uri: null, cacheKey, localUri };
  if (!account || !coverArt || !cacheKey) return { uri: null, cacheKey: null, localUri: null };
  if (offline) return { uri: null, cacheKey: null, localUri: cachedPath };
  return { uri, cacheKey, localUri: null };
}

/**
 * Account-aware artwork: saved offline art first, otherwise the server cover at the smallest size
 * bucket ≥ 2.5× the display size. The credentialed URL is built at render time and never stored;
 * the cache key is credential-free (urls.ts).
 */
export const Cover = memo(function Cover({ coverArt, size = 48, width, height, ...rest }: CoverProps) {
  const source = useCoverSource(coverArt, Math.max(width ?? size, height ?? size));
  return (
    <CoverArt
      uri={source.uri}
      cacheKey={source.cacheKey}
      localUri={source.localUri}
      size={size}
      width={width}
      height={height}
      {...rest}
    />
  );
});
