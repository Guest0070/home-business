import { randomBytes, randomInt, timingSafeEqual } from 'node:crypto';
import bcrypt from 'bcryptjs';
import jwt from 'jsonwebtoken';
import qrcode from 'qrcode-generator';
import { query, withTransaction } from '../config/db.js';
import { permissionsFor, roleLabels } from '../config/permissions.js';
import { ApiError } from '../utils/apiError.js';
import { hashCode, matchCode, newSecret, recoveryCodes } from './twoStep.js';

const shippedPassword = 'Admin@12345';
const dummyHash = bcrypt.hashSync(randomBytes(12).toString('hex'), 11);

export const normalisePhone = (value) => {
  const digits = String(value || '').replace(/\D/g, '');
  return digits.length > 10 && digits.startsWith('91') ? digits.slice(-10) : digits.replace(/^0+(?=\d{10}$)/, '');
};

export function publicUser(user) {
  return {
    id: user.id, name: user.name, email: user.email, phone: user.phone, role: user.role, role_label: roleLabels[user.role],
    driver_id: user.driver_id, must_change_password: user.must_change_password, two_step: Boolean(user.totp_on), must_set_two_step: Boolean(user.must_set_two_step), permissions: permissionsFor(user.role)
  };
}

// The phone app stays signed in for a month, like any phone app. Switching the login off or resetting its password still ends it at once.
const createToken = (user, app = false, session = null) => jwt.sign({ id: user.id, v: user.token_version, ...(session && { s: session }), ...(app && { app: true }) }, process.env.JWT_SECRET, { expiresIn: app ? '30d' : process.env.JWT_EXPIRES_IN || '12h' });

