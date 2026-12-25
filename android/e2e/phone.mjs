// Drives the real app on an emulator or phone against a real server filled with demo data.
//   cd android/e2e && npm install && node phone.mjs
// Needs: one device in "adb devices", PostgreSQL in TEST_DATABASE_URL, the built screens and the trial APK (./gradlew assembleTrial).
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { _android } from 'playwright';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const app = 'com.coaltms.app.trial';
const shots = path.join(root, 'android/e2e/shots');
fs.mkdirSync(shots, { recursive: true });
const host = process.env.SERVER_FROM_PHONE || '10.0.2.2';
const database = new URL(process.env.TEST_DATABASE_URL);
database.pathname = '/phone_e2e';
const env = { ...process.env, DATABASE_URL: database.toString(), JWT_SECRET: 'phone-test-secret-0123456789abcdef', DEMO_PASSWORD: 'demo-pass-123', AUTO_BACKUP: 'false', NODE_ENV: 'production', SERVE_FRONTEND: 'true', PORT: '4000' };
const wait = (ms) => new Promise((r) => { setTimeout(r, ms); });
const adb = (...args) => execFileSync('adb', args, { encoding: 'utf8', maxBuffer: 5e7 });
const shell = (command) => adb('shell', command);
async function until(what, check, seconds = 40) {
  const end = Date.now() + seconds * 1000;
  let last;
  while (Date.now() < end) { try { last = await check(); if (last) return last; } catch (error) { last = error.message; } await wait(700); }
  throw new Error(`Waited ${seconds}s for: ${what}. Last: ${last}`);
}
const picture = (name) => fs.writeFileSync(path.join(shots, `${name}.png`), execFileSync('adb', ['exec-out', 'screencap', '-p'], { maxBuffer: 5e7 }));
const step = async (name, work) => { process.stdout.write(`${name} ... `); const note = await Promise.race([work(), wait(150000).then(() => { throw new Error('This step took more than 150 seconds'); })]); console.log(note ? `ok, ${note}` : 'ok'); };

let server;
async function startServer() {
  server = spawn('node', ['src/server.js'], { cwd: path.join(root, 'backend'), env, stdio: ['ignore', 'ignore', 'inherit'] });
  await until('the server', () => fetch('http://127.0.0.1:4000/health').then((r) => r.ok));
}
const stopServer = async () => { const gone = new Promise((r) => { server.once('exit', r); }); server.kill('SIGKILL'); await gone; };
async function api(route, token, body) {
  const r = await fetch(`http://127.0.0.1:4000/api${route}`, { method: body ? 'POST' : 'GET', headers: { ...(token && { authorization: `Bearer ${token}` }), ...(body && { 'content-type': 'application/json' }) }, body: body && JSON.stringify(body) });
  const data = await r.json();
  assert.ok(r.ok, `${route}: ${JSON.stringify(data)}`);
  return data;
}

