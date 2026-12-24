// node-postgres on top of PGlite. There is one connection, and the demo answers one request at a time, so transactions stay whole.
import { Buffer } from 'buffer';
let db; let numbers;
export async function useDatabase(pglite) {
  db = pglite;
  await db.waitReady;
  // node-postgres sends every value as text and lets Postgres read it. Do the same for each type.
  const { rows } = await db.query('SELECT oid::int4 AS oid FROM pg_type');
  numbers = Object.fromEntries(rows.map((r) => [r.oid, asText]));
  await db.exec("SET TIME ZONE 'Asia/Kolkata'");
}
const quote = (v) => `"${String(v).replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`;
function asText(v) {
  if (v === null || v === undefined) return null;
  if (v instanceof Date) return v.toISOString();
  if (v instanceof Uint8Array) return `\\x${Buffer.from(v).toString('hex')}`;
  if (Array.isArray(v)) return `{${v.map((x) => (x === null || x === undefined ? 'NULL' : Array.isArray(x) ? asText(x) : quote(asText(x)))).join(',')}}`;
  return typeof v === 'object' ? JSON.stringify(v) : String(v);
}
const same = (v) => v;
const parsers = {
  20: same, 1700: same, 1082: same, 1083: same, 2950: same, 25: same, 1043: same, 1042: same,
  1184: (v) => new Date(v.replace(' ', 'T').replace(/([+-]\d\d)$/, '$1:00')), 1114: (v) => new Date(v.replace(' ', 'T')), 17: (v) => Buffer.from(v.slice(2), 'hex')
};
async function run(sql, params) {
  // Random ids are built into Postgres now, so the old helper extension is not needed.
  const text = sql.replace(/CREATE EXTENSION[^;]*;/gi, '');
  const results = params?.length ? [await db.query(text, params.map(asText), { parsers, serializers: numbers })] : await db.exec(text, { parsers });
  const last = results.at(-1) || { rows: [], fields: [] };
  return { rows: last.rows, fields: last.fields, rowCount: last.fields?.length && last.rows.length ? last.rows.length : last.affectedRows || 0 };
}
class Client { query(text, params) { return run(text, params); } release() {} on() {} off() {} async connect() {} async end() {} }
class Pool extends Client { async connect() { return new Client(); } }
export default { Pool, Client, types: { setTypeParser() {} } };
