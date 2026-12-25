import { createHash, createHmac, randomBytes, timingSafeEqual } from 'node:crypto';

// Codes from an authenticator app (RFC 6238): six digits that change every 30 seconds.
const letters = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
export function newSecret() {
  let bits = ''; for (const byte of randomBytes(20)) bits += byte.toString(2).padStart(8, '0');
  return bits.match(/.{5}/g).map((b) => letters[parseInt(b, 2)]).join('');
}
const decode = (secret) => Buffer.from(([...secret].map((c) => letters.indexOf(c).toString(2).padStart(5, '0')).join('')).match(/.{8}/g).map((b) => parseInt(b, 2)));
export function codeAt(secret, step) {
  const counter = Buffer.alloc(8); counter.writeBigUInt64BE(BigInt(step));
  const mac = createHmac('sha1', decode(secret)).update(counter).digest();
  const at = mac[19] & 15;
  return String((mac.readUInt32BE(at) & 0x7fffffff) % 1e6).padStart(6, '0');
}
export const stepNow = () => Math.floor(Date.now() / 30000);
/** The step a code belongs to, or 0. One step early or late is accepted, because phone clocks drift. A used code never works again. */
export function matchCode(secret, code, lastUsed = 0) {
  const given = Buffer.from(String(code).replace(/\D/g, ''));
  if (given.length !== 6) return 0;
  for (const step of [stepNow(), stepNow() - 1, stepNow() + 1]) if (step > Number(lastUsed) && timingSafeEqual(given, Buffer.from(codeAt(secret, step)))) return step;
  return 0;
}
export const hashCode = (code) => createHash('sha256').update(String(code).toLowerCase().replace(/[^a-z0-9]/g, '')).digest('hex');
const plain = 'abcdefghjkmnpqrstuvwxyz23456789';
export const recoveryCodes = () => Array.from({ length: 10 }, () => { const c = [...randomBytes(10)].map((b) => plain[b % plain.length]).join(''); return `${c.slice(0, 5)}-${c.slice(5)}`; });
