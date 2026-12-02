// Pure model for Marquee (no react-native imports): decides whether a title needs to scroll and builds the
// keyframes of one loop (pause at rest, then slide one copy + gap to the left so the second copy lands in place).

export interface MarqueeInput {
  textWidth: number;
  containerWidth: number;
  /** Space between the two copies (pt). */
  gap: number;
  /** Scroll speed in pt/s. */
  speed: number;
  /** Rest time at the start of each loop. */
  pauseMs: number;
}

export interface MarqueePlan {
  scroll: boolean;
  /** Distance travelled per loop (text width + gap). */
  distance: number;
  /** Full loop duration including the pause. */
  durationMs: number;
  /** Fraction of the loop spent resting at 0 (0..1). */
  pauseFraction: number;
}

const NO_SCROLL: MarqueePlan = { scroll: false, distance: 0, durationMs: 0, pauseFraction: 0 };

/** Text that overflows by less than half a point is treated as fitting (rounding noise between measurements). */
export function needsMarquee(textWidth: number, containerWidth: number): boolean {
  return containerWidth > 0 && textWidth - containerWidth > 0.5;
}

export function planMarquee({ textWidth, containerWidth, gap, speed, pauseMs }: MarqueeInput): MarqueePlan {
  if (!needsMarquee(textWidth, containerWidth) || !(speed > 0)) return NO_SCROLL;
  const distance = Math.round(textWidth + Math.max(0, gap));
  const travelMs = Math.round((distance / speed) * 1000);
  const pause = Math.max(0, Math.round(pauseMs));
  const durationMs = travelMs + pause;
  return { scroll: true, distance, durationMs, pauseFraction: durationMs > 0 ? pause / durationMs : 0 };
}

export type MarqueeKeyframes = Record<string, { transform: { translateX: number }[] }>;

/** CSS keyframes for one loop: rest at 0 until the pause ends, then slide linearly to -distance. */
export function marqueeKeyframes(plan: MarqueePlan): MarqueeKeyframes {
  const restEnd = `${Math.round(plan.pauseFraction * 10000) / 100}%`;
  const frames: MarqueeKeyframes = { '0%': { transform: [{ translateX: 0 }] } };
  if (plan.pauseFraction > 0) frames[restEnd] = { transform: [{ translateX: 0 }] };
  frames['100%'] = { transform: [{ translateX: -plan.distance }] };
  return frames;
}
