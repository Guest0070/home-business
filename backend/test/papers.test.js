// Version 2.3: papers as PDF, an invoice with every slip behind it, credit and debit notes, and who sent what.
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { after, before, test } from 'node:test';
import { deflateSync, inflateSync } from 'node:zlib';
import { PDFArray, PDFDocument, PDFName, PDFRawStream } from 'pdf-lib';
import { clientFor, freshDatabase } from './helpers.js';
import { amountInWords as screenWords, moneyExact } from '../../frontend/src/lib/format.js';

const drop = await freshDatabase('papers');
const { today } = await import('../src/config/env.js');
const { pool, query } = await import('../src/config/db.js');
const { migrate } = await import('../src/config/migrate.js');
const { default: app } = await import('../src/app.js');
const { amountInWords, lookAtPhoto, makePdf, rupees, salarySlipPdf } = await import('../src/services/pdf.js');

let server; let as; let owner; const users = {}; let seq = 0; let vehicle; let driver;
const day = (offset) => { const d = new Date(`${today()}T00:00:00Z`); d.setUTCDate(d.getUTCDate() + offset); return d.toISOString().slice(0, 10); };
const ok = (res, status = 200) => { assert.equal(res.status, status, Buffer.isBuffer(res.body) ? res.body.toString('latin1', 0, 200) : JSON.stringify(res.body)); return res.body; };
const refused = (res, status, words) => { assert.equal(res.status, status, JSON.stringify(res.body)); if (words) assert.match(res.body.message, words); };
const one = async (sql, args) => (await query(sql, args)).rows[0];
const party = async (extra = {}) => { seq += 1; return ok(await owner.post('/factories', { name: `Test Party ${seq}`, ...extra }), 201); };
async function trip(extra = {}) {
  return ok(await owner.post('/trips', { trip_date: day(-1), vehicle_id: vehicle.id, driver_id: driver.id, weight_tons: 10, rate_per_ton: 1234.5, status: 'delivered', ...extra, factory_id: extra.factory_id || (await party()).id }), 201);
}
const bill = async (trips, extra = {}) => ok(await owner.post('/invoices', { factory_id: trips[0].factory_id, invoice_date: today(), gst_mode: 'none', legs: trips.map((t) => ({ trip_id: t.id, leg: 'out' })), ...extra }), 201);
const attach = async (t, name, bytes, label) => { const form = new FormData(); if (label) form.append('label', label); form.append('file', new Blob([bytes]), name); return ok(await owner.post(`/files/trip/${t.id}`, form), 201); };

/** The words on each page, read back through the letter table of the font, so the file is tested as another program sees it. */
async function read(bytes) {
  const doc = await PDFDocument.load(bytes);
  const tables = new Map();
  const letters = (font) => {
    if (!tables.has(font)) {
      const map = new Map();
      for (const [, code, text] of inflate(font.lookup(PDFName.of('ToUnicode'))).matchAll(/<([0-9a-f]{4})> <([0-9a-f ]*)>/gi)) map.set(code.toUpperCase(), Buffer.from(text.replaceAll(' ', ''), 'hex').swap16().toString('utf16le'));
      tables.set(font, map);
    }
    return tables.get(font);
  };
  return doc.getPages().map((page) => {
    const fonts = page.node.Resources()?.lookup(PDFName.of('Font'));
    const contents = page.node.Contents();
    const streams = contents instanceof PDFArray ? contents.asArray().map((r) => doc.context.lookup(r)) : [contents].filter(Boolean);
    const lines = [];
    for (const ops of streams.map(inflate)) {
      for (const [, name, shown] of ops.matchAll(/\/(F\d) [\d.]+ Tf [^T]*Tm (.*?) ET/g)) {
        const table = letters(fonts.lookup(PDFName.of(name)));
        lines.push([...shown.matchAll(/<([0-9A-F]*)>/gi)].map(([, hex]) => (hex.match(/.{4}/g) || []).map((c) => table.get(c.toUpperCase()) ?? '\ufffd').join('')).join(''));
      }
    }
    return lines.join('\n');
  });
}
const inflate = (stream) => { const raw = stream instanceof PDFRawStream ? Buffer.from(stream.getContents()) : Buffer.from(stream.getUnencodedContents()); try { return inflateSync(raw).toString('latin1'); } catch { return raw.toString('latin1'); } };
const paper = async (who, path) => read(ok(await who.get(`/papers/${path}`)));

