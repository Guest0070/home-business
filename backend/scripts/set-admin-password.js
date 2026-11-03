import bcrypt from 'bcryptjs';
import crypto from 'node:crypto';
import dotenv from 'dotenv';
import pg from 'pg';
import { isRetiredPassword } from '../src/utils/passwordPolicy.js';

dotenv.config();

const args = process.argv.slice(2);
const onlyIfNoAdmin = args.includes('--if-no-admin');
const email = (args.find((arg) => !arg.startsWith('--')) || process.env.ADMIN_EMAIL || 'admin@coal-tms.local').toLowerCase();
const chosenPassword = process.env.ADMIN_PASSWORD;

if (!process.env.DATABASE_URL) {
  console.error('DATABASE_URL is missing. Set it in backend/.env first.');
  process.exit(1);
}

if (chosenPassword && (chosenPassword.length < 8 || isRetiredPassword(chosenPassword))) {
  console.error('ADMIN_PASSWORD must be at least 8 characters and must not be the old default password.');
  process.exit(1);
}

const pool = new pg.Pool({
  connectionString: process.env.DATABASE_URL,
  ssl: process.env.DATABASE_SSL === 'true' ? { rejectUnauthorized: false } : undefined
});

try {
  const admins = await pool.query(`SELECT 1 FROM users WHERE role = 'admin' AND is_active = TRUE LIMIT 1`);
  if (onlyIfNoAdmin && admins.rows.length) {
    console.log('Admin account already exists. Password not changed.');
  } else {
    const password = chosenPassword || crypto.randomBytes(18).toString('base64url');
    await pool.query(
      `INSERT INTO users (name, email, password_hash, role, is_active)
       VALUES ('System Admin', $1, $2, 'admin', TRUE)
       ON CONFLICT (email) DO UPDATE
       SET password_hash = EXCLUDED.password_hash,
        role = 'admin',
        is_active = TRUE`,
      [email, await bcrypt.hash(password, 12)]
    );
    console.log(`Admin login: ${email}`);
    console.log(chosenPassword ? 'Password set from ADMIN_PASSWORD.' : `Password: ${password}`);
    if (!chosenPassword) console.log('Save this password now. It is not stored anywhere and is not shown again.');
  }
} catch (error) {
  console.error('Failed to set admin password');
  if (error.message) console.error(error.message);
  process.exitCode = 1;
} finally {
  await pool.end();
}
