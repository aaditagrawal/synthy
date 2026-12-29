import { describe, expect, test } from 'bun:test';

import { createAnnotationController, type AnnotationEffects } from './annotations';
import {
  actionsForPlayer,
  albumActionItems,
  artistActionItems,
  clampRating,
  isPlaylistEditable,
  playlistActionItems,
  queuedMessage,
  songActionItems,
  type SongActionState,
} from './items';

const base: SongActionState = {
  starred: false,
  likePending: false,
  rating: 0,
  download: null,
  hasAlbum: true,
  hasArtist: true,
  playlistEditable: false,
  isCurrent: false,
  online: true,
  shareEnabled: true,
};

const keys = (s: Partial<SongActionState>) => songActionItems({ ...base, ...s }).map((i) => i.key);

describe('song action items', () => {
  test('default order', () => {
    expect(keys({})).toEqual([
      'playNext',
      'addToQueue',
      'addToPlaylist',
      'like',
      'rate',
      'download',
      'goAlbum',
      'goArtist',
      'startRadio',
      'mixFrom',
      'share',
      'info',
    ]);
  });
  test('context-specific items', () => {
    expect(keys({ playlistEditable: true })).toContain('removeFromPlaylist');
    expect(keys({ queueIndex: 3 })).toContain('removeFromQueue');
    expect(keys({ queueIndex: 3, isCurrent: true })).not.toContain('removeFromQueue');
    expect(keys({ isCurrent: true })).not.toContain('playNext');
    expect(keys({ download: 'ready' })).toContain('removeDownload');
    expect(keys({ download: 'downloading' })).toContain('cancelDownload');
    expect(keys({ shareEnabled: false })).not.toContain('share');
    expect(keys({ hasAlbum: false })).not.toContain('goAlbum');
  });
  test('labels reflect confirmed state and pending', () => {
    const liked = songActionItems({ ...base, starred: true }).find((i) => i.key === 'like')!;
    expect(liked.label).toBe('Unlike');
    expect(liked.active).toBe(true);
    const pending = songActionItems({ ...base, likePending: true }).find((i) => i.key === 'like')!;
    expect(pending.disabled).toBe(true);
    expect(pending.hint).toBe('Saving…');
    expect(songActionItems({ ...base, rating: 4 }).find((i) => i.key === 'rate')!.label).toBe('Rated 4 of 5');
  });
  test('offline disables server writes but keeps local actions', () => {
    const items = songActionItems({ ...base, online: false });
    expect(items.find((i) => i.key === 'addToPlaylist')!.disabled).toBe(true);
    expect(items.find((i) => i.key === 'like')!.disabled).toBe(true);
    expect(items.find((i) => i.key === 'addToQueue')!.disabled).toBeFalsy();
    expect(items.find((i) => i.key === 'mixFrom')!.disabled).toBeFalsy();
  });
});