// red and green above, blue and yellow below
const photo = Buffer.from('/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDAAUDBAQEAwUEBAQFBQUGBwwIBwcHBw8LCwkMEQ8SEhEPERETFhwXExQaFRERGCEYGh0dHx8fExciJCIeJBweHx7/2wBDAQUFBQcGBw4ICA4eFBEUHh4eHh4eHh4eHh4eHh4eHh4eHh4eHh4eHh4eHh4eHh4eHh4eHh4eHh4eHh4eHh4eHh7/wAARCAAgAEADAREAAhEBAxEB/8QAHwAAAQUBAQEBAQEAAAAAAAAAAAECAwQFBgcICQoL/8QAtRAAAgEDAwIEAwUFBAQAAAF9AQIDAAQRBRIhMUEGE1FhByJxFDKBkaEII0KxwRVS0fAkM2JyggkKFhcYGRolJicoKSo0NTY3ODk6Q0RFRkdISUpTVFVWV1hZWmNkZWZnaGlqc3R1dnd4eXqDhIWGh4iJipKTlJWWl5iZmqKjpKWmp6ipqrKztLW2t7i5usLDxMXGx8jJytLT1NXW19jZ2uHi4+Tl5ufo6erx8vP09fb3+Pn6/8QAHwEAAwEBAQEBAQEBAQAAAAAAAAECAwQFBgcICQoL/8QAtREAAgECBAQDBAcFBAQAAQJ3AAECAxEEBSExBhJBUQdhcRMiMoEIFEKRobHBCSMzUvAVYnLRChYkNOEl8RcYGRomJygpKjU2Nzg5OkNERUZHSElKU1RVVldYWVpjZGVmZ2hpanN0dXZ3eHl6goOEhYaHiImKkpOUlZaXmJmaoqOkpaanqKmqsrO0tba3uLm6wsPExcbHyMnK0tPU1dbX2Nna4uPk5ebn6Onq8vP09fb3+Pn6/9oADAMBAAIRAxEAPwDzevhz+qAoAKACgD0Wvlz/ADfCgAoAKAPOq+oP9IAoAKACgD0Wvlz/ADfCgAoAKAPnyv8AQg/XQoAKACgD9Ea/ynPuAoAKACgD87q/1YPhwoAKACgD9Ea/ynPuAoAKACgD/9k=', 'base64');
/** The same photo with the note a phone adds when it is held another way. */
const turned = (n) => { const exif = Buffer.concat([Buffer.from('Exif\0\0MM\0*\0\0\0\x08\0\x01\x01\x12\0\x03\0\0\0\x01\0', 'latin1'), Buffer.from([n, 0, 0, 0, 0, 0, 0])]); return Buffer.concat([photo.subarray(0, 2), Buffer.from([0xff, 0xe1, 0, exif.length + 2]), exif, photo.subarray(2)]); };
const png = () => {
  const crc = (b) => { let c = ~0; for (const x of b) { c ^= x; for (let i = 0; i < 8; i += 1) c = c & 1 ? (c >>> 1) ^ 0xedb88320 : c >>> 1; } return ~c >>> 0; };
  const part = (type, data) => { const t = Buffer.concat([Buffer.from(type), data]); const n = Buffer.alloc(4); n.writeUInt32BE(data.length); const c = Buffer.alloc(4); c.writeUInt32BE(crc(t)); return Buffer.concat([n, t, c]); };
  const row = Buffer.concat([Buffer.from([0]), Buffer.alloc(4 * 8, 128)]);
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 13, 10, 26, 10]), part('IHDR', Buffer.from([0, 0, 0, 8, 0, 0, 0, 4, 8, 6, 0, 0, 0])), part('IDAT', deflateSync(Buffer.concat([row, row, row, row]))), part('IEND', Buffer.alloc(0))]);
};
const smallPdf = async (pages = 1, locked = false) => { const d = await PDFDocument.create(); for (let i = 0; i < pages; i += 1) d.addPage([300, 200 + i]); if (locked) d.context.trailerInfo.Encrypt = d.context.register(d.context.obj({ Filter: 'Standard' })); return Buffer.from(await d.save({ useObjectStreams: !locked })); };
const webp = Buffer.concat([Buffer.from('RIFF\x10\0\0\0WEBPVP8 ', 'latin1'), Buffer.alloc(40)]);

