// Bounded container/sample validation, independent of RN. A signature alone is never playable audio.
export type ReadAudio = (offset: number, length: number) => Promise<Uint8Array>;
const text = (b: Uint8Array, start = 0, length = b.length - start) =>
  String.fromCharCode(...b.subarray(start, start + length));
const be32 = (b: Uint8Array, at = 0) => new DataView(b.buffer, b.byteOffset, b.byteLength).getUint32(at);
const le32 = (b: Uint8Array, at = 0) => new DataView(b.buffer, b.byteOffset, b.byteLength).getUint32(at, true);
const le16 = (b: Uint8Array, at = 0) => b[at] | b[at + 1] << 8;

function mp3Frame(b: Uint8Array): number {
  if (b.length < 4 || b[0] !== 255 || (b[1] & 224) !== 224) return 0;
  const version = (b[1] >> 3) & 3, layer = (b[1] >> 1) & 3;
  const rateIndex = (b[2] >> 2) & 3, bitrateIndex = b[2] >> 4;
  if (version === 1 || layer !== 1 || rateIndex === 3 || bitrateIndex === 0 || bitrateIndex === 15) return 0;
  const rates = [44100, 48000, 32000];
  const bitrate = (version === 3 ? [0,32,40,48,56,64,80,96,112,128,160,192,224,256,320] :
    [0,8,16,24,32,40,48,56,64,80,96,112,128,144,160])[bitrateIndex];
  const rate = rates[rateIndex] / (version === 3 ? 1 : version === 2 ? 2 : 4);
  return Math.floor((version === 3 ? 144000 : 72000) * bitrate / rate) + ((b[2] >> 1) & 1);
}
function adtsFrame(b: Uint8Array): number {
  if (b.length < 7 || b[0] !== 255 || (b[1] & 246) !== 240 || ((b[2] >> 2) & 15) >= 13) return 0;
  const length = (b[3] & 3) << 11 | b[4] << 3 | b[5] >> 5;
  return length >= 7 ? length : 0;
}

async function mpeg(read: ReadAudio, size: number, first: Uint8Array): Promise<boolean> {
  let offset = 0;
  if (text(first, 0, 3) === 'ID3') {
    if (![2, 3, 4].includes(first[3]) || first.subarray(6, 10).some(b => b >= 128)) return false;
    offset = 10 + first.subarray(6, 10).reduce((n, b) => n * 128 + b, 0);
    if (first[3] === 4 && (first[5] & 16)) offset += 10;
  }
  const header = await read(offset, 7);
  const frame = mp3Frame(header) || adtsFrame(header);
  if (!frame || offset + frame + 7 > size) return false;
  const next = await read(offset + frame, 7);
  const second = mp3Frame(header) ? mp3Frame(next) : adtsFrame(next);
  return second > 0 && offset + frame + second <= size;
}

async function flac(read: ReadAudio, size: number): Promise<boolean> {
  let at = 4;
  for (let n = 0; n < 128; n++) {
    const h = await read(at, 4);
    if (h.length < 4) return false;
    const length = h[1] << 16 | h[2] << 8 | h[3];
    if (at + 4 + length >= size) return false;
    if (n === 0) {
      if ((h[0] & 127) !== 0 || length !== 34) return false;
      const info = await read(at + 4, 34);
      const minBlock = info[0] << 8 | info[1], maxBlock = info[2] << 8 | info[3];
      const rate = info[10] << 12 | info[11] << 4 | info[12] >> 4;
      const bits = ((info[12] & 1) << 4 | info[13] >> 4) + 1;
      if (minBlock < 16 || maxBlock < minBlock || !rate || bits < 4) return false;
    }
    at += 4 + length;
    if (h[0] & 128) {
      const frame = await read(at, 8);
      return frame.length === 8 && frame[0] === 255 && (frame[1] & 254) === 248 &&
        frame[2] >> 4 !== 0 && (frame[2] & 15) !== 15 && frame[3] >> 4 <= 10 &&
        ![3, 7].includes((frame[3] >> 1) & 7) && (frame[3] & 1) === 0 && at + 8 < size;
    }
  }
  return false;
}

async function ogg(read: ReadAudio, size: number): Promise<boolean> {
  let at = 0, codec = '';
  for (let n = 0; n < 128 && at < size; n++) {
    const h = await read(at, 27);
    if (h.length < 27 || text(h, 0, 4) !== 'OggS' || h[4] !== 0 || !h[26]) return false;
    const segments = await read(at + 27, h[26]);
    const length = segments.reduce((a, b) => a + b, 0);
    const start = at + 27 + h[26];
    if (!length || start + length > size) return false;
    const body = await read(start, Math.min(length, 64));
    if (n === 0) {
      if (!(h[5] & 2)) return false;
      if (text(body, 0, 8) === 'OpusHead' && body.length >= 19 && body[8] <= 15 && body[9] > 0) codec = 'opus';
      else if (body[0] === 1 && text(body, 1, 6) === 'vorbis' && body[11] > 0 && le32(body, 12) > 0) codec = 'vorbis';
      else return false;
    } else if (codec === 'opus' ? text(body, 0, 8) !== 'OpusTags' : (body[0] & 1) === 0) {
      return length >= 2;
    }
    at = start + length;
  }
  return false;
}

