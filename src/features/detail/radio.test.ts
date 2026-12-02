import { describe, expect, test } from 'bun:test';

import { SubsonicError } from '@/api/errors';
import type { InternetRadioStation } from '@/api/types';

import {
  RADIO_COPY,
  RadioWriteError,
  createStation,
  deleteStation,
  draftFrom,
  findCreated,
  isDefinitiveRejection,
  isPlayableStreamUrl,
  matchesValues,
  normalizeHomepage,
  radioStatus,
  radioStatusLabel,
  sameRevision,
  sortStations,
  stationCache,
  stationCountLabel,
  stationHost,
  stationPressAction,
  stationSubtitle,
  updateStation,
  validateDraft,
  type RadioApi,
} from './radio';

const st = (id: string, name: string, streamUrl = `https://radio.example/${id}`, homePageUrl?: string): InternetRadioStation =>
  homePageUrl ? { id, name, streamUrl, homePageUrl } : { id, name, streamUrl };

describe('isPlayableStreamUrl', () => {
  test('accepts http(s) with a host', () => {
    expect(isPlayableStreamUrl('https://ice1.somafm.com/groovesalad-128-mp3')).toBe(true);
    expect(isPlayableStreamUrl(' http://radio.lan:8000/stream ')).toBe(true);
    expect(isPlayableStreamUrl('HTTP://EXAMPLE.COM')).toBe(true);
  });
  test('rejects everything else', () => {
    for (const u of ['', null, undefined, 'ftp://x.com/a', 'https://', 'https:///path', 'radio.example/x', 'http://a b.com', 'javascript:alert(1)']) {
      expect(isPlayableStreamUrl(u)).toBe(false);
    }
  });
});

describe('stationHost', () => {
  test('host without www, default ports or credentials', () => {
    expect(stationHost('https://ice1.somafm.com/groovesalad-128-mp3')).toBe('ice1.somafm.com');
    expect(stationHost('http://www.Radio.example:80/live?x=1')).toBe('radio.example');
    expect(stationHost('https://radio.example:443')).toBe('radio.example');
    expect(stationHost('http://radio.lan:8000/stream')).toBe('radio.lan:8000');
    expect(stationHost('https://user:secret@stream.example/a')).toBe('stream.example');
    expect(stationHost('http://a@b:c@stream.example#frag')).toBe('stream.example');
  });
  test('empty for unparseable input', () => {
    expect(stationHost('')).toBe('');
    expect(stationHost(undefined)).toBe('');
    expect(stationHost('not a url')).toBe('');
  });
  test('subtitle falls back honestly', () => {
    expect(stationSubtitle({ streamUrl: 'https://x.example/a' })).toBe('x.example');
    expect(stationSubtitle({ streamUrl: 'nope' })).toBe('No playable stream address');
  });
});

describe('normalizeHomepage', () => {
  test('keeps http(s) and adds https to bare hosts', () => {
    expect(normalizeHomepage('https://somafm.com/')).toBe('https://somafm.com/');
    expect(normalizeHomepage(' somafm.com ')).toBe('https://somafm.com');
    expect(normalizeHomepage('radio.example:8000/about')).toBe('https://radio.example:8000/about');
  });
  test('rejects unsafe or junk values', () => {
    for (const u of ['', '  ', null, 'javascript:alert(1)', 'file:///etc/passwd', 'intent://x#Intent;end', 'mailto:a@b.com', 'localhost', 'two words.com', 'https://']) {
      expect(normalizeHomepage(u)).toBeNull();
    }
  });
});

describe('list helpers', () => {
  test('sortStations orders by name, case/accent-insensitive and numeric, without mutating', () => {
    const input = [st('3', 'radio 10'), st('1', 'Éclectique'), st('2', 'Radio 9'), st('4', 'eclectique')];
    const out = sortStations(input);
    expect(out.map((s) => s.id)).toEqual(['1', '4', '2', '3']);
    expect(input[0]!.id).toBe('3');
  });
  test('count label', () => {
    expect(stationCountLabel(1)).toBe('1 station');
    expect(stationCountLabel(0)).toBe('0 stations');
    expect(stationCountLabel(1200)).toBe('1,200 stations');
  });
  test('cache stores a sorted copy per account', () => {
    stationCache.clear();
    const sorted = stationCache.set('acc', [st('2', 'B'), st('1', 'A')], 5);
    expect(sorted.map((s) => s.id)).toEqual(['1', '2']);
    expect(stationCache.get('acc')).toEqual({ stations: sorted, fetchedAt: 5 });
    expect(stationCache.get('other')).toBeUndefined();
    stationCache.clear('acc');
    expect(stationCache.get('acc')).toBeUndefined();
  });
});

