// Desktop/Bun comparison, not a claim about phone latency. Uses one file-backed WAL database,
// identical synthetic documents and the production index/cache implementations.
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { detachCurrentDb, setCurrentDb } from '../src/db/core';
import { CONNECTION_PRAGMAS, migrate } from '../src/db/schema';
import { createBunDb } from '../src/db/testing/bunSqlite';
import { loadPersistentIndex } from '../src/features/search/persistentIndex';
import { buildShards, warmShards } from '../src/features/search/shardedIndex';
import type { SearchDoc } from '../src/search/fuzzy';

const count = Number(process.argv[2] ?? 20_000);
const dir = mkdtempSync(join(tmpdir(), 'beatly-cache-bench-'));
const conn = createBunDb(join(dir, 'library.db'));
const time = async <T>(fn:()=>Promise<T>) => { const start=performance.now(); const value=await fn(); return {ms:Math.round((performance.now()-start)*10)/10,value}; };
try {
  await conn.execAsync(CONNECTION_PRAGMAS); await migrate(conn); setCurrentDb(conn,'bench');
  const docs: SearchDoc[]=Array.from({length:count},(_,i)=>({id:`s${i}`,kind:'song',fields:[`Autumn track ${i}`,`Artist ${i%241}`,`Album ${Math.floor(i/12)}`]}));
  await conn.execAsync('BEGIN');
  for(const d of docs) await conn.runAsync('INSERT INTO songs(id,title,display_artist,album) VALUES (?,?,?,?)',[d.id,...d.fields]);
  await conn.execAsync('COMMIT');
  const baseline=await time(async()=>{const s=await buildShards(docs);await warmShards(s);});
  const cold=await time(()=>loadPersistentIndex(conn));
  const restart=await time(()=>loadPersistentIndex(conn));
  const noChange=await time(()=>loadPersistentIndex(conn,restart.value.shards));
  await conn.runAsync("UPDATE songs SET title='Changed title' WHERE id='s3'");
  const delta=await time(()=>loadPersistentIndex(conn,noChange.value.shards));
  const bytes=await conn.getFirstAsync<{bytes:number}>('SELECT SUM(length(payload) + length(vectors)) AS bytes FROM search_shards');
  console.log(JSON.stringify({runtime:`Bun ${Bun.version}, desktop SQLite WAL, one sample per operation`,tracks:count,baselineBuildAndDictionaryMs:baseline.ms,coldPrepareAndPersistMs:cold.ms,warmHydrateMs:restart.ms,warmStats:restart.value.stats,unchangedMs:noChange.ms,unchangedStats:noChange.value.stats,oneEditMs:delta.ms,oneEditStats:delta.value.stats,cacheBytes:bytes?.bytes},null,2));
}finally{await detachCurrentDb();await conn.closeAsync();rmSync(dir,{recursive:true,force:true});}
