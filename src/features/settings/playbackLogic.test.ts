import { describe, expect, test } from 'bun:test';

import type { PlaybackQualityInfo, SleepTimerState } from '../../player/types';

import { RATE_OPTIONS, SLEEP_OPTIONS } from './logic';
import {
  PLAYER_HONOURS,
  PLAYER_RATE_MAX,
  SLEEP_RUNNING,
  activeStreamNetwork,
  canClearHistory,
  effectiveRate,
  historyValueLabel,
  joinNames,
  nextCountdownTickMs,
  personalPresetTitles,
  personalizedMixesFooter,
  qualityNowLabel,
  rateChoices,
  sleepChoices,
  sleepSheetValue,
  sleepStatus,
  sleepToast,
  sleepValueLabel,
  streamQualityChoices,
  streamQualityFooter,
  type StreamNetInput,
} from './playbackLogic';

const NOW = 1_700_000_000_000;
const off: SleepTimerState = { endsAt: null, endOfTrack: false };
const eot: SleepTimerState = { endsAt: null, endOfTrack: true };
const mins = (ms: number): SleepTimerState => ({ endsAt: NOW + ms, endOfTrack: false });

describe('rateChoices', () => {
  test('lists the standard speeds in order with labels', () => {
    const c = rateChoices(1);
    expect(c.map((o) => o.value)).toEqual([...RATE_OPTIONS]);
    expect(c.find((o) => o.value === 1)?.label).toBe('Normal');
    expect(c.find((o) => o.value === 1.5)?.label).toBe('1.5×');
  });

  test('keeps a persisted custom speed as its own sorted choice', () => {
    const c = rateChoices(1.1);
    expect(c.map((o) => o.value)).toEqual([0.5, 0.75, 1, 1.1, 1.25, 1.5, 1.75, 2]);
    expect(c.find((o) => o.value === 1.1)?.label).toBe('1.1×');
  });

  test('ignores a non-finite rate', () => {
    expect(rateChoices(Number.NaN).map((o) => o.value)).toEqual([...RATE_OPTIONS]);
  });

  test('effective rate mirrors the player clamp, so a persisted 2.5x reads as 2x', () => {
    expect(effectiveRate(2.5)).toBe(PLAYER_RATE_MAX);
    expect(effectiveRate(3)).toBe(2);
    expect(effectiveRate(0.25)).toBe(0.5);
    expect(effectiveRate(0)).toBe(1);
    expect(effectiveRate(Number.NaN)).toBe(1);
    expect(effectiveRate(undefined)).toBe(1);
    expect(effectiveRate(1.1)).toBe(1.1);
    expect(rateChoices(effectiveRate(2.5)).map((o) => o.value)).toEqual([...RATE_OPTIONS]);
  });
});

describe('rows the player honours', () => {
  test('unwired settings stay hidden', () => {
    expect(PLAYER_HONOURS.preloadNext).toBe(false);
    expect(PLAYER_HONOURS.gapless).toBe(false);
    expect(PLAYER_HONOURS.crossfade).toBe(false);
  });
});