before(async () => {
  await migrate({ log() {} });
  server = app.listen(0);
  await new Promise((r) => server.once('listening', r));
  as = clientFor(`http://127.0.0.1:${server.address().port}/api`);
  owner = as(ok(await as().post('/auth/setup', { code: '12345678', name: 'Papa', email: 'o@example.com', password: 'coal-trucks-42' }), 201).token);
  vehicle = ok(await owner.post('/vehicles', { vehicle_no: 'CG04AB1234', ownership: 'own' }), 201);
  driver = ok(await owner.post('/drivers', { name: 'कृष्ण कुमार शर्मा', license_no: 'CG0420200001' }), 201);
  for (const role of ['manager', 'accountant', 'dispatcher', 'viewer', 'driver']) {
    const made = ok(await owner.post('/users', { name: role, email: `${role}@example.com`, role, ...(role === 'driver' && { driver_id: driver.id, phone: '9000000777' }) }), 201);
    await query('UPDATE users SET must_change_password = FALSE WHERE id = $1', [made.user.id]);
    users[role] = as(ok(await as().post('/auth/login', { login: `${role}@example.com`, password: made.temporary_password })).token);
  }
  await query("UPDATE company_settings SET company_name = 'श्री गणेश Roadways', address = 'मेन रोड, Korba', gstin = '22AAAAA0000A1Z5', state_code = '22', lr_terms = 'माल मालिक की जिम्मेदारी पर'");
});
after(async () => { server.close(); server.closeAllConnections(); await pool.end(); await drop(); });

test('an LR has everything but the rate, for whoever asks', async () => {
  const t = await trip({ weight_tons: 27.125, rate_per_ton: 4321.5, factory_id: (await party({ name: 'शक्ति इस्पात', address: 'Industrial Area\nRaipur' })).id });
  // a PDF keeps Hindi in the order it is drawn, so the short i stands before its letter
  for (const who of [owner, users.dispatcher, users.viewer]) {
    const pages = await paper(who, `lr/${t.id}`);
    assert.equal(pages.length, 1);
    for (const words of [/श्री गणेश Roadways/, /consignee copy/, new RegExp(t.lr_number), /CG04AB1234/, /27\.125/, /शिक्त इस्पात/, /Industrial Area\nRaipur/, /Authoris|signature/]) assert.match(pages[0], words);
    for (const words of [/₹/, /4,?321/, /17,?220/, /\bRate\b/i, /Amount/i]) assert.doesNotMatch(pages[0], words);
  }
  const all = await paper(owner, `lr/${t.id}?copies=consignee,driver,office`);
  assert.deepEqual(all.map((p) => p.match(/(\w+) copy/)[1]), ['consignee', 'driver', 'office']);
  refused(await owner.get(`/papers/lr/${t.id}?copies=toString`), 400);
  refused(await owner.get(`/papers/lr/${driver.id}`), 404, /Trip not found/);
});

test('each role gets only its own papers', async () => {
  const t = await trip(); const i = await bill([t]);
  const note = ok(await owner.post(`/invoices/${i.id}/notes`, { kind: 'credit', note_date: today(), amount: 100, reason: 'Short load' }), 201);
  await query("INSERT INTO salary_sheets (driver_id, month, salary, net, paid_on) VALUES ($1, '2026-04-01', 18000, 18000, '2026-05-01')", [driver.id]);
  const slip = await one('SELECT id FROM salary_sheets');
  const money = [`invoice/${i.id}`, `note/${note.id}`, `statement/${t.factory_id}`, `bundle/${i.id}`, `bundle/${i.id}/check`, `salary/${slip.id}`];
  for (const who of [owner, users.manager, users.accountant]) for (const path of [`lr/${t.id}`, ...money]) ok(await who.get(`/papers/${path}`));
  for (const who of [users.dispatcher, users.viewer]) for (const path of [...money, 'hire?owner=x']) refused(await who.get(`/papers/${path}`), 403);
  for (const path of [`lr/${t.id}`, ...money, `sent/${i.id}`]) refused(await users.driver.get(`/papers/${path}`), 403);
  refused(await as().get(`/papers/lr/${t.id}`), 401);
});

