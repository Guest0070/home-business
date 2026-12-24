import { createHash } from 'node:crypto';
import { readdir, readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { borrow, pool } from './db.js';

const dbDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../db');

async function dropViews(client) {
  const views = await client.query("SELECT table_name FROM information_schema.views WHERE table_schema = 'public'");
  for (const { table_name: name } of views.rows) await client.query(`DROP VIEW IF EXISTS "${name}" CASCADE`);
}

/** True when this start will change the structure of a database that already holds data. */
export async function upgradeWaiting() {
  const files = (await readdir(path.join(dbDir, 'migrations'))).filter((f) => f.endsWith('.sql'));
  if (!(await pool.query("SELECT to_regclass('public.trips') AS t")).rows[0].t) return false;
  if (!(await pool.query("SELECT to_regclass('public.schema_migrations') AS t")).rows[0].t) return true;
  const done = new Set((await pool.query('SELECT name FROM schema_migrations')).rows.map((r) => r.name));
  return files.some((f) => !done.has(f));
}

/** Brings any database, empty or old, to the current structure. Runs on every start. */
export async function migrate({ log = console.log } = {}) {
  const { client, giveBack } = await borrow();
  try {
    await client.query('SELECT pg_advisory_lock(724501)');
    await client.query('CREATE TABLE IF NOT EXISTS schema_migrations (name TEXT PRIMARY KEY, checksum TEXT, applied_at TIMESTAMPTZ NOT NULL DEFAULT NOW())');
    const done = new Map((await client.query('SELECT name, checksum FROM schema_migrations')).rows.map((r) => [r.name, r.checksum]));
    const files = (await readdir(path.join(dbDir, 'migrations'))).filter((f) => f.endsWith('.sql')).sort();
    const pending = files.filter((f) => !done.has(f));
    const viewSql = await readFile(path.join(dbDir, 'views.sql'), 'utf8');
    const viewSum = createHash('sha256').update(viewSql).digest('hex');

    for (const file of pending) {
      const sql = await readFile(path.join(dbDir, 'migrations', file), 'utf8');
      await client.query('BEGIN');
      try {
        await dropViews(client);
        await client.query(sql);
        await client.query('INSERT INTO schema_migrations (name) VALUES ($1)', [file]);
        await client.query('COMMIT');
        log(`Database updated: ${file}`);
      } catch (error) {
        await client.query('ROLLBACK');
        throw new Error(`Database update ${file} failed, nothing from it was saved: ${error.message}`);
      }
    }
    if (pending.length || done.get('views') !== viewSum) {
      await client.query('BEGIN');
      try {
        await dropViews(client);
        await client.query(viewSql);
        await client.query(
          'INSERT INTO schema_migrations (name, checksum) VALUES ($1, $2) ON CONFLICT (name) DO UPDATE SET checksum = $2, applied_at = NOW()',
          ['views', viewSum]
        );
        await client.query('COMMIT');
      } catch (error) {
        await client.query('ROLLBACK');
        throw error;
      }
    }
  } finally {
    await client.query('SELECT pg_advisory_unlock(724501)').catch(() => {});
    giveBack();
  }
}
