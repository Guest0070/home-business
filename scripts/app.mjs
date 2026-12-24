// Starts, stops and checks the app on Windows, Mac and Linux.
//   node scripts/app.mjs start        build if needed, then run on one address
//   node scripts/app.mjs start dev    run with live reload, for changing the code
//   node scripts/app.mjs stop | status | prepare
import { execFileSync, spawn } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const at = (...parts) => path.join(root, ...parts);
const windows = process.platform === 'win32';
const envFile = at('backend', '.env');
const weak = new Set(['', 'change-this-to-a-long-random-production-secret', 'change-me', 'secret']);
const wait = (ms) => new Promise((resolve) => { setTimeout(resolve, ms); });
const stop = (message) => { console.error(`\n${message}\n`); process.exit(1); };

function readEnv() {
  if (!fs.existsSync(envFile)) return {};
  return Object.fromEntries(fs.readFileSync(envFile, 'utf8').split(/\r?\n/).map((line) => line.match(/^\s*([A-Z_]+)\s*=\s*(.*?)\s*$/)).filter(Boolean).map((m) => [m[1], m[2].replace(/^(["'])(.*)\1$/, '$2')]));
}

/** Creates backend/.env once and gives it a private login key. Never changes other values. */
function prepareEnv() {
  if (!fs.existsSync(envFile)) {
    fs.copyFileSync(at('backend', '.env.example'), envFile);
    console.log('Made backend/.env. Check DATABASE_URL in it.');
  }
  const secret = readEnv().JWT_SECRET || '';
  if (weak.has(secret) || secret.length < 24) {
    const text = fs.readFileSync(envFile, 'utf8').replace(/^\s*JWT_SECRET\s*=.*\r?\n?/gm, '').replace(/\n*$/, '\n');
    fs.writeFileSync(envFile, `${text}JWT_SECRET=${randomBytes(32).toString('hex')}\n`);
    console.log('Made a new private login key. Everyone signs in again once.');
  }
  if (!windows) fs.chmodSync(envFile, 0o600);
}

function npm(folder, ...args) {
  // npm is a .cmd file on Windows, which only starts through a shell. The arguments are fixed words.
  execFileSync('npm', args, { cwd: at(folder), stdio: 'inherit', shell: windows });
}
// Judged by content, not by date: files from a downloaded ZIP can be older than the last build and still be new.
const filesIn = (place) => (!fs.existsSync(place) ? [] : fs.statSync(place).isFile() ? [place] : fs.readdirSync(place).sort().flatMap((name) => filesIn(path.join(place, name))));
function print(...places) {
  const hash = createHash('sha256');
  for (const file of places.flatMap(filesIn)) hash.update(path.relative(root, file)).update(fs.readFileSync(file));
  return hash.digest('hex');
}
const kept = (file) => (fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : '');
function prepare(dev) {
  if (Number(process.versions.node.split('.')[0]) < 20) stop(`Node.js 20 or newer is needed. This computer has ${process.version}.`);
  prepareEnv();
  for (const folder of ['backend', 'frontend']) {
    const wanted = print(at(folder, 'package-lock.json'));
    if (kept(at(folder, 'node_modules', '.installed')) !== wanted) {
      console.log(`Installing ${folder} packages...`);
      npm(folder, 'ci', '--no-audit', '--no-fund');
      fs.writeFileSync(at(folder, 'node_modules', '.installed'), wanted);
    }
  }
  const source = print(at('frontend', 'src'), at('frontend', 'public'), at('frontend', 'index.html'), at('frontend', 'vite.config.js'), at('frontend', 'package-lock.json'));
  if (!dev && (kept(at('runtime', 'screens.built')) !== source || !fs.existsSync(at('frontend', 'dist', 'index.html')))) {
    console.log('Building the screens...');
    npm('frontend', 'run', 'build');
    fs.writeFileSync(at('runtime', 'screens.built'), source);
  }
}

const pidFile = (name) => at('runtime', `${name}.pid`);
const alive = (pid) => { try { process.kill(pid, 0); return true; } catch { return false; } };
/** Only trusts a pid if that program is still a Node program, because pids are reused after a restart. */
function running(name) {
  const pid = Number(fs.existsSync(pidFile(name)) && fs.readFileSync(pidFile(name), 'utf8'));
  if (!pid || !alive(pid)) return 0;
  try {
    const text = windows ? execFileSync('tasklist', ['/FI', `PID eq ${pid}`, '/NH'], { encoding: 'utf8' }) : execFileSync('ps', ['-p', String(pid), '-o', 'args='], { encoding: 'utf8' });
    return /node/i.test(text) ? pid : 0;
  } catch { return 0; }
}
function pm2Runs() {
  try { return JSON.parse(execFileSync('pm2', ['jlist'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], shell: windows })).some((p) => p.name === 'coal-tms'); } catch { return false; }
}
async function stopApp() {
  for (const name of ['backend', 'frontend', 'hosted']) {
    const pid = running(name);
    if (pid) {
      process.kill(pid, 'SIGTERM');
      for (let i = 0; i < 50 && alive(pid); i += 1) await wait(100);
      if (alive(pid)) process.kill(pid, 'SIGKILL');
    }
    fs.rmSync(pidFile(name), { force: true });
  }
}
const portBusy = (port) => new Promise((resolve) => {
  const socket = net.connect({ port, host: '127.0.0.1' }, () => { socket.destroy(); resolve(true); });
  socket.on('error', () => resolve(false));
});
function launch(name, args, folder, env) {
  const log = fs.openSync(at('runtime', `${name}.log`), 'w');
  const child = spawn(process.execPath, args, { cwd: at(folder), env: { ...process.env, ...env }, detached: true, stdio: ['ignore', log, log], windowsHide: true });
  child.unref();
  fs.writeFileSync(pidFile(name), String(child.pid));
  return child.pid;
}
const healthy = (port) => fetch(`http://127.0.0.1:${port}/health`).then((r) => r.ok, () => false);
const addresses = () => Object.values(os.networkInterfaces()).flat().filter((a) => a.family === 'IPv4' && !a.internal && !a.address.startsWith('169.254.')).map((a) => a.address);

async function start(dev) {
  fs.mkdirSync(at('runtime'), { recursive: true });
  prepare(dev);
  if (pm2Runs()) stop('PM2 is already running this app. Use "pm2 restart coal-tms", or "pm2 delete coal-tms" first.');
  await stopApp();
  const port = Number(process.env.PORT || readEnv().PORT || 4000);
  for (const p of dev ? [port, 5173] : [port]) {
    if (await portBusy(p)) stop(`Another program is using port ${p}. If it is an old copy of this app, close it or restart the computer. You can also set a different PORT in backend/.env.`);
  }
  const pid = launch('backend', ['src/server.js'], 'backend', dev ? { NODE_ENV: 'development' } : { NODE_ENV: 'production', SERVE_FRONTEND: 'true', FRONTEND_DIST: '../frontend/dist' });
  let ready = false;
  // An update of a big database, with its backup, can take minutes. It must not be cut off while it is still working.
  for (let i = 0; i < 1800 && alive(pid) && !(ready = await healthy(port)); i += 1) {
    if (i === 60) console.log('Still starting. A database update can take a few minutes, please leave this window open.');
    await wait(500);
  }
  const log = fs.readFileSync(at('runtime', 'backend.log'), 'utf8');
  if (!ready) { await stopApp(); stop(`The app did not start. The log says:\n\n${log.slice(-2500)}`); }
  if (dev) launch('frontend', [path.join('node_modules', 'vite', 'bin', 'vite.js'), '--host', '127.0.0.1', '--port', '5173'], 'frontend', { VITE_API_URL: `http://127.0.0.1:${port}/api` });
  console.log(`\nCoal TMS is running.\n  This computer:  http://127.0.0.1:${dev ? 5173 : port}`);
  if (!dev) addresses().forEach((ip) => console.log(`  Phones and PCs on the same Wi-Fi:  http://${ip}:${port}`));
  const code = log.match(/setup code: (\S+)/)?.[1];
  if (code) console.log(`\n  First run: open that address and make the owner login.\n  Setup code: ${code}`);
  if (log.includes('old default password')) console.log('\n  WARNING: admin@coal-tms.local still has the old public password.\n  Sign in from this computer and change it now.');
  console.log(`\nLog: ${path.join('runtime', 'backend.log')}\n`);
}

const [command = 'start', mode] = process.argv.slice(2);
if (command === 'start') await start(mode === 'dev');
else if (command === 'prepare') { fs.mkdirSync(at('runtime'), { recursive: true }); prepare(false); }
else if (command === 'stop') { await stopApp(); console.log(pm2Runs() ? 'PM2 still runs this app. Use "pm2 stop coal-tms".' : 'Coal TMS stopped.'); } else if (command === 'status') {
  const port = Number(process.env.PORT || readEnv().PORT || 4000);
  const ok = await healthy(port);
  console.log(ok ? `Running on port ${port}, database reachable.` : `Not running on port ${port}, or the database is not reachable.`);
  if (!ok) process.exitCode = 1;
} else stop('Use: start, start dev, stop, status or prepare.');
