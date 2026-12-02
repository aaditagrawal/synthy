import { useEffect, useRef, type EffectCallback } from 'react';

/** One-time synchronization with an external system owned by this mounted component. */
export function useMountEffect(effect: EffectCallback): void {
  const initial = useRef(effect);
  useEffect(() => initial.current(), []);
}
