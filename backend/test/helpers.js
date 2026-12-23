import pg from 'pg';

const admin = process.env.TEST_DATABASE_URL || process.env.DATABASE_URL;
if (!admin) throw new Error('Set TEST_DATABASE_URL to a PostgreSQL server the tests may create databases on.');

/** Makes an empty database for one test file and points the app at it. Import the app only afterwards. */
export async function freshDatabase(name) {
  const db = `coal_tms_test_${name}_${process.pid}`;
  const client = new pg.Client({ connectionString: admin });
  await client.connect();
  await client.query(`DROP DATABASE IF EXISTS ${db}`);
  await client.query(`CREATE DATABASE ${db}`);
  await client.end();
  const url = new URL(admin);
  url.pathname = `/${db}`;
  Object.assign(process.env, { DATABASE_URL: url.toString(), NODE_ENV: 'test', JWT_SECRET: 'test-secret-that-is-long-enough-123', SETUP_CODE: '12345678', AUTO_BACKUP: 'false' });
  return async () => {
    const c = new pg.Client({ connectionString: admin });
    await c.connect();
    await c.query(`DROP DATABASE IF EXISTS ${db} WITH (FORCE)`);
    await c.end();
  };
}

export function clientFor(base) {
  return function as(token) {
    const call = async (method, path, body) => {
      const isForm = body instanceof FormData;
      const res = await fetch(`${base}${path}`, {
        method,
        headers: { ...(token && { authorization: `Bearer ${token}` }), ...(body && !isForm && { 'content-type': 'application/json' }) },
        body: body && (isForm ? body : JSON.stringify(body))
      });
      const buffer = Buffer.from(await res.arrayBuffer());
      let data = buffer;
      if ((res.headers.get('content-type') || '').includes('json')) data = JSON.parse(buffer.toString() || 'null');
      return { status: res.status, body: data, headers: res.headers };
    };
    return { get: (p) => call('GET', p), post: (p, b) => call('POST', p, b), put: (p, b) => call('PUT', p, b), patch: (p, b) => call('PATCH', p, b), del: (p) => call('DELETE', p) };
  };
}
