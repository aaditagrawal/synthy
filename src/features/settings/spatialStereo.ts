// The Android player owns this installation-wide preference, including on cold Android Auto starts.
export const SPATIAL_STEREO_OPTIONS = [
  { value: 'off', label: 'Off', description: 'Keep the original stereo mix.' },
  { value: 'auto', label: 'Auto', description: 'Adjust to the active audio output.' },
  { value: 'speakers', label: 'Speakers', description: 'Widen the sound on speakers and soundbars.' },
  { value: 'headphones', label: 'Headphones', description: 'Use gentler widening for headphones and earbuds.' },
] as const;
export type SpatialStereoMode = (typeof SPATIAL_STEREO_OPTIONS)[number]['value'];

export interface SpatialStereoBridge {
  getSpatialStereoMode?(): string;
  setSpatialStereoMode?(mode: SpatialStereoMode): string;
}

function confirmedMode(value: unknown): SpatialStereoMode | null {
  return SPATIAL_STEREO_OPTIONS.find(option => option.value === value)?.value ?? null;
}

/** Older binaries and stock Expo Audio have no stereo control. */
export function readSpatialStereo(audio: SpatialStereoBridge | null): SpatialStereoMode | null {
  if (typeof audio?.setSpatialStereoMode !== 'function') return null;
  try {
    return confirmedMode(audio.getSpatialStereoMode?.());
  } catch {
    return null;
  }
}

export function setSpatialStereo(audio: SpatialStereoBridge | null, mode: SpatialStereoMode): SpatialStereoMode | null {
  if (typeof audio?.getSpatialStereoMode !== 'function') return null;
  try {
    return confirmedMode(audio.setSpatialStereoMode?.(mode)) ?? readSpatialStereo(audio);
  } catch {
    return readSpatialStereo(audio);
  }
}
