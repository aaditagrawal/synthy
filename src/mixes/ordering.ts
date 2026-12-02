import { norm } from './profile';
import type { MixOrder, MixSort, MixTrack } from './types';

const compare = (a: string | number, b: string | number) => a < b ? -1 : a > b ? 1 : 0;

/** Unknown numeric metadata sorts last in either direction; ties use catalog id. */
export function compareMixTracks(sort: Exclude<MixSort, 'mix'>, order: MixOrder = 'asc'): (a: MixTrack, b: MixTrack) => number {
  const value = (track: MixTrack): string | number | null => {
    switch (sort) {
      case 'title': return norm(track.title);
      case 'artist': return norm(track.artist || track.albumArtist);
      case 'album': return norm(track.album);
      case 'year': return track.year > 0 ? track.year : null;
      case 'playCount': return track.playCount;
      case 'lastPlayed': return track.playedAt;
      case 'rating': return track.rating;
    }
  };
  const direction = order === 'desc' ? -1 : 1;
  return (a, b) => {
    const av = value(a);
    const bv = value(b);
    if (av == null || bv == null) return av == null && bv != null ? 1 : av != null && bv == null ? -1 : compare(a.id, b.id);
    return compare(av, bv) * direction || compare(a.id, b.id);
  };
}
