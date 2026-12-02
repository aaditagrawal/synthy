import { describe, expect, test } from 'bun:test';

import { qualityInfo, replayGainVolume, requestTranscodes, seekModeFor, variantKey } from './quality';

const flac = { suffix: 'flac', bitRate: 900, samplingRate: 44100, bitDepth: 16 };
const mp3 = { suffix: 'mp3', bitRate: 128, samplingRate: 44100, bitDepth: 0 };
const opus160 = { kind: 'transcode', format: 'opus', maxBitRate: 160 } as const;
const mp3_192 = { kind: 'transcode', format: 'mp3', maxBitRate: 192 } as const;

describe('requestTranscodes', () => {
  test('original never transcodes', () => {
    expect(requestTranscodes(flac, { kind: 'original' })).toBe(false);
  });

  test('same format at or under the ceiling is served raw', () => {
    expect(requestTranscodes(mp3, mp3_192)).toBe(false);
    expect(requestTranscodes({ suffix: 'MP3', bitRate: 320 }, mp3_192)).toBe(true);
    expect(requestTranscodes({ suffix: 'mp3', bitRate: 0 }, mp3_192)).toBe(false);
  });

  test('different format transcodes', () => {
    expect(requestTranscodes(flac, opus160)).toBe(true);
    expect(requestTranscodes(mp3, opus160)).toBe(true);
  });
});

describe('seek modes and variants', () => {
  test('transcodes restart at an offset only when the server supports it', () => {
    expect(seekModeFor('downloaded', false)).toBe('native');
    expect(seekModeFor('original', false)).toBe('native');
    expect(seekModeFor('transcoded', true)).toBe('offset');
    expect(seekModeFor('transcoded', false)).toBe('none');
  });

  test('variant keys', () => {
    expect(variantKey('downloaded', opus160)).toBe('file');
    expect(variantKey('original', mp3_192)).toBe('raw');
    expect(variantKey('transcoded', opus160)).toBe('opus:160');
  });
});

describe('qualityInfo', () => {
  test('original reports file facts', () => {
    expect(qualityInfo(flac, 'original', { kind: 'original' })).toEqual({
      source: 'original',
      codec: 'FLAC',
      bitrate: 900,
      sampleRate: 44100,
      bitDepth: 16,
    });
  });

  test('transcode reports the requested codec and clears file facts', () => {
    expect(qualityInfo(flac, 'transcoded', opus160)).toEqual({
      source: 'transcoded',
      codec: 'Opus',
      bitrate: 160,
      sampleRate: null,
      bitDepth: null,
    });
  });

  test('unknown facts are null, never invented', () => {
    expect(qualityInfo({ suffix: '', bitRate: 0, samplingRate: 0, bitDepth: 0 }, 'downloaded', { kind: 'original' })).toEqual({
      source: 'downloaded',
      codec: null,
      bitrate: null,
      sampleRate: null,
      bitDepth: null,
    });
  });
});

describe('replayGainVolume', () => {
  test('off or missing tags leave volume at 1', () => {
    expect(replayGainVolume({ trackGain: -6 }, 'off')).toBe(1);
    expect(replayGainVolume(null, 'track')).toBe(1);
    expect(replayGainVolume({}, 'track')).toBe(1);
  });

  test('negative gain attenuates', () => {
    expect(replayGainVolume({ trackGain: -6.02 }, 'track')).toBeCloseTo(0.5, 2);
    expect(replayGainVolume({ trackGain: -3, albumGain: -9 }, 'album')).toBeCloseTo(10 ** (-9 / 20), 5);
  });

  test('never boosts above 1.0 and respects the peak', () => {
    expect(replayGainVolume({ trackGain: 4 }, 'track')).toBe(1);
    expect(replayGainVolume({ trackGain: -1, trackPeak: 1.25 }, 'track')).toBeCloseTo(0.8, 5);
  });

  test('falls back to the other mode, then fallbackGain', () => {
    expect(replayGainVolume({ trackGain: -6.02 }, 'album')).toBeCloseTo(0.5, 2);
    expect(replayGainVolume({ fallbackGain: -6.02 }, 'track')).toBeCloseTo(0.5, 2);
  });
});