describe('radioStatus', () => {
  const base = { liveStream: { id: 's1' }, isPlaying: false, playIntent: false, error: null };
  test('derives confirmed state', () => {
    expect(radioStatus({ ...base, liveStream: null }, 's1')).toBe('idle');
    expect(radioStatus(base, 's2')).toBe('idle');
    expect(radioStatus({ ...base, isPlaying: true, playIntent: true }, 's1')).toBe('playing');
    expect(radioStatus({ ...base, playIntent: true }, 's1')).toBe('loading');
    expect(radioStatus(base, 's1')).toBe('paused');
    expect(radioStatus({ ...base, error: 'x' }, 's1')).toBe('error');
    expect(radioStatus({ ...base, playIntent: true, error: 'x' }, 's1')).toBe('error');
    // A stale error from before the stream recovered does not hide audible audio.
    expect(radioStatus({ ...base, isPlaying: true, playIntent: true, error: 'x' }, 's1')).toBe('playing');
    expect(radioStatus({ ...base, isPlaying: true })).toBe('playing');
  });
  test('labels', () => {
    expect(radioStatusLabel('loading')).toBe('Connecting…');
    expect(radioStatusLabel('idle')).toBe('');
  });
});

describe('validateDraft', () => {
  test('trims and normalizes', () => {
    const r = validateDraft({ name: '  Groove Salad ', streamUrl: ' https://ice1.somafm.com/gs ', homepageUrl: 'somafm.com' });
    expect(r).toEqual({ ok: true, value: { name: 'Groove Salad', streamUrl: 'https://ice1.somafm.com/gs', homepageUrl: 'https://somafm.com' } });
  });
  test('omits an empty homepage', () => {
    const r = validateDraft({ name: 'A', streamUrl: 'http://a.example/s', homepageUrl: '  ' });
    expect(r).toEqual({ ok: true, value: { name: 'A', streamUrl: 'http://a.example/s' } });
  });
  test('reports each invalid field', () => {
    const r = validateDraft({ name: ' ', streamUrl: 'radio.example/x', homepageUrl: 'javascript:alert(1)' });
    expect(r.ok).toBe(false);
    if (!r.ok) {
      expect(r.errors.name).toBe('Enter a name.');
      expect(r.errors.streamUrl).toBe('Use an address that starts with http:// or https://.');
      expect(r.errors.homepageUrl).toBe('Use a web address, or leave this empty.');
    }
    const empty = validateDraft({ name: 'x'.repeat(201), streamUrl: '', homepageUrl: '' });
    expect(empty.ok).toBe(false);
    if (!empty.ok) {
      expect(empty.errors.name).toBe('Use 200 characters or fewer.');
      expect(empty.errors.streamUrl).toBe('Enter the stream address.');
      expect(empty.errors.homepageUrl).toBeUndefined();
    }
  });
  test('draftFrom fills from a station', () => {
    expect(draftFrom(null)).toEqual({ name: '', streamUrl: '', homepageUrl: '' });
    expect(draftFrom(st('1', 'A', 'https://a.example', 'https://home.example'))).toEqual({
      name: 'A',
      streamUrl: 'https://a.example',
      homepageUrl: 'https://home.example',
    });
  });
});

