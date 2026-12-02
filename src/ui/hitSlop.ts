// Pure helper: extra touch area so every control reaches the 48 dp minimum target (Android/Material guidance,
// parity-r1 W25). Visuals keep the measured board sizes; only the invisible touch area grows.

export interface Insets {
  top: number;
  bottom: number;
  left: number;
  right: number;
}

/** Minimum effective touch target in dp/pt for every interactive control. */
export const MIN_TOUCH_TARGET = 48;

/** Hit slop that grows a `width` x `height` control to at least `min` pt in each direction. */
export function hitSlopFor(width: number, height: number = width, min = MIN_TOUCH_TARGET): Insets {
  const h = Math.max(0, Math.ceil((min - width) / 2));
  const v = Math.max(0, Math.ceil((min - height) / 2));
  return { top: v, bottom: v, left: h, right: h };
}