async function wav(read: ReadAudio, size: number, head: Uint8Array): Promise<boolean> {
  if (text(head, 8, 4) !== 'WAVE' || le32(head, 4) + 8 > size) return false;
  let at = 12, alignment = 0;
  for (let n = 0; n < 128 && at + 8 <= size; n++) {
    const h = await read(at, 8), length = le32(h, 4);
    if (at + 8 + length > size) return false;
    if (text(h, 0, 4) === 'fmt ') {
      if (length < 16) return false;
      const fmt = await read(at + 8, 16);
      if (![1, 3, 65534].includes(le16(fmt)) || !le16(fmt, 2) || !le32(fmt, 4)) return false;
      alignment = le16(fmt, 12);
    }
    if (text(h, 0, 4) === 'data') return alignment > 0 && length >= alignment && length % alignment === 0;
    at += 8 + length + length % 2;
  }
  return false;
}

async function mp4(read: ReadAudio, size: number): Promise<boolean> {
  let hasSamples = false, hasAudio = false, hasCodec = false, hasSampleTable = false;
  async function boxes(start: number, end: number, depth: number): Promise<boolean> {
    if (depth > 8) return false;
    let at = start;
    for (let n = 0; at + 8 <= end && n < 4096; n++) {
      const h = await read(at, 16);
      let length = be32(h), headerSize = 8;
      if (length === 1) { length = be32(h, 8) * 4294967296 + be32(h, 12); headerSize = 16; }
      if (length === 0) length = end - at;
      if (length < headerSize || at + length > end || !Number.isSafeInteger(length)) return false;
      const type = text(h, 4, 4);
      if (type === 'mdat' && length > headerSize + 4) hasSamples = true;
      if (['moov', 'trak', 'mdia', 'minf', 'stbl', 'moof', 'traf'].includes(type) && !await boxes(at + headerSize, at + length, depth + 1)) return false;
      if (type === 'hdlr') {
        const handler = await read(at + headerSize, 12);
        if (text(handler, 8, 4) === 'soun') hasAudio = true;
      }
      if (type === 'stsd') {
        const entry = await read(at + headerSize, Math.min(length - headerSize, 44));
        if (entry.length >= 44 && be32(entry, 4) > 0 && be32(entry, 8) >= 36 &&
            ['mp4a', 'alac', 'Opus', 'fLaC', 'ac-3', 'ec-3', 'lpcm', 'sowt', 'twos', 'ulaw', 'alaw'].includes(text(entry, 12, 4)) &&
            entry[32] + entry[33] > 0 && be32(entry, 40) > 0) hasCodec = true;
      }
      if (['stsz', 'stz2'].includes(type) && length >= headerSize + 12) {
        const sample = await read(at + headerSize, 12);
        if (be32(sample, 8) > 0) hasSampleTable = true;
      }
      if (type === 'trun' && length >= headerSize + 8) {
        if (be32(await read(at + headerSize, 8), 4) > 0) hasSampleTable = true;
      }
      at += length;
    }
    return at === end;
  }
  return await boxes(0, size, 0) && hasSamples && hasAudio && hasCodec && hasSampleTable;
}

/** Checks supported containers and their audio frame/sample structure, not just MIME/extension. */
export async function validAudioSample(readBytes: ReadAudio, size: number): Promise<boolean> {
  try {
    if (size < 32) return false;
    // Container fields cluster together, often after a seek past tags or media data.
    // Keep a small window per file so nearby checks share one filesystem read.
    let windowStart = 0;
    let window = await readBytes(0, Math.min(1024, size));
    const read: ReadAudio = async (offset, length) => {
      if (offset < windowStart || Math.min(offset + length, size) > windowStart + window.length) {
        windowStart = offset;
        window = await readBytes(offset, Math.min(Math.max(length, 1024), Math.max(0, size - offset)));
      }
      const start = offset - windowStart;
      return window.subarray(start, start + length);
    };
    const head = window.subarray(0, 32);
    if (text(head, 0, 4) === 'fLaC') return await flac(read, size);
    if (text(head, 0, 4) === 'OggS') return await ogg(read, size);
    if (text(head, 0, 4) === 'RIFF') return await wav(read, size, head);
    if (text(head, 4, 4) === 'ftyp') return await mp4(read, size);
    return await mpeg(read, size, head);
  } catch { return false; }
}