// ---- slowing down password guessing -------------------------------------------------
const attempts = new Map();
const windowMs = 15 * 60 * 1000;
function check(key, limit, what = 'wrong passwords') {
  const entry = attempts.get(key);
  if (entry && entry.until > Date.now() && entry.count >= limit) {
    throw new ApiError(429, `Too many ${what}. Try again in ${Math.ceil((entry.until - Date.now()) / 60000)} minutes.`);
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

/** The password this app used to ship with only works on the server computer itself. */
export function isLocalRequest(req) {
  if (req.headers['x-forwarded-for'] || req.headers['cf-connecting-ip'] || req.headers.forwarded) return false;
  return /^(::1$|(::ffff:)?127\.)/.test(req.socket.remoteAddress || '');
}

/** A readable name for a browser, so the person can recognise it in the list. */
function deviceName(req, app) {
  const ua = String(req.headers['user-agent'] || '');
  const system = [[/Android/, 'Android phone'], [/iPhone|iPad/, 'iPhone or iPad'], [/Windows/, 'Windows computer'], [/Mac OS/, 'Mac'], [/Linux/, 'Linux computer']].find(([x]) => x.test(ua))?.[1] || 'Unknown device';
  const browser = app ? 'the app' : [[/Edg\//, 'Edge'], [/Firefox\//, 'Firefox'], [/Chrome\//, 'Chrome'], [/Safari\//, 'Safari']].find(([x]) => x.test(ua))?.[1];
  return browser ? `${system}, ${browser}` : system;
}
const trustDays = 30;
async function openSession(user, req, { app = false, trust = false, known = null } = {}) {
  const key = trust ? randomBytes(24).toString('hex') : null;
  // a remembered device keeps its one line, so ending that line really ends the device
  const row = known ? (await query('UPDATE user_sessions SET device = $2, ip = $3, last_seen_at = NOW() WHERE id = $1 RETURNING id', [known, deviceName(req, app), String(req.ip || '').slice(0, 60)])).rows[0]
    : (await query('INSERT INTO user_sessions (user_id, device, ip, trust_hash, trusted_until) VALUES ($1,$2,$3,$4,$5) RETURNING id', [user.id, deviceName(req, app), String(req.ip || '').slice(0, 60), key && hashCode(key), key && new Date(Date.now() + trustDays * 86400000)])).rows[0];
  await query('UPDATE users SET last_login_at = NOW() WHERE id = $1', [user.id]);
  const needs = user.totp_on || !['admin', 'accountant'].includes(user.role) ? false : (await query('SELECT require_two_step AS r FROM company_settings')).rows[0]?.r;
  return { user: publicUser({ ...user, must_set_two_step: needs }), token: createToken(user, app, row.id), ...(key && { trust: key }) };
}

export async function loginUser({ login, password, device, trust }, req) {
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
    throw new ApiError(403, 'This login still has the default password, which is public. Sign in on the server computer and change it first.');
  }
  const app = device === 'app';
  if (user.totp_on) {
    const known = trust && (await query('SELECT id FROM user_sessions WHERE user_id = $1 AND trust_hash = $2 AND trusted_until > NOW() AND ended_at IS NULL', [user.id, hashCode(trust)])).rows[0];
    if (!known) return { needs_code: true, ticket: jwt.sign({ id: user.id, v: user.token_version, t: 'code', ...(app && { app: true }) }, process.env.JWT_SECRET, { expiresIn: '10m' }) };
    return openSession(user, req, { app, known: known.id });
  }
  return openSession(user, req, { app });
}

/** The second step: a code from the phone, or one of the printed codes, each of which works once. */
async function useCode(client, userId, code) {
  const row = (await client.query('SELECT * FROM users WHERE id = $1 FOR UPDATE', [userId])).rows[0];
  const step = row.totp_secret && matchCode(row.totp_secret, code, row.totp_last);
  if (step) { await client.query('UPDATE users SET totp_last = $1 WHERE id = $2', [step, userId]); return { ...row, by: 'app' }; }
  const hash = hashCode(code);
  if (row.recovery_codes.includes(hash)) { await client.query('UPDATE users SET recovery_codes = array_remove(recovery_codes, $1) WHERE id = $2', [hash, userId]); return { ...row, by: 'printed' }; }
  return null;
}
export async function loginCode({ ticket, code, trust }, req) {
  let claims;
  try { claims = jwt.verify(ticket, process.env.JWT_SECRET, { algorithms: ['HS256'] }); } catch { throw new ApiError(401, 'That took too long. Enter your password again.'); }
  if (claims.t !== 'code') throw new ApiError(401, 'Enter your password again');
  check(`c:${claims.id}`, 6, 'wrong codes');
  fail(`c:${claims.id}`);
  const user = await withTransaction((client) => useCode(client, claims.id, code));
  if (!user || !user.is_active || user.token_version !== claims.v || !user.totp_on) throw new ApiError(400, 'That code is wrong or was already used');
  attempts.delete(`c:${claims.id}`);
  return { ...(await openSession(user, req, { app: claims.app === true, trust })), ...(user.by === 'printed' && { codes_left: user.recovery_codes.length - 1 }) };
}

export async function startTwoStep(user) {
  const row = (await query('SELECT totp_on FROM users WHERE id = $1', [user.id])).rows[0];
  if (row.totp_on) throw new ApiError(409, 'Two-step sign in is already on');
  const secret = newSecret();
  await query('UPDATE users SET totp_secret = $1, totp_last = 0 WHERE id = $2', [secret, user.id]);
  const company = (await query('SELECT company_name FROM company_settings')).rows[0]?.company_name || 'Coal TMS';
  const uri = `otpauth://totp/${encodeURIComponent(`${company}:${user.email || user.phone}`)}?secret=${secret}&issuer=${encodeURIComponent(company)}`;
  const qr = qrcode(0, 'M'); qr.addData(uri); qr.make();
  return { secret, image: qr.createDataURL(5, 12) };
}
async function checkPassword(user, password) {
  check(`p:${user.id}`, 8); fail(`p:${user.id}`);
  if (!(await bcrypt.compare(password, (await query('SELECT password_hash FROM users WHERE id = $1', [user.id])).rows[0].password_hash))) throw new ApiError(400, 'Your password is wrong');
  attempts.delete(`p:${user.id}`);
}
export async function finishTwoStep(user, { code, password }) {
  await checkPassword(user, password); // or someone at an open screen could link his own phone
  check(`c:${user.id}`, 6, 'wrong codes'); fail(`c:${user.id}`);
  const row = (await query('SELECT totp_secret, totp_on FROM users WHERE id = $1', [user.id])).rows[0];
  const step = row.totp_secret && !row.totp_on && matchCode(row.totp_secret, code);
  if (!step) throw new ApiError(400, 'That code does not match. Check that the phone’s clock is set to automatic.');
  attempts.delete(`c:${user.id}`);
  const codes = recoveryCodes();
  await query('UPDATE users SET totp_on = TRUE, totp_last = $1, recovery_codes = $2 WHERE id = $3', [step, codes.map(hashCode), user.id]);
  await query('UPDATE user_sessions SET ended_at = NOW(), trust_hash = NULL WHERE user_id = $1 AND id IS DISTINCT FROM $2 AND ended_at IS NULL', [user.id, user.session_id || null]);
  return { codes };
}
export async function stopTwoStep(user, { password }) {
  await checkPassword(user, password);
  await query("UPDATE users SET totp_on = FALSE, totp_secret = NULL, recovery_codes = '{}' WHERE id = $1", [user.id]);
  await query('UPDATE user_sessions SET trust_hash = NULL WHERE user_id = $1', [user.id]);
  return { ok: true };
}
export async function newCodes(user, { password }) {
  await checkPassword(user, password);
  const codes = recoveryCodes();
  if (!(await query('UPDATE users SET recovery_codes = $1 WHERE id = $2 AND totp_on RETURNING id', [codes.map(hashCode), user.id])).rows[0]) throw new ApiError(409, 'Two-step sign in is off');
  return { codes };
}
/** For a colleague who lost the phone and the printed codes. */
export async function clearTwoStep(id) {
  const row = (await query("UPDATE users SET totp_on = FALSE, totp_secret = NULL, recovery_codes = '{}', token_version = token_version + 1 WHERE id = $1 RETURNING name", [id])).rows[0];
  if (!row) throw new ApiError(404, 'Login not found');
  await endDevices({ query }, id);
  return { message: `Two-step sign in is off for ${row.name}` };
}
export async function listDevices(user) {
  return (await query("SELECT id, device, ip, created_at, last_seen_at, trusted_until > NOW() AND trust_hash IS NOT NULL AS trusted, id = $2 AS this_one FROM user_sessions WHERE user_id = $1 AND ended_at IS NULL AND last_seen_at > NOW() - INTERVAL '30 days' ORDER BY id = $2 DESC, last_seen_at DESC LIMIT 50", [user.id, user.session_id])).rows;
}
export async function endDevice(user, id) {
  if (!(await query('UPDATE user_sessions SET ended_at = NOW(), trust_hash = NULL WHERE id = $1 AND user_id = $2 AND ended_at IS NULL RETURNING id', [id, user.id])).rows[0]) throw new ApiError(404, 'That device is already signed out');
  return { ok: true };
}

/** Everything this person is signed in on, and every device that was trusted to skip the code. */
const endDevices = (client, id) => client.query('UPDATE user_sessions SET ended_at = COALESCE(ended_at, NOW()), trust_hash = NULL WHERE user_id = $1', [id]);

export async function changePassword(user, { current_password: current, new_password: next }, req) {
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
  await query('UPDATE user_sessions SET ended_at = NOW(), trust_hash = NULL WHERE user_id = $1 AND id IS DISTINCT FROM $2 AND ended_at IS NULL', [user.id, user.session_id || null]);
  if (!user.session_id) return openSession(updated.rows[0], req, { app: user.in_app }); // signed in before devices were listed
  return { user: publicUser({ ...updated.rows[0], must_set_two_step: user.must_set_two_step }), token: createToken(updated.rows[0], user.in_app, user.session_id) };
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
export async function createOwner({ code, name, email, password, company_name: companyName }, req) {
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
  return openSession(user, req);
}

// ---- managing logins ----------------------------------------------------------------
const alphabet = 'abcdefghjkmnpqrstuvwxyz23456789';
const temporaryPassword = () => Array.from({ length: 10 }, () => alphabet[randomInt(alphabet.length)]).join('');
const userColumns = 'u.totp_on AS two_step, u.id, u.name, u.email, u.phone, u.role, u.is_active, u.driver_id, u.must_change_password, u.last_login_at, u.created_at, d.name AS driver_name';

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
    if (revoke) await endDevices(client, id);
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
  await endDevices({ query }, id);
  for (const key of [`u:${result.rows[0].email}`, `u:${result.rows[0].phone}`, `p:${id}`, `c:${id}`]) attempts.delete(key); // his own lockout only
  return { user: result.rows[0], temporary_password: password };
}