describe('collection action items', () => {
  const c = { starred: false, likePending: false, rating: 0, pinned: false, downloading: false, online: true, shareEnabled: true, empty: false };
  test('a room owned elsewhere disables edits without disabling playlist actions or queue replacement', () => {
    for (const items of [songActionItems({ ...base, queueIndex: 2 }), albumActionItems({ ...c, hasArtist: false }),
      artistActionItems(c), playlistActionItems({ ...c, editable: true })]) {
      expect(actionsForPlayer(items, false)).toBe(items);
      const remote = actionsForPlayer(items, true);
      for (const item of remote) {
        if (['playNext', 'addToQueue', 'removeFromQueue'].includes(item.key)) {
          expect(item.disabled).toBe(true);
          expect(item.hint).toBe('Shared queue');
        } else expect(item).toBe(items.find(i => i.key === item.key)!);
      }
    }
  });
  test('queue feedback uses only the confirmed count', () => {
    expect(queuedMessage(0, true)).toBeNull();
    expect(queuedMessage(0, false)).toBeNull();
    expect(queuedMessage(Number.NaN, false)).toBeNull();
    expect(queuedMessage(1, true)).toBe('Playing next');
    expect(queuedMessage(2, false)).toBe('Added 2 songs to queue');
  });
  test('album', () => {
    const k = albumActionItems({ ...c, hasArtist: true }).map((i) => i.key);
    expect(k.slice(0, 4)).toEqual(['play', 'shuffle', 'playNext', 'addToQueue']);
    expect(k).toContain('goArtist');
    expect(albumActionItems({ ...c, pinned: true, hasArtist: false }).map((i) => i.key)).toContain('removeDownload');
  });
  test('artist uses Follow wording', () => {
    expect(artistActionItems({ ...c }).find((i) => i.key === 'like')!.label).toBe('Follow');
    expect(artistActionItems({ ...c, starred: true }).find((i) => i.key === 'like')!.label).toBe('Unfollow');
  });
  test('playlist Like and Rate are offered with confirmed state (W09)', () => {
    const items = playlistActionItems({ ...c, editable: false, starred: true, rating: 3 });
    const like = items.find((i) => i.key === 'like')!;
    expect(like.label).toBe('Unlike');
    expect(like.active).toBe(true);
    expect(items.find((i) => i.key === 'rate')!.label).toBe('Rated 3 of 5');
    const offline = playlistActionItems({ ...c, editable: true, online: false });
    expect(offline.find((i) => i.key === 'like')!.disabled).toBe(true);
    expect(offline.find((i) => i.key === 'rate')!.disabled).toBe(true);
  });
  test('radio stays available offline (downloaded fallback)', () => {
    const r = songActionItems({ ...base, online: false }).find((i) => i.key === 'startRadio')!;
    expect(r.disabled).toBe(false);
    expect(r.hint).toBe('From downloads');
    expect(albumActionItems({ ...c, hasArtist: true, empty: true }).find((i) => i.key === 'startRadio')!.disabled).toBe(true);
  });
  test('playlist rename only when editable', () => {
    expect(playlistActionItems({ ...c, editable: false }).map((i) => i.key)).not.toContain('rename');
    expect(playlistActionItems({ ...c, editable: true }).map((i) => i.key)).toContain('rename');
  });
  test('playlist delete only when editable; add to another playlist offered', () => {
    expect(playlistActionItems({ ...c, editable: false }).map((i) => i.key)).not.toContain('delete');
    const owned = playlistActionItems({ ...c, editable: true });
    expect(owned.find((i) => i.key === 'delete')?.destructive).toBe(true);
    expect(owned.map((i) => i.key)).toContain('addToPlaylist');
  });
  test('share disabled with a reason when the server turned sharing off', () => {
    const off = albumActionItems({ ...c, hasArtist: true, shareOff: true }).find((i) => i.key === 'share');
    expect(off?.disabled).toBe(true);
    expect(off?.hint).toBe('Off on this server');
  });
  test('editability rules', () => {
    expect(isPlaylistEditable({ owner: 'me', readonly: false }, 'me')).toBe(true);
    // prior-art a.10: `readonly` counts only when present and not exactly false.
    expect(isPlaylistEditable({ owner: 'me' }, 'me')).toBe(true);
    expect(isPlaylistEditable({ owner: 'me', readonly: 'yes' as unknown as boolean }, 'me')).toBe(false);
    expect(isPlaylistEditable({ owner: 'me', readonly: true }, 'me')).toBe(false);
    expect(isPlaylistEditable({ owner: 'you', readonly: false }, 'me')).toBe(false);
    expect(isPlaylistEditable({ owner: '', readonly: false }, 'me')).toBe(false);
    expect(isPlaylistEditable(null, 'me')).toBe(false);
    expect(clampRating(7)).toBe(5);
    expect(clampRating(-1)).toBe(0);
    expect(clampRating(Number.NaN)).toBe(0);
  });
});

function fakeEffects(fail = false) {
  const calls: string[] = [];
  const persisted: string[] = [];
  const session = { scope: 'A#1' as string | null };
  let release: () => void = () => {};
  const gate = new Promise<void>((r) => (release = r));
  const effects: AnnotationEffects = {
    star: async (k, id) => {
      calls.push(`star:${k}:${id}`);
      await gate;
      if (fail) throw new Error('offline');
    },
    unstar: async (k, id) => {
      calls.push(`unstar:${k}:${id}`);
      await gate;
      if (fail) throw new Error('offline');
    },
    setRating: async (id, r) => {
      calls.push(`rate:${id}:${r}`);
      if (fail) throw new Error('offline');
    },
    persistStar: async (k, id, at) => {
      persisted.push(`${session.scope}:star:${k}:${id}:${at ? 'on' : 'off'}`);
    },
    persistRating: async (k, id, r) => {
      persisted.push(`${session.scope}:rate:${k}:${id}:${r}`);
    },
    now: () => new Date('2026-10-25T00:00:00Z'),
    scope: () => session.scope,
  };
  return { effects, calls, release, persisted, session };
}

