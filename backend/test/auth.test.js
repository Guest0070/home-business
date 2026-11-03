import assert from 'node:assert/strict';
import { after, before, beforeEach, describe, it, mock } from 'node:test';
import bcrypt from 'bcryptjs';
import jwt from 'jsonwebtoken';

const JWT_SECRET = 'test-secret-that-is-long-enough-for-the-check';
process.env.JWT_SECRET = JWT_SECRET;
process.env.DATABASE_URL = 'postgres://unused:unused@127.0.0.1:1/unused';
process.env.SERVE_FRONTEND = 'false';

const { default: app } = await import('../src/app.js');
const { pool } = await import('../src/config/db.js');
const { jwtSecretProblem } = await import('../src/config/secrets.js');

const SOME_ID = '00000000-0000-4000-8000-000000000000';

// Every route an operations user must not reach.
const managerOnly = [
  ['GET', '/api/dashboard'],
  ['GET', '/api/dashboard/charts'],
  ['GET', '/api/dashboard/exceptions'],
  ['GET', '/api/banking/accounts'],
  ['GET', '/api/banking/transactions'],
  ['GET', '/api/banking/loans'],
  ['POST', '/api/banking/accounts'],
  ['GET', '/api/payments'],
  ['GET', '/api/payments/ledger'],
  ['POST', '/api/payments'],
  ['DELETE', `/api/payments/${SOME_ID}`],
  ['POST', '/api/payments/reconciliation/import'],
  ['GET', '/api/reports/trip-profit'],
  ['GET', '/api/reports/bank-accounts'],
  ['GET', '/api/reports/bank-loans'],
  ['GET', '/api/reports/salary-payments'],
  ['GET', '/api/exports/bank-transactions'],
  ['GET', '/api/exports/payments'],
  ['GET', '/api/workspace/tables'],
  ['GET', '/api/workspace/banking'],
  ['GET', '/api/workspace/salary/export.csv'],
  ['PATCH', `/api/workspace/trips/${SOME_ID}`],
  ['POST', '/api/workspace/sheets/jobs'],
  ['GET', '/api/google/status'],
  ['GET', '/api/google/auth-url'],
  ['POST', '/api/google/connected-sheets/trips'],
  ['GET', '/api/drivers/salary-payments'],
  ['POST', '/api/drivers/salary-payments'],
  ['GET', '/api/trips/export'],
  ['GET', '/api/trips/template'],
  ['POST', '/api/trips/import']
];

// Daily operations work that must keep working for an operations user.
const operations = [
  ['GET', '/api/trips'],
  ['GET', '/api/vehicles'],
  ['GET', '/api/drivers'],
  ['GET', '/api/delivery-orders'],
  ['GET', '/api/routes'],
  ['GET', '/api/mines'],
  ['GET', '/api/factories'],
  ['GET', '/api/compliance/summary'],
  ['GET', '/api/gps/vehicles'],
  ['GET', '/api/auth/me']
];

let server;
let baseUrl;
let queryMock;

function tokenFor(role) {
  return jwt.sign({ id: SOME_ID, name: 'Test', email: 'test@example.com', role }, JWT_SECRET);
}

function send(method, path, { token, body } = {}) {
  return fetch(`${baseUrl}${path}`, {
    method,
    headers: {
      'Content-Type': 'application/json',
      ...(token ? { Authorization: `Bearer ${token}` } : {})
    },
    body: body ? JSON.stringify(body) : undefined
  });
}

before(async () => {
  await new Promise((resolve) => {
    server = app.listen(0, '127.0.0.1', resolve);
  });
  baseUrl = `http://127.0.0.1:${server.address().port}`;
});

after(async () => {
  await new Promise((resolve) => server.close(resolve));
  await pool.end();
});

beforeEach(() => {
  queryMock?.mock.restore();
  queryMock = mock.method(pool, 'query', async () => ({ rows: [] }));
});

describe('registration', () => {
  it('has no public sign-up route', async () => {
    const response = await send('POST', '/api/auth/register', {
      body: { name: 'Stranger', email: 'stranger@example.com', password: 'password123', role: 'company' }
    });
    assert.ok([401, 404].includes(response.status), `got ${response.status}`);
    assert.equal(queryMock.mock.callCount(), 0);
  });

  it('does not let a logged-in non-admin create users', async () => {
    for (const role of ['user', 'company']) {
      const response = await send('POST', '/api/users', {
        token: tokenFor(role),
        body: { name: 'New Admin', email: 'new@example.com', password: 'password123', role: 'admin' }
      });
      assert.equal(response.status, 403, role);
    }
    assert.equal(queryMock.mock.callCount(), 0);
  });

  it('does not let an admin create a user with the retired password', async () => {
    const response = await send('POST', '/api/users', {
      token: tokenFor('admin'),
      body: { name: 'New User', email: 'new@example.com', password: 'Admin@12345', role: 'user' }
    });
    assert.equal(response.status, 400);
    assert.equal(queryMock.mock.callCount(), 0);
  });
});