describe('sleep timer', () => {
  test('status', () => {
    expect(sleepStatus(off, NOW)).toBe('off');
    expect(sleepStatus(null, NOW)).toBe('off');
    expect(sleepStatus(eot, NOW)).toBe('endOfTrack');
    expect(sleepStatus(mins(60_000), NOW)).toBe('minutes');
    expect(sleepStatus(mins(0), NOW)).toBe('off');
    expect(sleepStatus(mins(-5_000), NOW)).toBe('off');
  });

  test('value label shows a live countdown', () => {
    expect(sleepValueLabel(off, NOW)).toBe('Off');
    expect(sleepValueLabel(eot, NOW)).toBe('End of song');
    expect(sleepValueLabel(mins(12 * 60_000 + 30_000), NOW)).toBe('Stops in 12:30');
    expect(sleepValueLabel(mins(61 * 60_000), NOW)).toBe('Stops in 1:01:00');
    expect(sleepValueLabel(mins(400), NOW)).toBe('Stops in 0:01');
    expect(sleepValueLabel(mins(-1), NOW)).toBe('Off');
  });

  test('sheet value marks the right option and lets a running timer restart', () => {
    expect(sleepSheetValue(off, NOW)).toBeNull();
    expect(sleepSheetValue(eot, NOW)).toBe('endOfTrack');
    const running = sleepSheetValue(mins(60_000), NOW);
    expect(running).toBe(SLEEP_RUNNING);
    expect(SLEEP_OPTIONS.some((o) => o.value === running)).toBe(false);
  });

  test('choices relabel Off while a timer runs', () => {
    expect(sleepChoices('off')[0]).toEqual({ value: null, label: 'Off' });
    expect(sleepChoices('minutes')[0].label).toBe('Turn off timer');
    expect(sleepChoices('endOfTrack')[0].label).toBe('Turn off timer');
    expect(sleepChoices('minutes').map((o) => o.value)).toEqual(SLEEP_OPTIONS.map((o) => o.value));
    // The shared option list is not mutated.
    expect(SLEEP_OPTIONS[0].label).toBe('Off');
  });

  test('countdown ticks land just after each whole-second boundary', () => {
    expect(nextCountdownTickMs(NOW + 12_345, NOW, 0)).toBe(345);
    expect(nextCountdownTickMs(NOW + 12_000, NOW, 0)).toBe(1000);
    expect(nextCountdownTickMs(NOW + 12_345, NOW)).toBe(353);
    expect(nextCountdownTickMs(NOW, NOW)).toBe(0);
    expect(nextCountdownTickMs(NOW - 50, NOW)).toBe(0);
    // After waiting the returned delay, the shown seconds have dropped by exactly one.
    const endsAt = NOW + 90_400;
    const later = NOW + nextCountdownTickMs(endsAt, NOW);
    expect(sleepValueLabel({ endsAt, endOfTrack: false }, NOW)).toBe('Stops in 1:31');
    expect(sleepValueLabel({ endsAt, endOfTrack: false }, later)).toBe('Stops in 1:30');
  });

  test('toast copy', () => {
    expect(sleepToast(null)).toBe('Sleep timer off.');
    expect(sleepToast('endOfTrack')).toBe('Playback stops at the end of this song.');
    expect(sleepToast(15)).toBe('Playback stops in 15 minutes.');
    expect(sleepToast(60)).toBe('Playback stops in 1 hour.');
    expect(sleepToast(90)).toBe('Playback stops in 90 minutes.');
  });
});