describe('revision helpers', () => {
  test('matchesValues treats missing and empty homepage alike', () => {
    expect(matchesValues(st('1', 'A', 'https://a.example'), { name: 'A', streamUrl: 'https://a.example' })).toBe(true);
    expect(matchesValues(st('1', 'A', 'https://a.example', 'https://h.example'), { name: 'A', streamUrl: 'https://a.example' })).toBe(false);
  });
  test('sameRevision', () => {
    expect(sameRevision(st('1', 'A'), st('1', 'A'))).toBe(true);
    expect(sameRevision(st('1', 'A'), st('1', 'B'))).toBe(false);
  });
  test('findCreated needs a new id with the submitted values', () => {
    const v = { name: 'A', streamUrl: 'https://radio.example/9' };
    expect(findCreated([st('1', 'A', v.streamUrl)], [st('1', 'A', v.streamUrl)], v)).toBeNull();
    expect(findCreated([st('1', 'A', v.streamUrl)], [st('1', 'A', v.streamUrl), st('9', 'A')], v)?.id).toBe('9');
  });
});

/** In-memory fake of the Navidrome station endpoints. */
function fakeApi(initial: InternetRadioStation[], opts: { ignoreWrites?: boolean; failListAfterWrite?: boolean } = {}) {
  let stations = [...initial];
  let seq = 100;
  let wrote = false;
  const calls: string[] = [];
  const api: RadioApi = {
    async list() {
      calls.push('list');
      if (wrote && opts.failListAfterWrite) throw new Error('network');
      return stations.map((s) => ({ ...s }));
    },
    async create(streamUrl, name, homepageUrl) {
      calls.push('create');
      wrote = true;
      if (opts.ignoreWrites) return;
      stations.push(st(String(seq++), name, streamUrl, homepageUrl));
    },
    async update(id, streamUrl, name, homepageUrl) {
      calls.push('update');
      wrote = true;
      if (opts.ignoreWrites) return;
      stations = stations.map((s) => (s.id === id ? st(id, name, streamUrl, homepageUrl) : s));
    },
    async remove(id) {
      calls.push('remove');
      wrote = true;
      if (opts.ignoreWrites) return;
      stations = stations.filter((s) => s.id !== id);
    },
  };
  return { api, calls, set: (next: InternetRadioStation[]) => (stations = next) };
}

async function rejection(p: Promise<unknown>): Promise<RadioWriteError> {
  try {
    await p;
  } catch (e) {
    if (e instanceof RadioWriteError) return e;
    throw e;
  }
  throw new Error('expected a RadioWriteError');
}

describe('checked writes', () => {
  test('create confirms the new station', async () => {
    const { api, calls } = fakeApi([st('1', 'A')]);
    const r = await createStation(api, { name: 'B', streamUrl: 'https://b.example/s', homepageUrl: 'https://b.example' });
    expect(r.station).toMatchObject({ id: '100', name: 'B', homePageUrl: 'https://b.example' });
    expect(r.stations).toHaveLength(2);
    expect(calls).toEqual(['list', 'create', 'list']);
  });
  test('create that the server ignored is not reported as success', async () => {
    const { api } = fakeApi([], { ignoreWrites: true });
    const e = await rejection(createStation(api, { name: 'B', streamUrl: 'https://b.example/s' }));
    expect(e.message).toBe(RADIO_COPY.unconfirmed);
    expect(e.sent).toBe(true);
  });
  test('a failed re-read says the change was sent but unconfirmed', async () => {
    const { api } = fakeApi([], { failListAfterWrite: true });
    const e = await rejection(createStation(api, { name: 'B', streamUrl: 'https://b.example/s' }));
    expect(e.message).toBe(RADIO_COPY.confirmFailed);
  });
  test('update sends the homepage and confirms', async () => {
    const original = st('1', 'A', 'https://a.example', 'https://home.example');
    const { api, calls } = fakeApi([original]);
    const r = await updateStation(api, original, { name: 'A2', streamUrl: 'https://a.example' });
    expect(r.station).toEqual(st('1', 'A2', 'https://a.example'));
    expect(calls).toEqual(['list', 'update', 'list']);
  });
  test('update refuses a stale revision without sending', async () => {
    const original = st('1', 'A');
    const { api, calls, set } = fakeApi([original]);
    set([st('1', 'Renamed elsewhere')]);
    const e = await rejection(updateStation(api, original, { name: 'B', streamUrl: original.streamUrl }));
    expect(e.message).toBe(RADIO_COPY.changed);
    expect(e.sent).toBe(false);
    expect(calls).toEqual(['list']);
  });
  test('update of a removed station sends nothing', async () => {
    const { api, calls } = fakeApi([]);
    const e = await rejection(updateStation(api, st('1', 'A'), { name: 'B', streamUrl: 'https://a.example' }));
    expect(e.message).toBe(RADIO_COPY.gone);
    expect(calls).toEqual(['list']);
  });
  test('update with no change sends nothing', async () => {
    const original = st('1', 'A');
    const { api, calls } = fakeApi([original]);
    const r = await updateStation(api, original, { name: 'A', streamUrl: original.streamUrl });
    expect(r.station?.id).toBe('1');
    expect(calls).toEqual(['list']);
  });
  test('update the server ignored is unconfirmed', async () => {
    const original = st('1', 'A');
    const { api } = fakeApi([original], { ignoreWrites: true });
    const e = await rejection(updateStation(api, original, { name: 'B', streamUrl: original.streamUrl }));
    expect(e.message).toBe(RADIO_COPY.unconfirmed);
  });
  test('delete confirms the id is gone', async () => {
    const { api } = fakeApi([st('1', 'A'), st('2', 'B')]);
    const r = await deleteStation(api, '1');
    expect(r.stations.map((s) => s.id)).toEqual(['2']);
    const ignored = fakeApi([st('1', 'A')], { ignoreWrites: true });
    const e = await rejection(deleteStation(ignored.api, '1'));
    expect(e.message).toBe(RADIO_COPY.unconfirmed);
  });
});

