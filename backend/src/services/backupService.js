import { execFile } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdir, readdir, rename, rm, stat } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { today } from '../config/env.js';
import { ApiError } from '../utils/apiError.js';

const run = promisify(execFile);
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');
const folder = path.resolve(root, process.env.BACKUP_DIR || 'runtime/backups');
const keep = Math.max(1, Number(process.env.BACKUP_KEEP) || 30);
let lastError = null;

function pgDump() {
  if (process.env.PG_DUMP) return process.env.PG_DUMP;
  const bundled = path.join(root, 'tools/pgsql/bin', process.platform === 'win32' ? 'pg_dump.exe' : 'pg_dump');
  return existsSync(bundled) ? bundled : 'pg_dump';
}
async function list() {
  if (!existsSync(folder)) return [];
  const names = (await readdir(folder)).filter((n) => /^coal-tms-.*\.dump$/.test(n)).sort().reverse();
  return Promise.all(names.map(async (name) => { const s = await stat(path.join(folder, name)); return { name, size: s.size, created_at: s.mtime }; }));
}
export async function backupStatus() {
  return { folder, keep, automatic: process.env.AUTO_BACKUP !== 'false', last_error: lastError, files: await list() };
}
export async function runBackup() {
  await mkdir(folder, { recursive: true, mode: 0o700 });
  const name = `coal-tms-${today()}-${new Date().toTimeString().slice(0, 8).replaceAll(':', '')}.dump`;
  const target = path.join(folder, name);
  // The password goes through the environment so it never shows in the process list.
  const url = new URL(process.env.DATABASE_URL);
  const env = { ...process.env, PGPASSWORD: decodeURIComponent(url.password) };
  url.password = '';
  if (process.env.DATABASE_SSL && process.env.DATABASE_SSL !== 'false') env.PGSSLMODE = 'require';
  try {
    await run(pgDump(), ['--format=custom', '--no-owner', `--file=${target}.part`, url.toString()], { env, timeout: 10 * 60 * 1000, windowsHide: true });
    await rename(`${target}.part`, target);
    lastError = null;
  } catch (error) {
    await rm(`${target}.part`, { force: true });
    lastError = error.code === 'ENOENT'
      ? 'pg_dump was not found. Install the PostgreSQL tools or set PG_DUMP in backend/.env.'
      : `Backup failed: ${String(error.stderr || error.message).split('\n')[0].slice(0, 200)}`;
    throw new ApiError(503, lastError);
  }
  for (const old of (await list()).slice(keep)) await rm(path.join(folder, old.name), { force: true });
  return backupStatus();
}
/** One backup a day while the server is up. */
export async function backupIfDue() {
  if (process.env.AUTO_BACKUP === 'false') return;
  const newest = (await list())[0];
  if (newest && Date.now() - newest.created_at.getTime() < 23 * 3600 * 1000) return;
  await runBackup().catch((error) => console.error(error.message));
}
