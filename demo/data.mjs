// Runs the real database setup and the made-up data against PGlite, then saves the result as one file.
import { registerHooks } from 'node:module';
import fs from 'node:fs';
import { gzipSync } from 'node:zlib';
import { PGlite } from '@electric-sql/pglite';
import * as shim from './shims/pg.mjs';

const here = new URL('./shims/pg.mjs', import.meta.url).href;
registerHooks({ resolve: (name, context, next) => (name === 'pg' ? { url: here, shortCircuit: true } : next(name, context)) });
process.env.DEMO_PASSWORD = 'demo-pass-123';
process.env.DATABASE_URL = 'postgres://demo/demo';
const db = new PGlite();
await shim.useDatabase(db);
// Only an upgrade from the old version needs this function, and the demo starts empty.
await db.exec("CREATE FUNCTION crypt(text, text) RETURNS text LANGUAGE sql AS 'SELECT NULL::text'");
await import('../backend/scripts/demo.js');
if (process.exitCode) process.exit();
await db.exec('VACUUM FULL ANALYZE');
await db.exec('SELECT pg_switch_wal()');
await db.exec('CHECKPOINT');
const tar = Buffer.from(await (await db.dumpDataDir('none')).arrayBuffer());
const { rows: [end] } = await db.query('SELECT f.file_name AS file, f.file_offset AS used FROM pg_walfile_name_offset(pg_current_wal_insert_lsn()) f');
fs.writeFileSync(process.argv[2], gzipSync(withoutOldJournal(tar, end.file, end.used), { level: 9 }));
process.exit();

/** Postgres keeps 16 MB journal files. Only the part after the last checkpoint matters, so drop the rest. */
function withoutOldJournal(whole, file, used) {
  const keep = [];
  for (let at = 0; at + 512 <= whole.length;) {
    const name = whole.toString('utf8', at, at + 100).replace(/\0.*$/s, '');
    if (!name) break;
    const size = Number.parseInt(whole.toString('utf8', at + 124, at + 136), 8) || 0;
    const next = at + 512 + Math.ceil(size / 512) * 512;
    const journal = name.match(/pg_wal\/([0-9A-F]{24})$/)?.[1];
    if (!journal || journal === file) {
      if (journal) whole.fill(0, at + 512 + Math.min(size, used + 65536), at + 512 + size);
      keep.push(whole.subarray(at, next));
    }
    at = next;
  }
  return Buffer.concat([...keep, Buffer.alloc(1024)]);
}