describe('stationPressAction', () => {
  const idle = { liveStream: null, isPlaying: false, playIntent: false, error: null };
  const a = st('a', 'Alpha');
  test('starts an idle station when online', () => {
    expect(stationPressAction(idle, a, false)).toBe('play');
  });
  test('refuses to start while offline', () => {
    expect(stationPressAction(idle, a, true)).toBe('offline');
  });
  test('reports an unplayable address before anything else', () => {
    expect(stationPressAction(idle, st('b', 'Beta', 'ftp://x/y'), false)).toBe('noStream');
    expect(stationPressAction(idle, st('b', 'Beta', ''), true)).toBe('noStream');
  });
  test('toggles the live station (playing, connecting or paused), even offline', () => {
    const live = { liveStream: { id: 'a' }, isPlaying: true, playIntent: true, error: null };
    expect(stationPressAction(live, a, false)).toBe('toggle');
    expect(stationPressAction({ ...live, isPlaying: false }, a, true)).toBe('toggle');
    expect(stationPressAction({ ...live, isPlaying: false, playIntent: false }, a, false)).toBe('toggle');
  });
  test('restarts the live station after an error', () => {
    const failed = { liveStream: { id: 'a' }, isPlaying: false, playIntent: false, error: 'Could not play' };
    expect(stationPressAction(failed, a, false)).toBe('play');
    expect(stationPressAction(failed, a, true)).toBe('offline');
  });
  test('another station starts even while one is live', () => {
    const live = { liveStream: { id: 'z' }, isPlaying: true, playIntent: true, error: null };
    expect(stationPressAction(live, a, false)).toBe('play');
  });
});

describe('deleteStation when the server already lost the station', () => {
  const api = (stations: InternetRadioStation[], removeError: Error): RadioApi => ({
    list: async () => stations,
    create: async () => undefined,
    update: async () => undefined,
    remove: async () => {
      throw removeError;
    },
  });
  test('a failed delete of a station that is gone counts as done', async () => {
    const r = await deleteStation(api([st('2', 'B')], new Error('data not found')), '1');
    expect(r.stations.map((s) => s.id)).toEqual(['2']);
  });
  test('a failed delete of a station that is still there rethrows the original error', async () => {
    const err = new Error('forbidden');
    await expect(deleteStation(api([st('1', 'A')], err), '1')).rejects.toBe(err);
  });
  test('when the list cannot be read either, the delete error surfaces', async () => {
    const err = new Error('offline');
    const broken: RadioApi = { ...api([], err), list: async () => Promise.reject(new Error('list failed')) };
    await expect(deleteStation(broken, '1')).rejects.toBe(err);
  });
});