describe('annotation controller', () => {
  test('coalesces taps and confirms only after ok', async () => {
    const f = fakeEffects();
    const c = createAnnotationController(f.effects);
    const p1 = c.toggleStar('song', 's1', false);
    const p2 = c.toggleStar('song', 's1', false);
    expect(c.isPending('song', 's1')).toBe(true);
    expect(c.isStarred('song', 's1', false)).toBe(false); // not confirmed yet
    f.release();
    expect(await p1).toBe(true);
    expect(await p2).toBe(true);
    expect(f.calls).toEqual(['star:song:s1']);
    expect(c.isPending('song', 's1')).toBe(false);
    expect(c.isStarred('song', 's1', false)).toBe(true);
    expect(c.store.getState().starred['song:s1']).toBe('2026-10-25T00:00:00.000Z');
  });
  test('failed write keeps previous state', async () => {
    const f = fakeEffects(true);
    const c = createAnnotationController(f.effects);
    const p = c.toggleStar('album', 'a1', true);
    f.release();
    await expect(p).rejects.toThrow('offline');
    expect(c.isStarred('album', 'a1', true)).toBe(true);
    expect(c.isPending('album', 'a1')).toBe(false);
  });
  test('rating is clamped and confirmed', async () => {
    const f = fakeEffects();
    const c = createAnnotationController(f.effects);
    await c.setRating('song', 's1', 9);
    expect(f.calls).toEqual(['rate:s1:5']);
    expect(c.ratingOf('song', 's1', 0)).toBe(5);
    expect(c.ratingOf('song', 's2', 3)).toBe(3);
  });
});

describe('annotation account scope (F02)', () => {
  test("a completion for account A never touches account B", async () => {
    const f = fakeEffects();
    const c = createAnnotationController(f.effects);
    const p = c.toggleStar('song', 's1', false);
    expect(c.isPending('song', 's1')).toBe(true);
    f.session.scope = 'B#2'; // sign out of A, sign into B (same server, same song ids)
    f.release();
    expect(await p).toBe(false);
    expect(f.persisted).toEqual([]);
    expect(c.isStarred('song', 's1', false)).toBe(false);
    expect(c.isPending('song', 's1')).toBe(false);
    expect(c.store.getState().scope).toBe('B#2');
  });
  test("B's first tap uses B's known state, not A's override", async () => {
    const f = fakeEffects();
    const c = createAnnotationController(f.effects);
    f.release();
    await c.toggleStar('song', 's1', false); // A likes s1
    expect(c.isStarred('song', 's1', false)).toBe(true);
    f.session.scope = 'B#2';
    expect(c.isStarred('song', 's1', false)).toBe(false);
    await c.toggleStar('song', 's1', false);
    expect(f.calls).toEqual(['star:song:s1', 'star:song:s1']);
    expect(f.persisted).toEqual(['A#1:star:song:s1:on', 'B#2:star:song:s1:on']);
  });
  test('ratings follow the same boundary', async () => {
    const f = fakeEffects();
    const c = createAnnotationController(f.effects);
    const p = c.setRating('album', 'a1', 4);
    f.session.scope = null; // signed out while pending
    expect(await p).toBe(false);
    expect(f.persisted).toEqual([]);
  });
  test('signed out writes are refused without contacting the server', async () => {
    const f = fakeEffects();
    f.session.scope = null;
    const c = createAnnotationController(f.effects);
    await expect(c.toggleStar('song', 's1', false)).rejects.toThrow('Sign in');
    expect(f.calls).toEqual([]);
  });
  test('a finished sync supersedes older overrides but keeps playlists and pending writes', async () => {
    const f = fakeEffects();
    const c = createAnnotationController(f.effects);
    f.release();
    await c.toggleStar('song', 's1', false);
    await c.toggleStar('playlist', 'p1', false);
    await c.setRating('song', 's1', 3);
    c.reconcile(Date.now() + 1);
    expect(c.isStarred('song', 's1', false)).toBe(false); // the refreshed row decides now
    expect(c.ratingOf('song', 's1', 0)).toBe(0);
    expect(c.isStarred('playlist', 'p1', false)).toBe(true);
    c.reconcile(0);
    expect(c.isStarred('playlist', 'p1', false)).toBe(true);
  });
});
