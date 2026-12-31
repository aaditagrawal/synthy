import { describe, expect, test } from 'bun:test';

import {
  SPATIAL_STEREO_OPTIONS,
  readSpatialStereo,
  setSpatialStereo,
  type SpatialStereoBridge,
  type SpatialStereoMode,
} from './spatialStereo';

describe('Spatial stereo', () => {
  test('the picker uses the native mode names and lists Off first', () => {
    expect(SPATIAL_STEREO_OPTIONS.map(({ value, label }) => [value, label])).toEqual([
      ['off', 'Off'], ['auto', 'Auto'], ['speakers', 'Speakers'], ['headphones', 'Headphones'],
    ]);
  });

  test('opening the screen reads the current installation without resetting it', () => {
    let value: SpatialStereoMode = 'headphones';
    const writes: SpatialStereoMode[] = [];
    const audio: SpatialStereoBridge = {
      getSpatialStereoMode: () => value,
      setSpatialStereoMode(mode) {
        writes.push(mode);
        value = mode;
        return value;
      },
    };
    expect(readSpatialStereo(audio)).toBe('headphones');
    expect(writes).toEqual([]);
    for (const next of ['auto', 'speakers', 'headphones', 'off'] as const) {
      expect(setSpatialStereo(audio, next)).toBe(next);
      expect(readSpatialStereo(audio)).toBe(next);
    }
    expect(writes).toEqual(['auto', 'speakers', 'headphones', 'off']);
  });

  test('unsupported, incomplete and incompatible bridges hide the picker', () => {
    expect(readSpatialStereo(null)).toBeNull();
    expect(readSpatialStereo({})).toBeNull();
    expect(readSpatialStereo({ getSpatialStereoMode: () => 'auto' })).toBeNull();
    expect(readSpatialStereo({ setSpatialStereoMode: mode => mode })).toBeNull();
    expect(readSpatialStereo({ getSpatialStereoMode: () => 'unknown', setSpatialStereoMode: mode => mode })).toBeNull();
    expect(readSpatialStereo({
      getSpatialStereoMode() { throw new Error('unavailable'); },
      setSpatialStereoMode: mode => mode,
    })).toBeNull();
    expect(setSpatialStereo(null, 'speakers')).toBeNull();
  });

  test('a rejected change reports the mode the player actually retained', () => {
    const getSpatialStereoMode = () => 'off';
    expect(setSpatialStereo({ getSpatialStereoMode, setSpatialStereoMode: () => 'off' }, 'auto')).toBe('off');
    expect(setSpatialStereo({ getSpatialStereoMode, setSpatialStereoMode: () => 'invalid' }, 'auto')).toBe('off');
    expect(setSpatialStereo({
      getSpatialStereoMode,
      setSpatialStereoMode() { throw new Error('unavailable'); },
    }, 'auto')).toBe('off');
  });
});