test('an invoice of 200 loads runs over pages, each with the heading and its number', async () => {
  const p = await party({ name: 'Long Name Steel and Power Company Private Limited, Unit 2', state_code: '22' });
  await query(`INSERT INTO trips (trip_date, lr_number, vehicle_id, driver_id, driver_name, factory_id, weight_tons, rate_per_ton, status)
    SELECT CURRENT_DATE - 3, 'LONG-' || LPAD(n::text, 4, '0'), $1, $2, 'X', $3, 30, 1000, 'delivered' FROM generate_series(1, 200) n`, [vehicle.id, driver.id, p.id]);
  const trips = (await query('SELECT id, factory_id FROM trips WHERE factory_id = $1 ORDER BY lr_number', [p.id])).rows;
  const i = await bill(trips, { gst_mode: 'forward', gst_rate: 5, notes: 'नोट: समय पर भुगतान करें' });
  const pages = await paper(owner, `invoice/${i.id}`);
  const text = pages.join('\n');
  assert.ok(pages.length >= 5);
  pages.forEach((page, n) => { if (/LONG-/.test(page)) assert.match(page, /No\.\nDate\nLR\nTruck/); assert.match(page, new RegExp(`page ${n + 1} of ${pages.length}`)); });
  assert.deepEqual(text.match(/LONG-\d{4}/g), Array.from({ length: 200 }, (_, n) => `LONG-${String(n + 1).padStart(4, '0')}`), 'every load once and in order');
  for (const words of ['₹60,00,000.00', 'CGST 2.5%', '₹1,50,000.00', '₹63,00,000.00', 'Rupees Sixty Three Lakh Only', 'Authorised signatory', '6,000', 'SAC 996511']) assert.ok(text.includes(words), words);
});

test('a note and the statement show the correction', async () => {
  const t = await trip({ rate_per_ton: 1000 }); await query("UPDATE factories SET state_code = '20' WHERE id = $1", [t.factory_id]);
  const i = await bill([t], { gst_mode: 'forward', gst_rate: 5 });
  const credit = ok(await owner.post(`/invoices/${i.id}/notes`, { kind: 'credit', note_date: today(), amount: 1000, reason: 'दर गलत थी, rate was wrong' }), 201);
  const debit = ok(await owner.post(`/invoices/${i.id}/notes`, { kind: 'debit', note_date: today(), amount: 200, reason: 'Extra waiting' }), 201);
  const [a] = await paper(owner, `note/${credit.id}`); const [b] = await paper(owner, `note/${debit.id}`);
  for (const words of ['Credit note', credit.note_no, i.invoice_no, 'rate was wrong', '₹1,000.00', 'IGST 5%', '₹50.00', '₹1,050.00', 'One Thousand Fifty']) assert.ok(a.includes(words), words);
  assert.match(b, /Debit note[^]*₹210\.00/);
  const [s] = await paper(owner, `statement/${t.factory_id}`);
  for (const words of [`Credit note ${credit.note_no}`, `Debit note ${debit.note_no}`, '₹1,050.00', '₹9,660.00', 'To be paid']) assert.ok(s.includes(words), words);
  const later = (await paper(owner, `statement/${t.factory_id}?from=${day(1)}&to=${day(2)}`))[0];
  assert.match(later, /Opening balance\n₹9,660\.00/);
  assert.equal(Number(ok(await owner.get(`/invoices/${i.id}`)).balance), 9660);
});

test('the account of a truck owner, whatever is in the name', async () => {
  const hired = ok(await owner.post('/vehicles', { vehicle_no: 'OD09ZZ0001', ownership: 'market', owner_name: 'M/s "Sahu" & Sons 🚛' }), 201);
  await trip({ vehicle_id: hired.id, expense: { hire_charges: 8000 } });
  ok(await owner.post('/hire/payments', { owner_name: 'M/s "Sahu" & Sons 🚛', payment_date: today(), kind: 'payment', amount: 3000, notes: 'our own remark' }), 201);
  ok(await owner.post('/hire/payments', { owner_name: 'M/s "Sahu" & Sons 🚛', payment_date: today(), kind: 'deduction', amount: 500, notes: 'Shortage 2 t' }), 201);
  const path = `hire?owner=${encodeURIComponent('m/s "sahu" & sons 🚛')}`;
  const text = (await paper(owner, path)).join('\n');
  for (const words of ['M/s "Sahu" & Sons', '₹8,000.00', '₹3,000.00', 'Shortage 2 t', 'To be paid', '₹4,500.00']) assert.ok(text.includes(words), words);
  assert.doesNotMatch(text, /own remark|12,?345|1,?234/, 'neither our notes nor our own freight');
  assert.match((await owner.get(`/papers/${path}`)).headers.get('content-disposition'), /^attachment; filename="[\w.\- ()]+\.pdf"$/);
  ok(await owner.post('/papers/sent', { kind: 'hire', id: 'M/s "Sahu" & Sons 🚛', to: 'Sahu' }), 201);
  assert.equal(ok(await owner.get(`/papers/sent/${encodeURIComponent('hire:M/s "Sahu" & Sons 🚛')}`))[0].sent_to, 'Sahu');
});

