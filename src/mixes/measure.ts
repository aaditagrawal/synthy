// Tiny timing helper for the bench scripts (not used by production code).

export function measure(name: string, run: (i: number) => unknown, opts: { warmup?: number; samples?: number } = {}): { name: string; median: number; p95: number } {
  const warmup = opts.warmup ?? 3;
  const samples = opts.samples ?? 15;
  for (let i = 0; i < warmup; i++) run(i);
  const times: number[] = [];
  for (let i = 0; i < samples; i++) {
    const t0 = performance.now();
    run(i);
    times.push(performance.now() - t0);
  }
  times.sort((a, b) => a - b);
  const median = times[Math.floor(times.length / 2)];
  const p95 = times[Math.min(times.length - 1, Math.ceil(times.length * 0.95) - 1)];
  console.log(`${name.padEnd(58)} median ${median.toFixed(2).padStart(8)} ms   p95 ${p95.toFixed(2).padStart(8)} ms`);
  return { name, median, p95 };
}
