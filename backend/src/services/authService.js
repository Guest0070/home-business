import { randomBytes, randomInt, timingSafeEqual } from 'node:crypto';
import bcrypt from 'bcryptjs';
import jwt from 'jsonwebtoken';
import { query, withTransaction } from '../config/db.js';
import { permissionsFor, roleLabels } from '../config/permissions.js';
import { ApiError } from '../utils/apiError.js';

const shippedPassword = 'Admin@12345';
const dummyHash = bcrypt.hashSync(randomBytes(12).toString('hex'), 11);

export const normalisePhone = (value) => {
  const digits = String(value || '').replace(/\D/g, '');
  return digits.length > 10 && digits.startsWith('91') ? digits.slice(-10) : digits.replace(/^0+(?=\d{10}$)/, '');
};

export function publicUser(user) {
  return {
    id: user.id, name: user.name, email: user.email, phone: user.phone, role: user.role, role_label: roleLabels[user.role],
    driver_id: user.driver_id, must_change_password: user.must_change_password, permissions: permissionsFor(user.role)
  };
}

// The phone app stays signed in for a month, like any phone app. Switching the login off or resetting its password still ends it at once.
const createToken = (user, app = false) => jwt.sign({ id: user.id, v: user.token_version, ...(app && { app: true }) }, process.env.JWT_SECRET, { expiresIn: app ? '30d' : process.env.JWT_EXPIRES_IN || '12h' });

// ---- slowing down password guessing -------------------------------------------------
const attempts = new Map();
const windowMs = 15 * 60 * 1000;
function check(key, limit) {
  const entry = attempts.get(key);
  if (entry && entry.until > Date.now() && entry.count >= limit) {
    throw new ApiError(429, `Too many wrong passwords. Try again in ${Math.ceil((entry.until - Date.now()) / 60000)} minutes.`);
  }
}
function fail(key) {
  const entry = attempts.get(key);
  if (entry && entry.until > Date.now()) entry.count += 1;
  else attempts.set(key, { count: 1, until: Date.now() + windowMs });
  if (attempts.size > 5000) for (const [k, v] of attempts) if (v.until < Date.now()) attempts.delete(k);
}
const forgive = (key) => { const entry = attempts.get(key); if (entry) entry.count -= 1; };
export const resetAttempts = () => attempts.clear();

export function checkPasswordStrength(password, role) {
  const minimum = role === 'driver' ? 6 : 10;
  if (password.length < minimum) throw new ApiError(400, `Use at least ${minimum} characters`);
  if (password === shippedPassword || /^(.)\1+$/.test(password) || ['123456', '1234567890', 'password123', '0123456789'].includes(password.toLowerCase())) {
    throw new ApiError(400, 'That password is too easy to guess');
  }
}

/** The password this app used to ship with only works from the same computer or office network. */
export function isLocalRequest(req) {
  if (req.headers['x-forwarded-for'] || req.headers['cf-connecting-ip'] || req.headers.forwarded) return false;
  return /^(::1|(::ffff:)?(127\.|10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.))/.test(req.socket.remoteAddress || '');
}

export async function loginUser({ login, password, device }, req) {
  const identifier = login.trim().toLowerCase();
  const ip = req.ip || '';
  const phone = /^[\d\s+()-]{10,}$/.test(identifier) ? normalisePhone(identifier) : null;
  // One count per person however the number is typed, taken before the slow password check so that guesses sent together all count.
  const who = `u:${phone || identifier}`;
  check(who, 8);
  check(`i:${ip}`, 60);
  fail(who);
  fail(`i:${ip}`);
  const result = await query('SELECT * FROM users WHERE LOWER(email) = $1 OR phone = $2 LIMIT 1', [identifier, phone]);
  const user = result.rows[0];
  const ok = await bcrypt.compare(password, user?.password_hash || dummyHash);
  if (!ok || !user?.is_active) {
    throw new ApiError(401, 'Wrong login or password');
  }
  forgive(`i:${ip}`);
  attempts.delete(who);
  if (password === shippedPassword && !isLocalRequest(req)) {
    throw new ApiError(403, 'This login still has the default password, which is public. Sign in from the office computer and change it first.');
  }
  await query('UPDATE users SET last_login_at = NOW() WHERE id = $1', [user.id]);
  return { user: publicUser(user), token: createToken(user, device === 'app') };
}

export async function changePassword(user, { current_password: current, new_password: next }) {
  const row = (await query('SELECT * FROM users WHERE id = $1', [user.id])).rows[0];
  check(`p:${user.id}`, 8);
  fail(`p:${user.id}`);
  if (!(await bcrypt.compare(current, row.password_hash))) {
    throw new ApiError(400, 'Your current password is wrong');
  }
  attempts.delete(`p:${user.id}`);
  if (current === next) throw new ApiError(400, 'Choose a password you have not used here');
  checkPasswordStrength(next, user.role);
  const updated = await query(
    'UPDATE users SET password_hash = $1, must_change_password = FALSE, token_version = token_version + 1, updated_at = NOW() WHERE id = $2 RETURNING *',
    [await bcrypt.hash(next, 11), user.id]
  );
  return { user: publicUser(updated.rows[0]), token: createToken(updated.rows[0], user.in_app) };
}