describe('stream quality', () => {
  const net = (p: Partial<StreamNetInput>): StreamNetInput => ({
    online: true,
    type: 'wifi',
    metered: false as boolean | null,
    known: true,
    ...p,
  });

  test('active network mirrors the player rule (cellular or metered)', () => {
    expect(activeStreamNetwork(net({}))).toBe('wifi');
    expect(activeStreamNetwork(net({ type: 'ethernet' }))).toBe('wifi');
    expect(activeStreamNetwork(net({ type: 'cellular', metered: true }))).toBe('cellular');
    expect(activeStreamNetwork(net({ type: 'wifi', metered: true }))).toBe('cellular');
    expect(activeStreamNetwork(net({ known: false }))).toBeNull();
    expect(activeStreamNetwork(net({ online: false }))).toBeNull();
    expect(activeStreamNetwork(net({ type: 'none' }))).toBeNull();
    expect(activeStreamNetwork(net({ offlineMode: true }))).toBeNull();
  });

  test('footer mentions the Opus fallback only without Opus, and Offline mode when on', () => {
    expect(streamQualityFooter({ opusSupported: true, offlineMode: false })).toBe('Download quality is set separately in Downloads.');
    expect(streamQualityFooter({ opusSupported: false, offlineMode: false })).toContain('Opus choices stream as MP3');
    expect(streamQualityFooter({ opusSupported: true, offlineMode: true })).toBe(
      'Offline mode is on, so only downloaded music plays. Download quality is set separately in Downloads.',
    );
  });

  test('choices state the MP3 fallback per Opus preset where Opus cannot play', () => {
    const plain = streamQualityChoices(true);
    expect(plain.find((o) => o.value === 'opus160')?.description).toBeUndefined();
    const noOpus = streamQualityChoices(false);
    expect(noOpus.map((o) => o.value)).toEqual(plain.map((o) => o.value));
    expect(noOpus.find((o) => o.value === 'opus160')?.description).toBe('Streams as MP3 256 kbps on this device.');
    expect(noOpus.find((o) => o.value === 'opus128')?.description).toBe('Streams as MP3 192 kbps on this device.');
    expect(noOpus.find((o) => o.value === 'mp3_320')?.description).toBeUndefined();
    expect(noOpus.find((o) => o.value === 'original')?.description).toBe('The file as stored on the server.');
  });

  test('playing-now label uses only reported facts', () => {
    const q = (p: Partial<PlaybackQualityInfo>): PlaybackQualityInfo => ({
      source: 'original',
      codec: null,
      bitrate: null,
      sampleRate: null,
      bitDepth: null,
      ...p,
    });
    expect(qualityNowLabel(null)).toBeNull();
    expect(qualityNowLabel(q({}))).toBe('Original');
    expect(qualityNowLabel(q({ codec: 'FLAC', bitDepth: 24, sampleRate: 96_000, bitrate: 2_400 }))).toBe(
      'Original · FLAC · 24-bit · 96 kHz',
    );
    expect(qualityNowLabel(q({ source: 'transcoded', codec: 'Opus', bitrate: 160 }))).toBe('Transcoded · Opus · 160 kbps');
    expect(qualityNowLabel(q({ source: 'downloaded', codec: 'MP3', bitrate: 320, sampleRate: 44_100 }))).toBe(
      'Downloaded · MP3 · 44.1 kHz · 320 kbps',
    );
  });
});

describe('personalized mixes', () => {
  test('names the core presets that need history', () => {
    expect(personalPresetTitles()).toEqual(['On repeat', 'Rediscover', 'Unplayed']);
    expect(
      personalPresetTitles([
        { title: 'A', personal: true, group: 'core' },
        { title: 'B', personal: false, group: 'core' },
        { title: '90s', personal: true, group: 'decade' },
      ]),
    ).toEqual(['A']);
  });

  test('footer copy', () => {
    expect(personalizedMixesFooter(true)).toBe('Mixes are made on this device from what you play.');
    expect(personalizedMixesFooter(false)).toBe('On repeat, Rediscover and Unplayed need Personalized mixes.');
    expect(personalizedMixesFooter(false, [])).toBe('History-based mixes need Personalized mixes.');
  });

  test('joinNames', () => {
    expect(joinNames([])).toBe('');
    expect(joinNames(['A'])).toBe('A');
    expect(joinNames(['A', 'B'])).toBe('A and B');
    expect(joinNames(['A', 'B', 'C'])).toBe('A, B and C');
  });
});

describe('listening history', () => {
  test('value label', () => {
    expect(historyValueLabel(undefined)).toBeNull();
    expect(historyValueLabel(null)).toBeNull();
    expect(historyValueLabel(0)).toBe('No plays yet');
    expect(historyValueLabel(1)).toBe('1 play');
    expect(historyValueLabel(1204)).toBe('1,204 plays');
  });

  test('clearing is only possible with history', () => {
    expect(canClearHistory(undefined)).toBe(false);
    expect(canClearHistory(0)).toBe(false);
    expect(canClearHistory(Number.NaN)).toBe(false);
    expect(canClearHistory(3)).toBe(true);
  });
});
