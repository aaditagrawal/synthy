import { expect, test } from 'bun:test';
import { sniff, validateAudioBody } from './policy';

test('F09 binary ZIP, zeros, non-wave RIFF and HTML never qualify as READY audio', () => {
  for (const bytes of [new Uint8Array(4096), new Uint8Array([0x50, 0x4b, 3, 4, 0, 0, 255]),
    new TextEncoder().encode('RIFF\0\0\0\0AVI LIST'), new TextEncoder().encode('<html>ok</html>')]) {
    expect(validateAudioBody(sniff(bytes), bytes.length, bytes.length, 'application/octet-stream')).toEqual({ ok: false, failure: 'invalid' });
  }
});

test('F09 supported audio signatures require acceptable MIME and complete size', () => {
  for (const head of ['fLaC\0\0', 'ID3\x04\0', 'OggS\0OpusHead', '\0\0\0 ftypM4A ', 'RIFF\0\0\0\0WAVE']) {
    const prefix = new TextEncoder().encode(head);
    expect(validateAudioBody(sniff(prefix), 4000, 4000, 'audio/mpeg')).toEqual({ ok: true });
    expect(validateAudioBody(sniff(prefix), 4000, 5000, 'audio/mpeg')).toEqual({ ok: false, failure: 'transient' });
    expect(validateAudioBody(sniff(prefix), 4000, null, 'application/zip')).toEqual({ ok: false, failure: 'invalid' });
  }
});
