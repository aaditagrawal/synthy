// Pure formatting helpers for player, queue and song-info surfaces.
// Deterministic (no Intl) so `bun test` output matches every device locale.

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

/** 83.4 -> "1:23", 3725 -> "1:02:05". Negative/NaN render as "0:00". */
export function formatClock(totalSec: number): string {
  const sec = Number.isFinite(totalSec) && totalSec > 0 ? Math.floor(totalSec) : 0;
  const h = Math.floor(sec / 3600);
  const m = Math.floor((sec % 3600) / 60);
  const s = sec % 60;
  const ss = s < 10 ? `0${s}` : String(s);
  if (h > 0) return `${h}:${m < 10 ? `0${m}` : m}:${ss}`;
  return `${m}:${ss}`;
}

/** 12345 -> "12,345" */
export function groupThousands(n: number): string {
  const neg = n < 0;
  const digits = String(Math.round(Math.abs(n)));
  let out = '';
  for (let i = 0; i < digits.length; i++) {
    if (i > 0 && (digits.length - i) % 3 === 0) out += ',';
    out += digits[i];
  }
  return neg ? `-${out}` : out;
}

/** kbps -> "1,411 kbps"; missing/zero -> null (never invent). */
export function formatBitrate(kbps: number | null | undefined): string | null {
  if (!kbps || kbps <= 0 || !Number.isFinite(kbps)) return null;
  return `${groupThousands(kbps)} kbps`;
}

/** Hz -> "44.1 kHz" / "48 kHz"; missing -> null. */
export function formatSampleRate(hz: number | null | undefined): string | null {
  if (!hz || hz <= 0 || !Number.isFinite(hz)) return null;
  const khz = Math.round(hz / 100) / 10;
  return `${Number.isInteger(khz) ? khz.toFixed(0) : khz.toFixed(1)} kHz`;
}

export function formatBitDepth(bits: number | null | undefined): string | null {
  if (!bits || bits <= 0) return null;
  return `${bits}-bit`;
}

export function formatChannels(n: number | null | undefined): string | null {
  if (!n || n <= 0) return null;
  if (n === 1) return 'Mono';
  if (n === 2) return 'Stereo';
  return `${n} channels`;
}

/** bytes -> "34.2 MB" (binary multiples, labelled as the common SI-ish units users expect). */
export function formatBytes(bytes: number | null | undefined): string | null {
  if (bytes == null || !Number.isFinite(bytes) || bytes <= 0) return null;
  const units = ['B', 'KB', 'MB', 'GB', 'TB'];
  let v = bytes;
  let u = 0;
  while (v >= 1024 && u < units.length - 1) {
    v /= 1024;
    u++;
  }
  const fixed = u === 0 ? v.toFixed(0) : v >= 100 ? v.toFixed(0) : v.toFixed(1);
  return `${fixed} ${units[u]}`;
}

/** ISO timestamp -> "Oct 25, 2026". Invalid/zero dates -> null. */
export function formatDate(iso: string | null | undefined): string | null {
  if (!iso) return null;
  const t = Date.parse(iso);
  if (!Number.isFinite(t)) return null;
  const d = new Date(t);
  if (d.getUTCFullYear() <= 1) return null; // Go zero time "0001-01-01T00:00:00Z"
  return `${MONTHS[d.getMonth()]} ${d.getDate()}, ${d.getFullYear()}`;
}

/** Decibel gain -> "−6.20 dB" / "+1.50 dB" (typographic minus). */
export function formatGain(db: number | null | undefined): string | null {
  if (db == null || !Number.isFinite(db)) return null;
  const sign = db > 0 ? '+' : db < 0 ? '−' : '';
  return `${sign}${Math.abs(db).toFixed(2)} dB`;
}

const CODEC_NAMES: Record<string, string> = {
  flac: 'FLAC',
  mp3: 'MP3',
  opus: 'Opus',
  ogg: 'Ogg Vorbis',
  oga: 'Ogg',
  m4a: 'M4A',
  mp4: 'MP4',
  aac: 'AAC',
  alac: 'ALAC',
  wav: 'WAV',
  aif: 'AIFF',
  aiff: 'AIFF',
  wv: 'WavPack',
  ape: 'APE',
  dsf: 'DSD',
  dff: 'DSD',
  wma: 'WMA',
  mpc: 'Musepack',
};

/** File suffix (or content type fallback) -> display codec. */
export function codecLabel(suffix: string | null | undefined, contentType?: string | null): string | null {
  const s = (suffix ?? '').trim().toLowerCase().replace(/^\./, '');
  if (s) return CODEC_NAMES[s] ?? s.toUpperCase();
  const ct = (contentType ?? '').toLowerCase();
  if (!ct) return null;
  if (ct.includes('flac')) return 'FLAC';
  if (ct.includes('mpeg')) return 'MP3';
  if (ct.includes('opus')) return 'Opus';
  if (ct.includes('ogg')) return 'Ogg';
  if (ct.includes('aac') || ct.includes('mp4')) return 'AAC';
  if (ct.includes('wav')) return 'WAV';
  return null;
}

/** Extension of a file URI ("file:///…/abc.flac" -> "flac"). */
export function fileExtension(uri: string | null | undefined): string | null {
  if (!uri) return null;
  const clean = uri.split(/[?#]/)[0];
  const slash = clean.lastIndexOf('/');
  const name = slash >= 0 ? clean.slice(slash + 1) : clean;
  const dot = name.lastIndexOf('.');
  if (dot <= 0 || dot === name.length - 1) return null;
  return name.slice(dot + 1).toLowerCase();
}

/** "1 song" / "12 songs" */
export function plural(n: number, one: string, many = `${one}s`): string {
  return `${groupThousands(n)} ${n === 1 ? one : many}`;
}

/** Total seconds -> "1 hr 5 min" / "42 min" / "45 sec". */
export function formatLongDuration(totalSec: number): string {
  const sec = Math.max(0, Math.round(totalSec));
  const h = Math.floor(sec / 3600);
  const m = Math.floor((sec % 3600) / 60);
  if (h > 0) return m > 0 ? `${h} hr ${m} min` : `${h} hr`;
  if (m > 0) return `${m} min`;
  return `${sec} sec`;
}
