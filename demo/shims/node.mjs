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
export const readFile = async () => away(); export const readdir = async () => []; export const rename = readFile; export const stat = readFile; export const rm = async () => {};
export const execFile = (...args) => args.at(-1)(Object.assign(new Error('Not available in the demo'), { code: 'ENOENT' }));
export const promisify = (work) => (...args) => new Promise((done, fail) => { work(...args, (error, value) => (error ? fail(error) : done(value))); });
export const fileURLToPath = () => '/demo/file.js';
const path = { resolve: (...p) => p.at(-1), join: (...p) => p.join('/'), dirname: () => '/demo', sep: '/' };
export default { ...path, randomBytes, createHash, createCipheriv: away, createDecipheriv: away, timingSafeEqual, randomUUID };