// ---- first run ----------------------------------------------------------------------
let setupCode = null;
export async function needsSetup() {
  return !(await query("SELECT 1 FROM users WHERE role = 'admin' AND is_active LIMIT 1")).rows[0];
}
export function getSetupCode() {
  setupCode ??= process.env.SETUP_CODE || String(randomInt(1e7, 1e8));
  return setupCode;
}
export async function createOwner({ code, name, email, password, company_name: companyName }) {
  check('setup', 10);
  const given = Buffer.from(String(code).trim().padEnd(32).slice(0, 32));
  if (!timingSafeEqual(given, Buffer.from(getSetupCode().padEnd(32).slice(0, 32)))) {
    fail('setup');
    throw new ApiError(403, 'That setup code is wrong. It is printed in the server window or log.');
  }
  checkPasswordStrength(password, 'admin');
  const hash = await bcrypt.hash(password, 11);
  const user = await withTransaction(async (client) => {
    await client.query('SELECT pg_advisory_xact_lock(724502)');
    if ((await client.query("SELECT 1 FROM users WHERE role = 'admin' AND is_active LIMIT 1")).rows[0]) throw new ApiError(409, 'The owner login already exists');
    if (companyName) await client.query('UPDATE company_settings SET company_name = $1, updated_at = NOW()', [companyName]);
    return (await client.query("INSERT INTO users (name, email, password_hash, role) VALUES ($1, LOWER($2), $3, 'admin') RETURNING *", [name, email, hash])).rows[0];
  });
  return { user: publicUser(user), token: createToken(user) };
}

// ---- managing logins ----------------------------------------------------------------
const alphabet = 'abcdefghjkmnpqrstuvwxyz23456789';
const temporaryPassword = () => Array.from({ length: 10 }, () => alphabet[randomInt(alphabet.length)]).join('');
const userColumns = 'u.id, u.name, u.email, u.phone, u.role, u.is_active, u.driver_id, u.must_change_password, u.last_login_at, u.created_at, d.name AS driver_name';

export async function listUsers() {
  const result = await query(`SELECT ${userColumns} FROM users u LEFT JOIN drivers d ON d.id = u.driver_id ORDER BY u.is_active DESC, u.name`);
  return result.rows.map((row) => ({ ...row, role_label: roleLabels[row.role] }));
}

function identity(input) {
  const phone = input.phone ? normalisePhone(input.phone) : null;
  if (phone && phone.length !== 10) throw new ApiError(400, 'Enter a 10-digit phone number');
  const email = input.email ? input.email.toLowerCase() : null;
  if (!phone && !email) throw new ApiError(400, 'Enter an email or a phone number to sign in with');
  if (input.role === 'driver' && !input.driver_id) throw new ApiError(400, 'Choose which driver this login is for');
  return { phone, email, driverId: input.role === 'driver' ? input.driver_id : null };
}

export async function createUser(input) {
  const { phone, email, driverId } = identity(input);
  const password = temporaryPassword();
  const result = await query(
    `INSERT INTO users (name, email, phone, password_hash, role, driver_id, must_change_password)
     VALUES ($1, $2, $3, $4, $5, $6, TRUE) RETURNING id, name`,
    [input.name, email, phone, await bcrypt.hash(password, 11), input.role, driverId]
  );
  return { user: result.rows[0], temporary_password: password };
}

export async function updateUser(actor, id, input) {
  const { phone, email, driverId } = identity(input);
  return withTransaction(async (client) => {
    await client.query('SELECT pg_advisory_xact_lock(724502)');
    const before = (await client.query('SELECT * FROM users WHERE id = $1', [id])).rows[0];
    if (!before) throw new ApiError(404, 'Login not found');
    if (before.role === 'admin' && (input.role !== 'admin' || !input.is_active)) {
      const others = await client.query("SELECT 1 FROM users WHERE role = 'admin' AND is_active AND id <> $1", [id]);
      if (!others.rows[0]) throw new ApiError(409, 'This is the only owner login. Make someone else an owner first.');
    }
    if (actor.id === id && !input.is_active) throw new ApiError(409, 'You cannot switch off your own login');
    const revoke = !input.is_active || input.role !== before.role ? 1 : 0;
    await client.query(
      `UPDATE users SET name = $1, email = $2, phone = $3, role = $4, driver_id = $5, is_active = $6,
        token_version = token_version + $7, updated_at = NOW() WHERE id = $8`,
      [input.name, email, phone, input.role, driverId, input.is_active, revoke, id]
    );
    return { ok: true };
  });
}

export async function resetPassword(id) {
  const password = temporaryPassword();
  const result = await query(
    'UPDATE users SET password_hash = $1, must_change_password = TRUE, token_version = token_version + 1, updated_at = NOW() WHERE id = $2 RETURNING name, email, phone',
    [await bcrypt.hash(password, 11), id]
  );
  if (!result.rows[0]) throw new ApiError(404, 'Login not found');
  resetAttempts();
  return { user: result.rows[0], temporary_password: password };
}
