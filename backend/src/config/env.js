import 'dotenv/config';
import { randomBytes } from 'node:crypto';

export const timezone = process.env.APP_TIMEZONE || 'Asia/Kolkata';
// Node reads TZ lazily, so this also fixes Date getters used in reports.
process.env.TZ = timezone;

export const isProduction = process.env.NODE_ENV === 'production';

const weakSecrets = new Set(['change-this-to-a-long-random-production-secret', 'change-me', 'secret']);

export function requireJwtSecret() {
  const secret = process.env.JWT_SECRET || '';
  if (secret.length >= 24 && !weakSecrets.has(secret)) return;
  if (isProduction) {
    throw new Error(
      'JWT_SECRET in backend/.env is missing or too weak. Anyone could forge a login.\n'
      + `Put this line in backend/.env and start again:\nJWT_SECRET=${randomBytes(32).toString('hex')}`
    );
  }
  if (!secret || weakSecrets.has(secret)) process.env.JWT_SECRET = randomBytes(32).toString('hex');
}

export function today() {
  return new Intl.DateTimeFormat('en-CA', { timeZone: timezone, year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date());
}
