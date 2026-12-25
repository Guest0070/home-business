// The few pieces of Node that the server touches.
import { Buffer } from 'buffer';
import { sha256 } from 'js-sha256';
const random = (n) => Buffer.from(globalThis.crypto.getRandomValues(new Uint8Array(n)));
const away = () => { throw Object.assign(new Error('Not available in the demo'), { code: 'ENOENT' }); };
export const randomBytes = random;
export const randomInt = (a, b) => { const [low, high] = b === undefined ? [0, a] : [a, b]; return low + Math.floor(random(4).readUInt32LE(0) / 2 ** 32 * (high - low)); };
export const randomUUID = () => { const b = random(16); b[6] = (b[6] & 15) | 64; b[8] = (b[8] & 63) | 128; const h = b.toString('hex'); return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`; };
export const timingSafeEqual = (a, b) => Buffer.compare(a, b) === 0;
export const createHash = () => { const h = sha256.create(); const hash = { update: (v) => { h.update(v); return hash; }, digest: (as) => (as ? h.hex() : Buffer.from(h.array())) }; return hash; };
export class AsyncLocalStorage { run(value, work, ...rest) { this.value = value; return work(...rest); } getStore() { return this.value; } }
export const existsSync = () => false;
export const mkdir = async () => {};
// The fonts of the PDF papers lie next to the page. Nothing else can be read.
export const readFile = async (file) => { if (!(file instanceof URL)) return away(); const r = await fetch(new URL(file.pathname.split('/').at(-1), self.name)); return r.ok ? Buffer.from(await r.arrayBuffer()) : away(); };
export const readdir = async () => []; export const rename = async () => away(); export const open = rename; export const writeFile = async () => {}; export const stat = readFile; export const rm = async () => {};
export const execFile = (...args) => args.at(-1)(Object.assign(new Error('Not available in the demo'), { code: 'ENOENT' }));
export const promisify = (work) => (...args) => new Promise((done, fail) => { work(...args, (error, value) => (error ? fail(error) : done(value))); });
export const fileURLToPath = () => '/demo/file.js';
const path = { resolve: (...p) => p.at(-1), join: (...p) => p.join('/'), dirname: () => '/demo', sep: '/' };
/** SHA-1, which the codes of an authenticator app need. */
function sha1(data) {
  const size = data.length; const all = Buffer.alloc(Math.ceil((size + 9) / 64) * 64); all.set(data); all[size] = 128; all.writeUInt32BE(size * 8, all.length - 4);
  let h = [0x67452301, 0xefcdab89, 0x98badcfe, 0x10325476, 0xc3d2e1f0]; const turn = (x, n) => (x << n) | (x >>> (32 - n));
  for (let at = 0; at < all.length; at += 64) {
    const w = Array.from({ length: 16 }, (_, i) => all.readUInt32BE(at + i * 4)); let [a, b, c, d, e] = h;
    for (let i = 0; i < 80; i += 1) {
      if (i > 15) w[i] = turn(w[i - 3] ^ w[i - 8] ^ w[i - 14] ^ w[i - 16], 1);
      const [f, k] = i < 20 ? [(b & c) | (~b & d), 0x5a827999] : i < 40 ? [b ^ c ^ d, 0x6ed9eba1] : i < 60 ? [(b & c) | (b & d) | (c & d), 0x8f1bbcdc] : [b ^ c ^ d, 0xca62c1d6];
      [a, b, c, d, e] = [(turn(a, 5) + f + e + k + w[i]) | 0, a, turn(b, 30), c, d];
    }
    h = h.map((x, i) => (x + [a, b, c, d, e][i]) | 0);
  }
  const out = Buffer.alloc(20); h.forEach((x, i) => out.writeInt32BE(x, i * 4)); return out;
}
export function createHmac(kind, key) {
  if (kind !== 'sha1') return away(); // the other kind only signs the copies outside
  const block = Buffer.alloc(64); block.set(key); const parts = [];
  const hmac = { update: (v) => { parts.push(Buffer.from(v)); return hmac; }, digest: () => sha1(Buffer.concat([block.map((x) => x ^ 0x5c), sha1(Buffer.concat([block.map((x) => x ^ 0x36), ...parts]))])) };
  return hmac;
}
export const createCipheriv = away; export const createDecipheriv = away; export const scryptSync = away; export const createReadStream = away; export const createWriteStream = away; export const pipeline = async () => away();
export default { ...path, randomBytes, createHash, createCipheriv: away, createDecipheriv: away, timingSafeEqual, randomUUID };
