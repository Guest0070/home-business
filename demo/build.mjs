// node build.mjs -> demo/dist, a folder of static files that needs no server.
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { gzipSync } from 'node:zlib';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { build as bundle } from 'esbuild';

const here = path.dirname(fileURLToPath(import.meta.url));
const at = (...p) => path.join(here, ...p);
const front = createRequire(at('../frontend/package.json'));
const { build } = await import(pathToFileURL(at('../frontend/node_modules/vite/dist/node/index.js')).href);
const react = (await import(pathToFileURL(front.resolve('@vitejs/plugin-react')).href)).default;
fs.rmSync(at('dist'), { recursive: true, force: true });
fs.mkdirSync(at('dist'), { recursive: true });

execFileSync('node', [at('data.mjs'), at('dist/demo.bin')], { stdio: 'inherit', cwd: at('../backend') });
const lite = at('node_modules/@electric-sql/pglite/dist');
for (const [from, to] of [['pglite.wasm', 'postgres.bin'], ['initdb.wasm', 'initdb.bin'], ['pglite.data', 'share.bin']]) {
  const file = fs.readFileSync(path.join(lite, from));
  fs.writeFileSync(at('dist', to), file[0] === 0x1f && file[1] === 0x8b ? file : gzipSync(file, { level: 9 }));
}
for (const font of ['mukta-400.ttf', 'mukta-600.ttf']) fs.copyFileSync(at('../backend/assets/fonts', font), at('dist', font)); // for the PDF papers
const bytes = ['postgres.bin', 'initdb.bin', 'share.bin', 'demo.bin'].reduce((n, f) => n + fs.statSync(at('dist', f)).size, 0);
const clock = fs.readFileSync(at('clock.js'), 'utf8').replace('DEMO_BUILT', String(Date.now()));

const node = at('shims/node.mjs');
await bundle({
  entryPoints: [at('worker.mjs')], outfile: at('dist/worker.js'), bundle: true, format: 'iife', platform: 'browser', target: 'es2022', minify: true, banner: { js: clock }, define: { 'import.meta.url': 'self.name', global: 'globalThis' },
  external: ['fs', 'module', 'node:module', 'worker_threads', 'ws'], nodePaths: [at('node_modules'), at('../backend/node_modules')], logOverride: { 'empty-import-meta': 'silent' },
  alias: {
    pg: at('shims/pg.mjs'), 'dotenv/config': at('shims/skip.mjs'), express: at('shims/express.mjs'), cors: at('shims/skip.mjs'), helmet: at('shims/skip.mjs'), morgan: at('shims/skip.mjs'), multer: at('shims/multer.mjs'), jsonwebtoken: at('shims/jwt.mjs'), exceljs: at('shims/exceljs.mjs'),
    'exceljs-browser': at('../backend/node_modules/exceljs/dist/exceljs.min.js'), crypto: node, ...Object.fromEntries(['async_hooks', 'child_process', 'crypto', 'fs', 'fs/promises', 'http', 'https', 'path', 'stream/promises', 'url', 'util'].map((n) => [`node:${n}`, node]))
  }
});
process.env.VITE_API_URL = 'https://demo.invalid/api';
process.env.VITE_DEMO = '1';
await build({
  root: here, base: './', configFile: false, publicDir: false, logLevel: 'warn', plugins: [react()], define: { __DEMO_BYTES__: bytes },
  resolve: { alias: [{ find: /^(react|react-dom|@fontsource)(\/.*)?$/, replacement: `${at('../frontend/node_modules')}/$1$2` }] }, build: { outDir: 'dist', emptyOutDir: false, modulePreload: false }
});
fs.writeFileSync(at('dist/clock.js'), clock);
const total = fs.readdirSync(at('dist'), { recursive: true }).map((f) => at('dist', f)).filter((f) => fs.statSync(f).isFile());
console.log(`${total.length} files, ${(total.reduce((n, f) => n + fs.statSync(f).size, 0) / 1e6).toFixed(1)} MB, database part ${(bytes / 1e6).toFixed(1)} MB`);