describe('ambiguous write failures', () => {
  const timeout = () => new SubsonicError('Timed out', { kind: 'network', timedOut: true });
  const forbidden = () => new SubsonicError('Not authorized', { kind: 'forbidden', code: 50 });

  test('isDefinitiveRejection: only answers that refused the write', () => {
    expect(isDefinitiveRejection(forbidden())).toBe(true);
    expect(isDefinitiveRejection(new SubsonicError('x', { kind: 'server', code: 0 }))).toBe(true);
    expect(isDefinitiveRejection(new SubsonicError('HTTP 403', { kind: 'forbidden', httpStatus: 403 }))).toBe(true);
    expect(isDefinitiveRejection(timeout())).toBe(false);
    expect(isDefinitiveRejection(new SubsonicError('HTTP 502', { kind: 'server', httpStatus: 502 }))).toBe(false);
    expect(isDefinitiveRejection(new SubsonicError('HTTP 429', { kind: 'server', httpStatus: 429 }))).toBe(false);
    expect(isDefinitiveRejection(new SubsonicError('bad json', { kind: 'invalid' }))).toBe(false);
    expect(isDefinitiveRejection(new Error('fetch failed'))).toBe(false);
  });

  /** Applies the write, then fails the call (a response lost after the server committed). */
  function lossyApi(initial: InternetRadioStation[], apply: boolean, err: () => Error, listFails = false) {
    const f = fakeApi(initial);
    let wrote = false;
    const wrap =
      <A extends unknown[]>(fn: (...a: A) => Promise<void>) =>
      async (...a: A) => {
        if (apply) await fn(...a);
        wrote = true;
        throw err();
      };
    const api: RadioApi = {
      list: async () => {
        if (wrote && listFails) throw new Error('offline');
        return f.api.list();
      },
      create: wrap(f.api.create),
      update: wrap(f.api.update),
      remove: wrap(f.api.remove),
    };
    return api;
  }

  test('a create that landed before a timeout counts as done', async () => {
    const r = await createStation(lossyApi([], true, timeout), { name: 'B', streamUrl: 'https://b.example/s' });
    expect(r.station?.name).toBe('B');
  });
  test('a create that did not land keeps the original error', async () => {
    await expect(createStation(lossyApi([], false, timeout), { name: 'B', streamUrl: 'https://b.example/s' })).rejects.toBeInstanceOf(SubsonicError);
  });
  test('a create whose outcome cannot be read asks for a refresh', async () => {
    const e = await rejection(createStation(lossyApi([], true, timeout, true), { name: 'B', streamUrl: 'https://b.example/s' }));
    expect(e.message).toBe(RADIO_COPY.unknownOutcome);
    expect(e.sent).toBe(true);
  });
  test('a refused create is not re-read', async () => {
    const f = fakeApi([]);
    const calls: string[] = [];
    const api: RadioApi = {
      ...f.api,
      list: async () => {
        calls.push('list');
        return f.api.list();
      },
      create: async () => {
        throw forbidden();
      },
    };
    await expect(createStation(api, { name: 'B', streamUrl: 'https://b.example/s' })).rejects.toMatchObject({ kind: 'forbidden' });
    expect(calls).toEqual(['list']);
  });
  test('an exact duplicate is refused before sending', async () => {
    const { api, calls } = fakeApi([st('1', 'B', 'https://b.example/s')]);
    const e = await rejection(createStation(api, { name: 'B', streamUrl: 'https://b.example/s' }));
    expect(e.message).toBe(RADIO_COPY.duplicate);
    expect(e.sent).toBe(false);
    expect(calls).toEqual(['list']);
  });
  test('an update that landed before a 502 counts as done', async () => {
    const original = st('1', 'A');
    const r = await updateStation(lossyApi([original], true, () => new SubsonicError('HTTP 502', { kind: 'server', httpStatus: 502 })), original, {
      name: 'A2',
      streamUrl: original.streamUrl,
    });
    expect(r.station?.name).toBe('A2');
  });
});
