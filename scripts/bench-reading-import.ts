// Fresh processes prevent the module cache from making the second import look faster.
import { resolve } from 'node:path';
if (!process.argv[2]) throw new Error('Pass a baseline checkout directory');
const baseline = resolve(process.argv[2], 'src/player/lyricsReadings.ts');
const candidate = resolve(import.meta.dir, '../src/player/lyricsReadings.ts');
const timings = { before: [] as number[], after: [] as number[] };
for (let i=-3;i<21;i++) {
  for (const [label, source] of i % 2 ? [['after',candidate],['before',baseline]] as const : [['before',baseline],['after',candidate]] as const) {
    const code = `const start=performance.now(); const m=await import(${JSON.stringify(source)}); const ms=performance.now()-start; if(!m.hasNonLatin('世界')||typeof m.generateReadings!=='function')throw new Error('Invalid reading module'); console.log(ms);`;
    const result = Bun.spawnSync([process.execPath, '--eval', code]);
    if (result.exitCode) throw new Error(result.stderr.toString());
    if (i>=0) timings[label].push(Number(result.stdout.toString().trim()));
  }
}
const median = (v: number[]) => [...v].sort((a,b)=>a-b)[Math.floor(v.length/2)];
console.log(JSON.stringify({ scope:'Fresh Bun process import, including host resolution/transpilation; not Hermes or phone startup',
  beforeMedianMs:median(timings.before), afterMedianMs:median(timings.after), timings },null,2));
