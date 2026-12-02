// Promise outcomes as values, so components and hooks need no try/catch/finally. The React Compiler
// skips any component containing try/finally, try without catch, or a conditional/logical/optional
// expression inside a try block (performance-r1 PERF-05); awaiting settle() keeps such components
// compiled and memoized. Pure TS.

export type Settled<T> = { ok: true; value: T } | { ok: false; error: unknown };

/** Runs `work` (a promise or a function returning one) and resolves with its outcome; never rejects. */
export async function settle<T>(work: Promise<T> | (() => Promise<T> | T)): Promise<Settled<T>> {
  try {
    const value = await (typeof work === 'function' ? work() : work);
    return { ok: true, value };
  } catch (error) {
    return { ok: false, error };
  }
}