test('names with signs no font has never stop a paper', async () => {
  const odd = 'José 🚛👨‍👩‍👧 தமிழ் \u202Eabc\u0000\ud83d Ω ﬁ\tx र्‍ य़ ' + 'अ'.repeat(3000) + ' ' + 'W'.repeat(500);
  const pages = await read(await salarySlipPdf({ name: odd, phone: null, month: '2026-11-01', salary: 18000, leave_days: 2, leave_cut: 1200, extra: 500, extra_note: odd, loan_cut: 0, cash_cut: 0, paid_before: 0, net: 17300, paid_on: '2026-12-01' }, { company_name: odd, address: odd }));
  const text = pages.join('\n');
  assert.ok(pages.length > 1);
  assert.match(text, /José/); assert.match(text, /वेतन/); assert.match(text, /₹17,300\.00/); assert.match(text, /−₹1,200\.00/);
  assert.doesNotMatch(text, /\ufffd|🚛/);
  assert.equal((await read(await makePdf('', () => {}))).length, 0);
});

test('amounts read the same as on the screen', () => {
  for (const n of [0, 0.05, 1, 19.99, 100, 1000, 99999.5, 100000, 12345678.9, 1e9, 25e9, -500]) { assert.equal(rupees(n), moneyExact(n)); if (n >= 0) assert.equal(amountInWords(n), screenWords(n)); }
});

test('the bundle goes invoice, missing slips, then each trip with its LR and slips', async () => {
  const p = await party(); const make = (n) => trip({ factory_id: p.id, trip_date: day(-n) });
  const [late, webpOnly, broken, none, early] = [await make(1), await make(2), await make(3), await make(4), await make(5)];
  await attach(early, 'a.jpg', turned(6), 'Unloading slip'); await attach(early, 'b.pdf', await smallPdf(2)); await attach(early, 'load.jpg', photo, 'Loading slip');
  await attach(webpOnly, 'c.webp', webp, 'Unloading slip');
  await attach(broken, 'locked.pdf', await smallPdf(1, true)); await attach(broken, 'junk.pdf', Buffer.from('%PDF-1.4\nnothing here')); await attach(broken, 'half.pdf', (await smallPdf(3)).subarray(0, 300)); await attach(broken, 'cut.jpg', photo.subarray(0, 40)); await attach(broken, 'cut.png', png().subarray(0, 60)); await attach(broken, 'fine.png', png(), 'Slip');
  await attach(none, 'load.jpg', photo, 'Loading slip'); await attach(late, 'z.jpg', photo, 'Unloading slip');
  const i = await bill([late, webpOnly, broken, none, early]);
  const check = ok(await owner.get(`/papers/bundle/${i.id}/check`));
  assert.deepEqual(check.missing.map((m) => m.trip_id), [none.id]);
  assert.deepEqual(check.cannot.map((x) => x.file_name), ['locked.pdf', 'junk.pdf', 'half.pdf', 'cut.jpg', 'cut.png', 'c.webp']);
  assert.match(check.cannot[0].reason, /password/); assert.match(check.cannot.at(-1).reason, /WebP/);
  const bytes = ok(await owner.get(`/papers/bundle/${i.id}`));
  const pages = await read(bytes);
  const first = pages.map((x) => x.split('\n'));
  assert.match(pages[0], new RegExp(i.invoice_no)); assert.match(pages[1], /Slips not in this file/);
  assert.match(pages[1], new RegExp(none.lr_number)); assert.match(pages[1], /c\.webp[^]*WebP/); assert.match(pages[1], /locked\.pdf/);
  const order = pages.slice(2).map((x) => (/Lorry receipt/.test(x) ? `lr ${x.match(/LR-\d+-\d+/)[0]}` : /could not be joined/.test(x) ? 'trouble' : x ? 'photo' : 'pdf'));
  assert.deepEqual(order, [`lr ${early.lr_number}`, 'photo', 'pdf', 'pdf', `lr ${none.lr_number}`, `lr ${broken.lr_number}`, ...Array(5).fill('trouble'), 'photo', `lr ${webpOnly.lr_number}`, 'trouble', `lr ${late.lr_number}`, 'photo']);
  assert.ok(first.length === 2 + order.length);
  assert.doesNotMatch(pages.slice(1).join('\n'), /₹/, 'no amount after the invoice itself');
  const whole = await trip(); await attach(whole, 'x.jpg', photo); const w = await bill([whole]);
  assert.deepEqual((await paper(owner, `bundle/${w.id}`)).map((x) => /Slips not/.test(x)), [false, false, false], 'no list when nothing is missing');
});

