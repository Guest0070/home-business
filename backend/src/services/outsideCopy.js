import { execFile } from 'node:child_process';
import { createCipheriv, createDecipheriv, createHash, createHmac, randomBytes, scryptSync } from 'node:crypto';
import { createReadStream, createWriteStream, existsSync } from 'node:fs';
import { mkdir, open, readdir, readFile, rename, rm, stat, writeFile } from 'node:fs/promises';
import http from 'node:http';
import https from 'node:https';
import path from 'node:path';
import { pipeline } from 'node:stream/promises';
import { promisify } from 'node:util';
import pg from 'pg';
import { query } from '../config/db.js';
import { ApiError } from '../utils/apiError.js';

// A second, encrypted copy of each daily backup, away from this computer: another disk or shared folder, an S3 kind of storage, or both.
const run = promisify(execFile);
const magic = Buffer.from('CTMS1');
const settings = () => ({
  folder: process.env.BACKUP_COPY_DIR || null,
  s3: process.env.BACKUP_S3_ENDPOINT && process.env.BACKUP_S3_BUCKET && process.env.BACKUP_S3_KEY && process.env.BACKUP_S3_SECRET
    ? { endpoint: process.env.BACKUP_S3_ENDPOINT, bucket: process.env.BACKUP_S3_BUCKET, key: process.env.BACKUP_S3_KEY, secret: process.env.BACKUP_S3_SECRET, region: process.env.BACKUP_S3_REGION || 'auto' } : null
});
export const outsideIsSet = () => { const s = settings(); return Boolean(s.folder || s.s3); };

const stateFile = (folder) => path.join(folder, 'outside.json');
const readState = async (folder) => { try { return JSON.parse(await readFile(stateFile(folder), 'utf8')); } catch { return {}; } };
const saveState = async (folder, change) => { const next = { ...(await readState(folder)), ...change }; await writeFile(stateFile(folder), JSON.stringify(next, null, 1), { mode: 0o600 }); return next; };

/** The key that opens the copies. Made once; the owner writes it on paper, because without it the copies are useless. */
export async function copyKey(folder) {
  if (process.env.BACKUP_KEY) return process.env.BACKUP_KEY;
  const file = path.join(folder, 'copy.key');
  if (!existsSync(file)) {
    await mkdir(folder, { recursive: true, mode: 0o700 });
    const letters = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
    const text = [...randomBytes(24)].map((b) => letters[b % letters.length]).join('').match(/.{4}/g).join('-');
    await writeFile(file, text, { mode: 0o600, flag: 'wx' }).catch((error) => { if (error.code !== 'EEXIST') throw error; });
  }
  return (await readFile(file, 'utf8')).trim();
}
const keyFrom = (text, salt) => scryptSync(text.toUpperCase().replace(/[^A-Z0-9]/g, '') || text, salt, 32, { N: 32768, r: 8, maxmem: 64 * 1024 * 1024 });

export async function encryptFile(source, target, key) {
  const salt = randomBytes(16); const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', keyFrom(key, salt), iv);
  const out = createWriteStream(target, { mode: 0o600 });
  out.write(Buffer.concat([magic, salt, iv]));
  await pipeline(createReadStream(source), cipher, out, { end: false });
  await new Promise((done, fail) => { out.on('error', fail); out.end(cipher.getAuthTag(), done); });
}
export async function decryptFile(source, target, key) {
  const { size } = await stat(source);
  const file = await open(source);
  const head = Buffer.alloc(33); const tag = Buffer.alloc(16);
  try { await file.read(head, 0, 33, 0); await file.read(tag, 0, 16, Math.max(size - 16, 0)); } finally { await file.close(); }
  if (size < 50 || !head.subarray(0, 5).equals(magic)) throw new ApiError(400, 'This is not an encrypted backup copy');
  const decipher = createDecipheriv('aes-256-gcm', keyFrom(key, head.subarray(5, 21)), head.subarray(21, 33));
  decipher.setAuthTag(tag);
  try { await pipeline(createReadStream(source, { start: 33, end: size - 17 }), decipher, createWriteStream(target, { mode: 0o600 })); } catch (error) {
    await rm(target, { force: true });
    throw new ApiError(400, /auth/i.test(error.message) ? 'The key is wrong, or the file is damaged' : error.message);
  }
}