// The green native pages are not web pages, so read them from the screen.
function screen() {
  shell('uiautomator dump /sdcard/ui.xml >/dev/null 2>&1');
  return [...shell('cat /sdcard/ui.xml').matchAll(/<node [^>]*>/g)].map(([n]) => ({ text: n.match(/ text="([^"]*)"/)[1], box: n.match(/bounds="\[(\d+),(\d+)\]\[(\d+),(\d+)\]"/).slice(1).map(Number) }));
}
const press = (text) => until(`"${text}" on the screen`, () => { const n = screen().find((x) => x.text === text); if (!n) return false; shell(`input tap ${(n.box[0] + n.box[2]) >> 1} ${(n.box[1] + n.box[3]) >> 1}`); return true; });
const reads = (words) => until(`the words "${words}"`, () => screen().some((x) => x.text.includes(words)));

const sql = (text) => execFileSync('psql', [process.env.TEST_DATABASE_URL, '-qc', text]);
sql('DROP DATABASE IF EXISTS phone_e2e WITH (FORCE)'); sql('CREATE DATABASE phone_e2e');
execFileSync('node', ['scripts/demo.js'], { cwd: path.join(root, 'backend'), env, stdio: 'ignore' });
await startServer();

const [device] = await _android.devices();
let page;
// After a restart the old page can still be listed for a moment, so match the running process.
const openPage = async () => {
  const view = await until('the page inside the app', () => { const pid = Number(shell(`pidof ${app} || true`).trim()); return pid && device.webViews().find((v) => v.pid() === pid); }, 60);
  page = await view.page(); page.setDefaultTimeout(30000); return page; };
const connectLink = (address) => shell(`am start -W -a android.intent.action.VIEW -d 'coaltms://connect?server=${encodeURIComponent(address)}' ${app}`);
const relaunch = async () => { shell(`am force-stop ${app}`); shell(`am start -W -n ${app}/com.coaltms.app.MainActivity`); };

function finish() {
  const crashes = adb('logcat', '-d', '-b', 'crash');
  assert.ok(!crashes.includes('com.coaltms.app'), crashes);
  console.log('No crashes. All phone checks passed.');
  server.kill('SIGKILL');
  process.exit(0);
}
try {
  try { adb('uninstall', app); } catch { /* not there */ }
  adb('install', '-t', path.join(root, 'android/app/build/outputs/apk/trial/app-trial.apk'));
  adb('logcat', '-c');

  await step('refuses an internet address without https', async () => { connectLink('http://tms.example.com'); await press('Connect'); await reads('must start with https'); picture('1-connect'); });
  await step('says when nothing answers', async () => { connectLink(`http://${host}:4999`); await press('Connect'); await reads('No answer from'); });
  const viewer = Number(shell('dumpsys webviewupdate').match(/Current WebView package[^(]*\(name, version\): \([^,]+, (\d+)/)?.[1]);
  if (viewer < 107) {
    await step(`asks for an update when the phone's page viewer is too old (${viewer})`, async () => { connectLink(`http://${host}:4000`); await press('Connect'); await reads('Android System WebView'); picture('2-old-viewer'); });
    finish();
  }
  await step('connects to the server', async () => { connectLink(`http://${host}:4000`); await press('Connect'); await openPage(); await page.waitForSelector('[name=login]'); });

  const owner = (await api('/auth/login', null, { login: 'owner@demo.local', password: 'demo-pass-123' })).token;
  let driver;
  await step('driver signs in and stays signed in for 30 days', async () => {
    if (Number(shell('getprop ro.build.version.sdk')) >= 33) shell(`pm grant ${app} android.permission.POST_NOTIFICATIONS`);
    await page.fill('[name=login]', '9000000999'); await page.fill('[name=password]', 'demo-pass-123'); await page.click('button[type=submit]');
    await page.waitForSelector('.drv .job'); await page.click('text=English');
    const token = await page.evaluate(() => localStorage.getItem('tms_token'));
    const claims = JSON.parse(Buffer.from(token.split('.')[1], 'base64url'));
    assert.equal(claims.exp - claims.iat, 30 * 86400);
    driver = (await api('/auth/me', token)).user;
    await wait(1500); picture('2-driver');
    return driver.name;
  });
  await step('looks for new trips in the background', () => until('the job', () => shell(`dumpsys jobscheduler ${app}`).includes('NoticeJob')));

  const old = (await api(`/me`, await page.evaluate(() => localStorage.getItem('tms_token')))).current[0];
  await step('delivers a trip while the server is off, from a cold start', async () => {
    await wait(2000);
    await stopServer(); await relaunch(); await openPage();
    await page.waitForSelector('.drv .job'); await page.waitForSelector('.notice-amber');
    if (await page.locator('button:has-text("Moving again")').count()) await page.click('button:has-text("Moving again")');
    await page.fill('.job input[type=number]', '28.4'); await page.click('button:has-text("Unloaded at the party")');
    await page.waitForSelector('.notice-blue'); await wait(500); picture('3-no-signal');
  });
  await step('still has it after the phone restarts the app, and sends it when the server is back', async () => {
    await relaunch(); await openPage(); await page.waitForSelector('.notice-blue');
    const before = Date.now();
    await startServer();
    const trip = await until('the delivery', async () => { const t = await api(`/trips/${old.id}`, owner); return t.status === 'delivered' && t; }, 70);
    assert.equal(Number(trip.received_tons), 28.4);
    assert.ok(new Date(trip.delivered_at) < before, 'keeps the time it happened');
    await page.waitForSelector('.notice-blue', { state: 'detached' });
  });

  let fresh;
  await step('notifies about a new trip while the app is closed', async () => {
    await wait(1500); shell('input keyevent KEYCODE_HOME');
    let vehicle; // one that may start: papers in order and no bad brakes reported
    for (const v of (await api('/vehicles', owner)).filter((x) => x.status === 'available' && x.ownership === 'own')) {
      const ready = await api(`/trips/ready?vehicle_id=${v.id}&driver_id=${driver.driver_id}`, owner);
      if (!ready.stop.length && !ready.hard.length) { vehicle = v; break; }
    }
    fresh = await api('/trips', owner, { trip_date: old.trip_date, vehicle_id: vehicle.id, driver_id: driver.driver_id, weight_tons: 30, status: 'planned' });
    shell(`cmd jobscheduler run -f ${app} 1`);
    const showing = () => shell('cmd notification list').split('\n').filter((l) => l.includes(`|${app}|`) && !l.includes('ranker'));
    await until('the notification', () => showing().length > 0 && /New trip/.test(shell('dumpsys notification --noredact')));
    assert.ok(!/Updates are waiting/.test(shell('dumpsys notification --noredact')), 'nothing is waiting any more');
    shell('cmd statusbar expand-notifications'); await wait(4000); picture('4-notification');
    assert.equal(showing().length, 1, 'still there after a few seconds');
  });
  await step('does not repeat the same notification', async () => {
    shell('cmd statusbar collapse'); shell('service call notification 1'); await wait(1000);
    const count = () => (shell('dumpsys notification --noredact').match(new RegExp(`NotificationRecord\\([^)]*pkg=${app}`, 'g')) || []).length;
    const before = count(); shell(`cmd jobscheduler run -f ${app} 1`); await wait(4000); assert.ok(count() <= before);
  });
  await step('camera button opens the camera', async () => {
    await relaunch(); await openPage(); await page.click('button:has-text("I have reached the mine")');
    await page.waitForSelector('text=Send photo of the slip'); await wait(3500);
    await page.locator('label:has-text("Send photo of the slip")').click();
    await until('another app in front', () => !shell('dumpsys activity activities').match(/(top|m)ResumedActivity.*\n?/)[0].includes(app)); picture('5-camera');
    shell('input keyevent KEYCODE_BACK'); await wait(1500);
    if (!shell('dumpsys activity activities').match(/(top|m)ResumedActivity.*\n?/)[0].includes(app)) shell('input keyevent KEYCODE_BACK');
    await page.click('button:has-text("My truck has stopped")'); // the page still answers after a cancelled photo
    await page.click('button:has-text("Go back")');
  });

  await step('signing out stops the background check', async () => {
    await page.click('text=Sign out'); await page.waitForSelector('[name=login]');
    await until('no job', () => shell(`cmd jobscheduler run -f ${app} 1 2>&1 || true`).includes('Could not find job'));
  });
  await step('owner signs in, back button closes a window before leaving the page', async () => {
    await page.fill('[name=login]', 'owner@demo.local'); await page.fill('[name=password]', 'demo-pass-123'); await page.click('button[type=submit]');
    await page.waitForSelector('.dock'); await wait(2500); picture('6-owner');
    await page.click('.dock a:has-text("Trips")'); await page.waitForSelector('h1:has-text("Trips")');
    await page.click('.dock .add'); await page.waitForSelector('dialog[open]');
    await wait(800); shell('input keyevent KEYCODE_BACK'); await wait(1000);
    if (await page.locator('dialog[open]').count()) shell('input keyevent KEYCODE_BACK'); // the first one may only close the keyboard
    await page.waitForSelector('dialog[open]', { state: 'detached' });
    assert.ok((await page.evaluate(() => location.hash)).startsWith('#/trips'));
    shell('input keyevent KEYCODE_BACK'); await page.waitForSelector('h1:has-text("Today")');
  });
  await step('saves an Excel file into Downloads', async () => {
    await page.click('.dock a:has-text("Trips")'); await page.click('summary:has-text("Excel")'); await page.click('button:has-text("Save all as Excel")');
    const name = await until('the file', () => shell('ls /sdcard/Download').split('\n').find((f) => /^trips-.*\.xlsx/.test(f)));
    adb('pull', `/sdcard/Download/${name.trim()}`, '/tmp/from-phone.xlsx');
    assert.equal(fs.readFileSync('/tmp/from-phone.xlsx').subarray(0, 2).toString(), 'PK');
    return `${name.trim()}, ${fs.statSync('/tmp/from-phone.xlsx').size} bytes`;
  });
  await step('links to other sites leave the app', async () => {
    await relaunch(); await openPage(); await page.waitForSelector('.dock'); const here = page.url();
    await page.click('a:has-text("Send summary on WhatsApp")').catch(() => {}); await wait(2500);
    assert.equal(new URL(page.url()).origin, new URL(here).origin);
  });
  await step('sends an LR as a PDF through the share sheet', async () => {
    await relaunch(); await openPage(); await page.waitForSelector('.dock');
    assert.ok(/\bshare\b/.test(await page.evaluate(() => navigator.userAgent)), 'the screens can see that this app shares');
    await page.evaluate(async (id) => {
      const r = await fetch(`/api/papers/lr/${id}`, { headers: { authorization: `Bearer ${localStorage.getItem('tms_token')}` } });
      if (!r.ok) throw new Error(`LR answered ${r.status}`);
      let data = ''; for (const b of new Uint8Array(await r.arrayBuffer())) data += String.fromCharCode(b);
      window.CoalApp.postMessage(JSON.stringify({ type: 'share', name: 'LR.pdf', mime: 'application/pdf', text: 'LR', data: btoa(data) }));
    }, old.id);
    await until('the share sheet', () => /Chooser|Resolver|intentresolver/i.test(shell('dumpsys activity activities').match(/(top|m)ResumedActivity.*\n?/)[0])); await wait(1500); picture('8-share');
    shell('input keyevent KEYCODE_BACK'); await wait(1500); await page.waitForSelector('.dock');
  });
  await step('prints', async () => {
    await relaunch(); await openPage(); await page.goto(`http://${host}:4000/#/reports`); await page.click('button:has-text("Print")');
    await until('the print screen', () => shell('dumpsys activity activities').includes('com.android.printspooler')); picture('7-print'); shell('input keyevent KEYCODE_BACK');
  });
  await step('shows a clear page when nothing was saved and the server is off', async () => {
    await stopServer(); shell(`pm clear ${app}`); connectLink(`http://${host}:4000`); await press('Connect'); await reads('No answer from');
  });

  finish();
} catch (error) {
  console.error(error);
  picture('failed');
  fs.writeFileSync(path.join(shots, 'logcat.txt'), adb('logcat', '-d', '-t', '1500'));
  process.exitCode = 1;
} finally {
  server.kill('SIGKILL');
  process.exit();
}
