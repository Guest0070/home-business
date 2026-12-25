import pg from 'pg';
import { isProduction, timezone } from './env.js';
import { currentUserId } from './context.js';

// Keep DATE columns as plain 'YYYY-MM-DD'. Turning them into JS dates moved
// every date back a day for users east of Greenwich.
pg.types.setTypeParser(1082, (value) => value);

export function sslOption(mode = process.env.DATABASE_SSL) {
  if (mode === 'true') return { rejectUnauthorized: true };
  if (mode === 'no-verify') return { rejectUnauthorized: false };
  return undefined;
}

export const pool = new pg.Pool({
  connectionString: process.env.DATABASE_URL,
  ssl: sslOption(),
  max: 15,
  idleTimeoutMillis: 30000,
  connectionTimeoutMillis: 8000,
  // CURRENT_DATE must mean "today in India" even when the database server runs on UTC.
  onConnect: (client) => client.query(`SET TIME ZONE '${timezone.replaceAll("'", '')}'`)
});
pool.on('error', (error) => console.error('Idle database connection failed:', error.message));

/**
 * A borrowed connection whose loss cannot take the server down. Without a listener,
 * PostgreSQL restarting in the middle of a save would end the whole app.
 */
export async function borrow() {
  const client = await pool.connect();
  let lost = null;
  const onError = (error) => { lost = error; console.error('Database connection lost:', error.message); };
  client.on('error', onError);
  return { client, giveBack: () => { client.off('error', onError); client.release(lost || undefined); } };
}

export async function withTransaction(work) {
  const { client, giveBack } = await borrow();
  try {
    await client.query('BEGIN');
    await client.query("SELECT set_config('app.user_id', $1, TRUE)", [currentUserId()]);
    const result = await work(client);
    await client.query('COMMIT');
    return result;
  } catch (error) {
    await client.query('ROLLBACK').catch(() => {});
    throw error;
  } finally {
    giveBack();
  }
}

export async function query(text, params = []) {
  if (/^\s*(insert|update|delete)\b/i.test(text)) {
    return withTransaction((client) => client.query(text, params));
  }
  const startedAt = Date.now();
  const result = await pool.query(text, params);
  if (!isProduction && Date.now() - startedAt > 250) console.warn(`Slow query: ${Date.now() - startedAt}ms`, text.slice(0, 200));
  return result;
}