/** One signed request to an S3 kind of storage (Amazon, Cloudflare R2, Backblaze B2, Wasabi). */
async function s3Request(s3, method, name, file) {
  const url = new URL(`${s3.endpoint.replace(/\/$/, '')}/${s3.bucket}/${name.split('/').map(encodeURIComponent).join('/')}`);
  const stamp = new Date().toISOString().replace(/[-:]|\.\d+/g, '');
  const day = stamp.slice(0, 8);
  const hash = createHash('sha256');
  if (file && method === 'PUT') await pipeline(createReadStream(file), hash, { end: true });
  const payload = file && method === 'PUT' ? hash.digest('hex') : createHash('sha256').update('').digest('hex');
  const scope = `${day}/${s3.region}/s3/aws4_request`;
  const canonical = [method, url.pathname, '', `host:${url.host}`, `x-amz-content-sha256:${payload}`, `x-amz-date:${stamp}`, '', 'host;x-amz-content-sha256;x-amz-date', payload].join('\n');
  const mac = (key, text) => createHmac('sha256', key).update(text).digest();
  const signing = ['s3', 'aws4_request'].reduce(mac, mac(mac(`AWS4${s3.secret}`, day), s3.region));
  const signature = createHmac('sha256', signing).update(['AWS4-HMAC-SHA256', stamp, scope, createHash('sha256').update(canonical).digest('hex')].join('\n')).digest('hex');
  const headers = { host: url.host, 'x-amz-content-sha256': payload, 'x-amz-date': stamp, authorization: `AWS4-HMAC-SHA256 Credential=${s3.key}/${scope}, SignedHeaders=host;x-amz-content-sha256;x-amz-date, Signature=${signature}` };
  if (method === 'PUT') headers['content-length'] = (await stat(file)).size;
  const response = await new Promise((done, fail) => {
    const request = (url.protocol === 'http:' ? http : https).request(url, { method, headers, timeout: 120000 }, done);
    request.on('error', fail); request.on('timeout', () => request.destroy(new Error('The storage did not answer')));
    if (method === 'PUT') pipeline(createReadStream(file), request).catch(fail); else request.end();
  });
  if (response.statusCode >= 300) {
    let text = ''; for await (const part of response) { text += part; if (text.length > 2000) break; }
    throw new Error(`The storage answered ${response.statusCode}${/<Code>(.*?)<\/Code>/.exec(text)?.[1] ? ` (${/<Code>(.*?)<\/Code>/.exec(text)[1]})` : ''}`);
  }
  if (method === 'GET') await pipeline(response, createWriteStream(file, { mode: 0o600 })); else response.resume();
}

const copyName = (dump) => dump.replace(/\.dump$/, '.enc');
/** Sends one finished backup away. A failure is remembered and shown, and tried again within the hour. */
export async function sendOutside(folder, dump, keep = 30) {
  if (!outsideIsSet()) return null;
  const { folder: copyDir, s3 } = settings();
  const name = copyName(dump);
  const made = path.join(folder, `${name}.part`);
  const places = [];
  try {
    await encryptFile(path.join(folder, dump), made, await copyKey(folder));
    if (copyDir) {
      if (!existsSync(copyDir)) throw new Error(`The folder ${copyDir} is not there. Is the disk plugged in?`);
      const target = path.join(copyDir, name);
      await pipeline(createReadStream(made), createWriteStream(`${target}.part`));
      await rename(`${target}.part`, target);
      for (const old of (await readdir(copyDir)).filter((n) => /^coal-tms-.*\.enc$/.test(n)).sort().reverse().slice(keep)) await rm(path.join(copyDir, old), { force: true });
      places.push(copyDir);
    }
    if (s3) { await s3Request(s3, 'PUT', name, made); places.push(s3.bucket); }
    return await saveState(folder, { last_copy: new Date().toISOString(), name, dump, size: (await stat(made)).size, places, error: null });
  } catch (error) {
    await saveState(folder, { error: String(error.message).slice(0, 300), failed_at: new Date().toISOString() });
    throw new ApiError(503, `The outside copy failed: ${error.message}`);
  } finally { await rm(made, { force: true }); }
}

