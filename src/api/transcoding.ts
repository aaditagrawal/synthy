import { SubsonicError, registerSecret } from './errors';
import type { StreamDetails, TranscodeDecision } from './types';

function invalid(): never {
  throw new SubsonicError('Invalid transcode decision response', { kind: 'invalid', method: 'getTranscodeDecision' });
}
function object(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return invalid();
  return value as Record<string, unknown>;
}
function optionalString(value: unknown): string | undefined {
  if (value === undefined) return undefined;
  return typeof value === 'string' ? value : invalid();
}
function details(value: unknown): StreamDetails | undefined {
  if (value === undefined) return undefined;
  const r = object(value);
  const out: StreamDetails = {};
  for (const key of ['protocol', 'container', 'codec', 'audioProfile'] as const) out[key] = optionalString(r[key]);
  for (const key of ['audioChannels', 'audioBitrate', 'audioSamplerate', 'audioBitdepth'] as const) {
    const v = r[key];
    if (v !== undefined && (typeof v !== 'number' || !Number.isFinite(v) || v < 0)) invalid();
    if (typeof v === 'number') out[key] = v;
  }
  return out;
}

export function parseTranscodeDecision(value: unknown): TranscodeDecision {
  const r = object(value);
  if (typeof r.canDirectPlay !== 'boolean' || typeof r.canTranscode !== 'boolean') invalid();
  const token = optionalString(r.transcodeParams);
  if ((r.canDirectPlay || r.canTranscode) && !token) invalid();
  if (r.transcodeReason !== undefined && (!Array.isArray(r.transcodeReason) || r.transcodeReason.some(v => typeof v !== 'string'))) invalid();
  registerSecret(token);
  return { canDirectPlay: r.canDirectPlay, canTranscode: r.canTranscode, transcodeParams: token,
    transcodeReason: r.transcodeReason === undefined ? [] : r.transcodeReason as string[],
    errorReason: optionalString(r.errorReason), sourceStream: details(r.sourceStream), transcodeStream: details(r.transcodeStream) };
}
