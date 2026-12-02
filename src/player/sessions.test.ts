import { expect, test } from 'bun:test';
import { addSession, listSessions, MAX_QUEUE_SESSIONS, MAX_SESSION_ITEMS, sessionPlayback } from './sessions';
import { serializePlayback } from './persist';
import { createIdGen, createQueue } from './queue';
const playback = (seed: number, count = 3) => serializePlayback({ accountId: 'a',
  model: createQueue(Array.from({ length: count }, (_, i) => `song-${i % 2}`), { startIndex: count - 1, shuffle: true }, createIdGen(String(seed))),
  positionSec: 19, context: { kind: 'album', title: 'Album', id: 'album' }, rate: 1, changedAt: seed, session: null, now: seed });
test('W21 recent sessions are bounded, account-scoped, occurrence-preserving and explicit', () => {
  let raw: string | null = null;
  for (let i = 0; i < 20; i++) raw = addSession(raw, 'a', playback(i));
  const sessions = listSessions(raw, 'a');
  expect(sessions).toHaveLength(MAX_QUEUE_SESSIONS);
  expect(listSessions(raw, 'b')).toEqual([]);
  const restored = sessionPlayback(raw, 'a', sessions[0].id)!;
  expect(restored.positionSec).toBe(19); expect(restored.model.shuffle).toBe(true);
  expect(restored.model.items.filter(it => it.songId === 'song-0')).toHaveLength(2);
  expect(new Set(restored.model.items.map(it => it.occurrenceId)).size).toBe(3);
  expect(sessionPlayback(raw, 'b', sessions[0].id)).toBeNull();
});
test('W21 large snapshots retain the current occurrence within the per-session bound', () => {
  const raw = addSession(null, 'a', playback(1, 2044));
  const summary = listSessions(raw, 'a')[0];
  const restored = sessionPlayback(raw, 'a', summary.id)!;
  expect(restored.model.items.length).toBeLessThanOrEqual(MAX_SESSION_ITEMS);
  expect(restored.model.index).toBeGreaterThanOrEqual(0);
  expect(restored.model.index).toBeLessThan(restored.model.items.length);
  expect(listSessions('not JSON', 'a')).toEqual([]);
});