const totalsSql = "SELECT (SELECT COUNT(*) FROM trips)::int AS trips, (SELECT COUNT(*) FROM invoices)::int AS invoices, (SELECT COALESCE(SUM(amount), 0) FROM payments) AS payments, (SELECT COALESCE(SUM(amount), 0) FROM bank_transactions) AS bank";
/** Fetches the newest outside copy, opens it with the key, restores it into a spare database and counts what is in it. */
let testing = false;
export async function testOutside(folder, pgDump) {
  if (testing) throw new ApiError(409, 'A test is already running');
  testing = true;
  try { return await runTest(folder, pgDump); } finally { testing = false; }
}
async function runTest(folder, pgDump) {
  const state = await readState(folder);
  if (!state.name) throw new ApiError(409, 'There is no outside copy yet');
  const { folder: copyDir, s3 } = settings();
  const fetched = path.join(folder, `${state.name}.test`); const dump = path.join(folder, `${state.dump}.test`);
  const url = new URL(process.env.DATABASE_URL);
  const spare = `${url.pathname.slice(1).toLowerCase().replace(/\W/g, '_').slice(0, 36)}_restore_${randomBytes(5).toString('hex')}`;
  const env = { ...process.env, PGPASSWORD: decodeURIComponent(url.password) };
  if (process.env.DATABASE_SSL && process.env.DATABASE_SSL !== 'false') env.PGSSLMODE = 'require';
  const restore = pgDump.replace(/pg_dump(\.exe)?$/, 'pg_restore$1');
  let result;
  try {
    if (copyDir) await pipeline(createReadStream(path.join(copyDir, state.name)), createWriteStream(fetched)); else await s3Request(s3, 'GET', state.name, fetched);
    await decryptFile(fetched, dump, await copyKey(folder));
    const mayCreate = (await query('SELECT rolcreatedb OR rolsuper AS ok FROM pg_roles WHERE rolname = current_user')).rows[0].ok;
    if (!mayCreate) {
      const { stdout } = await run(restore, ['--list', dump], { env, timeout: 600000, windowsHide: true, maxBuffer: 20 * 1024 * 1024 });
      if (!/TABLE DATA public trips/.test(stdout)) throw new Error('The copy opened, but the trips are not in it');
      result = { full: false, note: 'The copy opened and holds all tables. For a full test, let the database login create databases: ALTER ROLE … CREATEDB.' };
    } else {
      await query(`CREATE DATABASE ${spare}`);
      const there = new URL(url); there.pathname = `/${spare}`;
      const safe = new URL(there); safe.password = '';
      try {
        await run(restore, ['--no-owner', '--no-privileges', `--dbname=${safe}`, dump], { env, timeout: 1800000, windowsHide: true, maxBuffer: 20 * 1024 * 1024 }).catch((error) => {
          // Tools newer than the server also set options it does not know. That loses nothing; any other complaint is a real failure.
          const real = String(error.stderr || error.message).split('\n').filter((l) => /ERROR:|FATAL:|could not|Command failed/i.test(l) && !/unrecognized configuration parameter/.test(l));
          if (real.length || !error.stderr) throw new Error(real[0] || error.message);
        });
        const client = new pg.Client({ connectionString: there.toString(), ssl: process.env.DATABASE_SSL && process.env.DATABASE_SSL !== 'false' ? { rejectUnauthorized: process.env.DATABASE_SSL !== 'no-verify' } : undefined });
        await client.connect();
        try { result = { full: true, ...(await client.query(totalsSql)).rows[0] }; } finally { await client.end(); }
        const now = (await query(totalsSql)).rows[0];
        if (result.trips < now.trips * 0.9) throw new Error(`The copy holds ${result.trips} trips, but the app has ${now.trips}`);
      } finally { await query(`DROP DATABASE IF EXISTS ${spare}`); }
    }
    return await saveState(folder, { last_test: new Date().toISOString(), test: result, test_error: null });
  } catch (error) {
    await saveState(folder, { test_error: String(error.stderr || error.message).split('\n')[0].slice(0, 300), test_failed_at: new Date().toISOString() });
    throw new ApiError(503, `The test failed: ${String(error.stderr || error.message).split('\n')[0]}`);
  } finally { await rm(fetched, { force: true }); await rm(dump, { force: true }); }
}
export const outsideStatus = async (folder) => { const s = settings(); return { on: outsideIsSet(), folder: s.folder, bucket: s.s3?.bucket || null, ...(await readState(folder)) }; };