describe('route access', () => {
  for (const [method, path] of [...managerOnly, ...operations]) {
    it(`${method} ${path} rejects anonymous requests`, async () => {
      const response = await send(method, path);
      assert.equal(response.status, 401);
    });
  }

  for (const [method, path] of managerOnly) {
    it(`${method} ${path} rejects the user role`, async () => {
      const response = await send(method, path, { token: tokenFor('user') });
      assert.equal(response.status, 403);
      assert.equal(queryMock.mock.callCount(), 0);
    });

    for (const role of ['admin', 'company']) {
      it(`${method} ${path} passes the role check for ${role}`, async () => {
        const response = await send(method, path, { token: tokenFor(role) });
        assert.notEqual(response.status, 401);
        assert.notEqual(response.status, 403);
      });
    }
  }

  for (const [method, path] of operations) {
    it(`${method} ${path} stays open to the user role`, async () => {
      const response = await send(method, path, { token: tokenFor('user') });
      assert.notEqual(response.status, 401);
      assert.notEqual(response.status, 403);
    });
  }

  it('rejects a token signed with a different secret', async () => {
    const forged = jwt.sign({ id: SOME_ID, role: 'admin' }, 'change-this-to-a-long-random-production-secret');
    const response = await send('GET', '/api/reports/bank-accounts', { token: forged });
    assert.equal(response.status, 401);
  });

  it('rejects an unsigned token', async () => {
    const encode = (value) => Buffer.from(JSON.stringify(value)).toString('base64url');
    const forged = `${encode({ alg: 'none', typ: 'JWT' })}.${encode({ id: SOME_ID, role: 'admin' })}.`;
    const response = await send('GET', '/api/reports/bank-accounts', { token: forged });
    assert.equal(response.status, 401);
  });
});

describe('login', () => {
  function storedUser(password) {
    return {
      id: SOME_ID,
      name: 'System Admin',
      email: 'admin@coal-tms.local',
      password_hash: bcrypt.hashSync(password, 4),
      role: 'admin',
      company_name: null,
      is_active: true
    };
  }

  function mockStoredUser(user) {
    queryMock.mock.restore();
    queryMock = mock.method(pool, 'query', async () => ({ rows: [user] }));
  }

  it('refuses the retired default password and returns no token', async () => {
    mockStoredUser(storedUser('Admin@12345'));
    const response = await send('POST', '/api/auth/login', {
      body: { email: 'admin@coal-tms.local', password: 'Admin@12345' }
    });
    const body = await response.json();
    assert.equal(response.status, 403);
    assert.equal(body.token, undefined);
  });

  it('accepts a correct password without exposing the hash', async () => {
    mockStoredUser(storedUser('a-new-strong-password'));
    const response = await send('POST', '/api/auth/login', {
      body: { email: 'admin@coal-tms.local', password: 'a-new-strong-password' }
    });
    const body = await response.json();
    assert.equal(response.status, 200);
    assert.ok(body.token);
    assert.equal(body.user.password_hash, undefined);
  });

  it('refuses a wrong password', async () => {
    mockStoredUser(storedUser('a-new-strong-password'));
    const response = await send('POST', '/api/auth/login', {
      body: { email: 'admin@coal-tms.local', password: 'wrong-password' }
    });
    assert.equal(response.status, 401);
  });

  it('refuses an inactive user', async () => {
    mockStoredUser({ ...storedUser('a-new-strong-password'), is_active: false });
    const response = await send('POST', '/api/auth/login', {
      body: { email: 'admin@coal-tms.local', password: 'a-new-strong-password' }
    });
    assert.equal(response.status, 401);
  });
});

describe('jwtSecretProblem', () => {
  it('rejects missing, published, and short secrets', () => {
    assert.ok(jwtSecretProblem(undefined));
    assert.ok(jwtSecretProblem(''));
    assert.ok(jwtSecretProblem('change-this-to-a-long-random-production-secret'));
    assert.ok(jwtSecretProblem('use-a-long-random-secret'));
    assert.ok(jwtSecretProblem('local-1700000000-change-me'));
  });

  it('accepts a long random secret', () => {
    assert.equal(jwtSecretProblem('a'.repeat(64)), null);
  });
});
