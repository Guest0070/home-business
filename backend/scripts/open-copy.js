import { createInterface } from 'node:readline/promises';
import { decryptFile } from '../src/services/outsideCopy.js';
import { pool } from '../src/config/db.js';

const [source, target] = process.argv.slice(2);
if (!source || !target) { console.error('Use: npm run open-copy -- COPY.enc OUTPUT.dump'); process.exit(1); }
const ask = createInterface({ input: process.stdin, output: process.stdout });
const key = process.env.COPY_KEY || await ask.question('Key from the paper: ');
ask.close();
try { await decryptFile(source, target, key); console.log(`Saved ${target}. Restore it with pg_restore, see README.md.`); } catch (error) { console.error(error.message); process.exitCode = 1; }
await pool.end();
