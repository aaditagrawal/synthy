import { describe, expect, test } from 'bun:test';

import {
  buildHomeItems,
  fillShelf,
  HOME_SESSIONS,
  homeItemType,
  isLoadedSession,
  recentSessionsShelf,
  SECTION_RHYTHM,
  sectionInsets,
  shouldOfferRemoteQueue,
  type HomeData,
} from './sections';

type X = { id: string };
const ids = (...xs: string[]): X[] => xs.map((id) => ({ id }));

function data(over: Partial<HomeData<X, X, X, X>> = {}): HomeData<X, X, X, X> {
  return {
    trending: [],
    recent: [],
    daily: { songs: [], message: null, ready: false },
    mixes: [],
    newest: [],
    playlists: [],
    rediscover: [],
    random: [],
    ...over,
  };
}

describe('fillShelf', () => {
  test('primary first, then fill, deduped and capped', () => {
    expect(fillShelf(ids('a', 'b'), ids('b', 'c', 'd'), 3).map((x) => x.id)).toEqual(['a', 'b', 'c']);
    expect(fillShelf([], ids('x'), 5).map((x) => x.id)).toEqual(['x']);
    expect(fillShelf(ids('a'), [], 0)).toEqual([]);
  });
});

describe('buildHomeItems', () => {
  test('empty library produces nothing (no fake rows)', () => {
    expect(buildHomeItems(data())).toEqual([]);
  });

  test('orders sections per the design and flattens songs', () => {
    const items = buildHomeItems(
      data({
        trending: ids('t1'),
        recent: ids('r1'),
        daily: { songs: ids('s1', 's2'), message: null, ready: true },
        mixes: ids('m1'),
        newest: ids('n1'),
        playlists: ids('p1'),
        rediscover: ids('d1'),
        random: ids('x1'),
      }),
    );
    expect(items.map((i) => i.key)).toEqual([
      'h:recent',
      'c:recent',
      'h:daily',
      's:daily:s1:0',
      's:daily:s2:1',
      'h:mixes',
      'c:mixes',
      'h:newest',
      'c:newest',
      'h:playlists',
      'c:playlists',
      'h:rediscover',
      'c:rediscover',
      'h:random',
      'c:random',
    ]);
    const song = items.find((i) => i.type === 'song');
    expect(song?.type === 'song' && song.queue).toEqual(['s1', 's2']);
    const daily = items.find((i) => i.key === 'h:daily');
    expect(daily?.type === 'section' && daily.action).toBe('playAll');
  });

  test('does not present private listening counts as public trends', () => {
    expect(buildHomeItems(data({ trending: ids('same'), recent: ids('same') })).map(i => i.key))
      .toEqual(['h:recent', 'c:recent']);
  });

  test('daily mixtape explains an empty result once computed', () => {
    const items = buildHomeItems(data({ daily: { songs: [], message: 'Connect your music to make a mix.', ready: true } }));
    expect(items.map((i) => i.type)).toEqual(['section', 'note']);
  });

  test('a mixes scope caption sits between the header and the carousel', () => {
    const items = buildHomeItems(data({ mixes: ids('m1'), mixesNote: 'Offline: mixes use downloaded songs only.' }));
    expect(items.map((i) => i.key)).toEqual(['h:mixes', 'n:mixes', 'c:mixes']);
    expect(buildHomeItems(data({ mixes: ids('m1'), mixesNote: null })).map((i) => i.key)).toEqual(['h:mixes', 'c:mixes']);
  });

  test('recent sessions sit after the mixes and are omitted when there are none', () => {
    const items = buildHomeItems(data({ mixes: ids('m1'), sessions: ids('q1'), newest: ids('n1') }));
    expect(items.map((i) => i.key)).toEqual(['h:mixes', 'c:mixes', 'h:sessions', 'c:sessions', 'h:newest', 'c:newest']);
    const header = items.find((i) => i.key === 'h:sessions');
    expect(header?.type === 'section' && header.seeAll).toBeNull();
    expect(buildHomeItems(data({ sessions: [] }))).toEqual([]);
  });

  test('item types separate carousel variants', () => {
    expect(homeItemType({ type: 'albums', variant: 'tall' })).toBe('albums:tall');
    expect(homeItemType({ type: 'song' })).toBe('song');
  });
});

describe('recentSessionsShelf', () => {
  const session = (id: string, songCount = 5, title = `Album ${id}`) => ({ id, songCount, title });
  const none = { head: null, length: 0, title: null };
  test('keeps newest first and caps at three', () => {
    const list = ['a', 'b', 'c', 'd', 'e'].map((id) => session(id));
    expect(recentSessionsShelf(list, none).map((s) => s.id)).toEqual(['a', 'b', 'c']);
    expect(HOME_SESSIONS).toBe(3);
  });

  test('hides the queue that is loaded right now and empty snapshots', () => {
    const list = [session('a'), session('b', 0), session('c')];
    expect(recentSessionsShelf(list, { head: 'a', length: 9, title: 'Other' }).map((s) => s.id)).toEqual(['c']);
  });

  test('a resumed, truncated snapshot is recognised by size and name', () => {
    const list = [session('a', 500, 'Shuffle all'), session('b')];
    expect(recentSessionsShelf(list, { head: 'z', length: 500, title: 'Shuffle all' }).map((s) => s.id)).toEqual(['b']);
    expect(isLoadedSession(session('a'), none)).toBe(false);
  });
});

describe('shouldOfferRemoteQueue', () => {
  const offer = { songIds: ['a'], changedAt: '2026-10-25T10:00:00.123456Z' };
  test('newer non-empty queue is offered', () => {
    expect(shouldOfferRemoteQueue(offer, Date.parse('2026-10-25T09:00:00Z'), null)).toBe(true);
    expect(shouldOfferRemoteQueue(offer, null, null)).toBe(true);
  });
  test('older, empty, unparseable or dismissed queues are not', () => {
    expect(shouldOfferRemoteQueue(offer, Date.parse('2026-10-25T11:00:00Z'), null)).toBe(false);
    expect(shouldOfferRemoteQueue({ ...offer, songIds: [] }, null, null)).toBe(false);
    expect(shouldOfferRemoteQueue({ ...offer, changedAt: 'x' }, null, null)).toBe(false);
    expect(shouldOfferRemoteQueue(offer, null, offer.changedAt)).toBe(false);
    expect(shouldOfferRemoteQueue(null, null, null)).toBe(false);
  });
});

describe('sectionInsets', () => {
  const items = [
    { type: 'section' },
    { type: 'albums', shelf: 'trending' },
    { type: 'section' },
    { type: 'albums', shelf: 'recent' },
    { type: 'section' },
    { type: 'song' },
    { type: 'section' },
    { type: 'note' },
    { type: 'section' },
  ];
  test('first header hugs the greeting, later ones use the section gap', () => {
    expect(sectionInsets(items, 0).top).toBe(SECTION_RHYTHM.firstTop);
    expect(sectionInsets(items, 2).top).toBe(SECTION_RHYTHM.top);
  });
  test('space below depends on the content that follows', () => {
    expect(sectionInsets(items, 0).bottom).toBe(SECTION_RHYTHM.belowRail);
    expect(sectionInsets(items, 2).bottom).toBe(SECTION_RHYTHM.belowRecent);
    expect(sectionInsets(items, 4).bottom).toBe(SECTION_RHYTHM.belowSongs);
    expect(sectionInsets(items, 6).bottom).toBe(SECTION_RHYTHM.belowNote);
    expect(sectionInsets(items, 8).bottom).toBe(0);
  });

});
