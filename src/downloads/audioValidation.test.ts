import { expect, test } from 'bun:test';
import { validAudioSample } from './audioValidation';

const inspect = (bytes: Uint8Array) => validAudioSample(async (offset, length) => bytes.slice(offset, offset + length), bytes.length);

test('F09 validates real FLAC MP3 Vorbis Opus M4A WAV samples', async () => {
  // 100 ms generated sine wave, FFmpeg lavfi sine=frequency=440:duration=0.1, no library content.
  for (const format of ['flac', 'mp3', 'ogg', 'opus', 'm4a', 'wav']) {
    const file = Bun.file(`${import.meta.dir}/testing/audio/tone.${format}`);
    expect(await inspect(new Uint8Array(await file.arrayBuffer())), format).toBe(true);
  }
});

test('F09 rejects header-only audio, fake containers and truncated samples', async () => {
  for (const magic of ['ID3\x04\0\0\0\0\0\0', 'fLaC', 'OggS', '\0\0\0 ftypM4A ', 'RIFF\0\0\0\0WAVE']) {
    const bytes = new Uint8Array(4096); bytes.set(new TextEncoder().encode(magic));
    expect(await inspect(bytes), magic.slice(0, 4)).toBe(false);
  }
  for (const format of ['flac', 'mp3', 'ogg', 'opus', 'm4a', 'wav']) {
    const bytes = new Uint8Array(await Bun.file(`${import.meta.dir}/testing/audio/tone.${format}`).arrayBuffer());
    expect(await inspect(bytes.slice(0, 32)), format).toBe(false);
  }
});

test('checks adjacent MP3 frames together after seeking past a large ID3 tag', async () => {
  const mp3 = new Uint8Array(await Bun.file(`${import.meta.dir}/testing/audio/tone.mp3`).arrayBuffer());
  const padding = 1 << 20;
  const padded = new Uint8Array(mp3.length + padding);
  const tagEnd = 10 + mp3[9]; // The fixture has a 35-byte ID3 tag.
  padded.set(mp3.subarray(0, tagEnd));
  padded[7] = 64; // Add 1 MiB to the synchsafe ID3 size.
  padded.set(mp3.subarray(tagEnd), tagEnd + padding);
  const reads: number[] = [];
  const read = async (offset: number, length: number) => {
    reads.push(length);
    return padded.subarray(offset, offset + length);
  };
  expect(await validAudioSample(read, padded.length)).toBe(true);
  expect(reads).toHaveLength(2);
  expect(reads.reduce((total, length) => total + length, 0)).toBeLessThan(4096);
  padded[tagEnd + padding] = 0;
  expect(await validAudioSample(read, padded.length)).toBe(false);
});