const canDraw = spawnSync('pdftoppm', ['-v']).status === 0;
test('a photo stands upright however the phone was held', { skip: !canDraw && 'pdftoppm is not installed' }, async () => {
  const upright = { 1: 'RGBY', 2: 'GRYB', 3: 'YBGR', 4: 'BYRG', 5: 'RBGY', 6: 'BRYG', 7: 'YGBR', 8: 'GYRB' };
  const t = await trip(); for (let n = 1; n <= 8; n += 1) { assert.equal(lookAtPhoto(turned(n)).turn, n); await attach(t, `${n}.jpg`, turned(n)); }
  const bytes = ok(await owner.get(`/papers/bundle/${(await bill([t])).id}`));
  for (let n = 1; n <= 8; n += 1) {
    const ppm = execFileSync('pdftoppm', ['-r', '36', '-f', String(n + 2), '-l', String(n + 2), '-'], { input: bytes });
    const [, w, h] = ppm.toString('latin1', 0, 20).match(/^P6\s(\d+) (\d+)\s255\s/).map(Number); const at = ppm.length - w * h * 3;
    const seen = []; let box = [w, h, 0, 0];
    const colour = (x, y) => { const [r, g, b] = ppm.subarray(at + (y * w + x) * 3, at + (y * w + x) * 3 + 3); return r > 180 && g < 90 && b < 90 ? 'R' : g > 150 && r < 90 && b < 90 ? 'G' : b > 180 && r < 90 && g < 90 ? 'B' : r > 200 && g > 200 && b < 90 ? 'Y' : ''; };
    for (let y = 0; y < h; y += 1) for (let x = 0; x < w; x += 1) if (colour(x, y)) box = [Math.min(box[0], x), Math.min(box[1], y), Math.max(box[2], x), Math.max(box[3], y)];
    for (const y of [box[1] + 2, box[3] - 2]) for (const x of [box[0] + 2, box[2] - 2]) seen.push(colour(x, y));
    assert.equal(seen.join(''), upright[n], `held as ${n}`);
    assert.equal(box[2] - box[0] > box[3] - box[1], n <= 4);
  }
});

test('a sent paper is remembered, and dispatch sees only its LRs', async () => {
  const t = await trip(); const i = await bill([t]);
  ok(await users.dispatcher.post('/papers/sent', { kind: 'lr', id: t.id, to: 'Shakti Ispat' }), 201);
  refused(await users.dispatcher.post('/papers/sent', { kind: 'invoice', id: i.id }), 403);
  refused(await owner.post('/papers/sent', { kind: 'invoice', id: t.id }), 404); refused(await owner.post('/papers/sent', { kind: 'invoice', id: 'x' }), 404); refused(await owner.post('/papers/sent', { kind: 'other', id: i.id }), 400);
  ok(await users.accountant.post('/papers/sent', { kind: 'bundle', id: i.id }), 201);
  assert.deepEqual(ok(await users.viewer.get(`/papers/sent/${t.id}`)).map((s) => [s.kind, s.sent_to, s.sent_by]), [['lr', 'Shakti Ispat', 'dispatcher']]);
  assert.deepEqual(ok(await users.dispatcher.get(`/papers/sent/${i.id}`)), []);
  assert.deepEqual(ok(await owner.get(`/invoices/${i.id}`)).sends.map((s) => [s.kind, s.sent_by]), [['bundle', 'accountant']]);
});

test('a PDF whose pages run in circles is turned away at once', async () => {
  const { openPdf } = await import('../src/services/pdf.js');
  const parts = ['1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n'];
  for (let n = 2; n < 40; n += 1) parts.push(`${n} 0 obj\n<< /Type /Pages /Count 2 /Kids [${n + 1} 0 R ${n + 1} 0 R] >>\nendobj\n`);
  parts.push('40 0 obj\n<< /Type /Page /MediaBox [0 0 9 9] >>\nendobj\n');
  const started = Date.now();
  assert.equal(await openPdf(Buffer.from(`%PDF-1.4\n${parts.join('')}trailer\n<< /Root 1 0 R /Size 41 >>\n%%EOF`)), 'the PDF is damaged');
  assert.ok(Date.now() - started < 2000);
});
