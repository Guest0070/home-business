import { expect, test } from '@playwright/test';

const errors = [];
test.beforeEach(({ page }) => { errors.length = 0; page.on('pageerror', (e) => errors.push(`${page.url()} ${e.message}`)); });
test.afterEach(() => { expect(errors, 'errors in the browser').toEqual([]); });

const signIn = async (page, who = 'owner@demo.local') => {
  await page.goto('/');
  await page.fill('[name=login]', who);
  await page.fill('[name=password]', 'demo-pass-123');
  await page.click('button[type=submit]');
  await expect(page.locator('.side, .drv')).toBeAttached();
};
const open = async (page, path) => { await page.goto(`/#/${path}`); await expect(page.locator('.skeleton')).toHaveCount(0); };
const api = (page, path, method = 'GET', body = undefined) => page.evaluate(async ([p, m, b]) => {
  const r = await fetch(`/api${p}`, { method: m, headers: { authorization: `Bearer ${localStorage.getItem('tms_token')}`, 'content-type': 'application/json' }, body: b && JSON.stringify(b) });
  return r.json();
}, [path, method, body]);
const dialog = (page) => page.locator('dialog[open]').last();
const field = (page, label) => dialog(page).getByLabel(label, { exact: false }).first();
const choose = async (page, label, text) => { const box = field(page, label); await box.click(); await box.fill(text); await dialog(page).locator('li[role=option]:not([aria-disabled=true])').first().click(); };
const press = (page, name) => dialog(page).getByRole('button', { name }).click();
const said = (page, text) => expect(page.locator('.toast').filter({ hasText: text }).first()).toBeVisible();
/** An own truck that can start a trip now. */
const freeTruck = async (page) => (await api(page, '/vehicles')).filter((v) => v.ownership === 'own' && v.status === 'available' && !v.current_trip_id && v.dispatch_compliance_status !== 'blocked').at(-1);
const newTrip = async (page, extra = {}) => {
  const v = await freeTruck(page);
  const [mines, parties] = [await api(page, '/mines'), await api(page, '/factories')];
  return api(page, '/trips', 'POST', { trip_date: (await api(page, '/board')).date, vehicle_id: v.id, driver_id: v.last_driver_id || undefined, driver_name: v.last_driver_id ? undefined : 'Screen Test', mine_id: mines[0].id, factory_id: parties[0].id, weight_tons: 30, rate_per_ton: 1000, status: 'in_transit', ...extra });
};

const screens = ['', 'trips', 'orders', 'trucks', 'drivers', 'papers', 'challans', 'workshop', 'invoices', 'invoices/new', 'payments', 'hired', 'shops', 'tolls', 'bank', 'save', 'statistics', 'reports', 'sheet', 'settings', 'settings/places', 'settings/logins', 'settings/history', 'settings/backups', 'settings/phone', 'settings/security', 'plan', 'eway', 'tyres', 'accidents', 'collections', 'claims', 'salaries', 'salaries/loans', 'rates', 'quotes', 'cashflow'];
for (const [name, size] of [['desktop', { width: 1360, height: 860 }], ['phone', { width: 390, height: 800 }]]) {
  test(`every screen opens and fits, ${name}`, async ({ page }) => {
    test.setTimeout(120000);
    await page.setViewportSize(size);
    await signIn(page);
    const trip = (await api(page, '/trips?status=in_transit')).rows[0].id;
    const more = [`trips/${trip}`, `trips/${trip}/lr`, `shops/${(await api(page, '/suppliers'))[0].id}`, `invoices/${(await api(page, '/invoices'))[0].id}`, `payments/${(await api(page, '/factories'))[0].id}`, `trucks/${(await api(page, '/vehicles'))[0].id}`];
    for (const path of [...screens, ...more]) {
      await open(page, path);
      await expect(page.locator('main h1').first(), path).toBeVisible();
      expect(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth), `${path} is wider than the screen`).toBeLessThanOrEqual(1);
    }
  });
}

test('a trip from the form to delivered', async ({ page }) => {
  await signIn(page);
  const v = await freeTruck(page);
  await page.getByRole('button', { name: 'New trip' }).first().click();
  await choose(page, 'Truck', v.vehicle_no);
  await choose(page, 'From mine', 'Gevra');
  await choose(page, 'To party', 'Shakti');
  await field(page, 'Loaded weight').fill('30.5');
  await field(page, 'E-way bill number').fill('123');
  await press(page, 'Save trip');
  await expect(dialog(page).getByText('has 12 digits').first()).toBeVisible();
  await field(page, 'E-way bill number').fill('1234 5678 9012');
  await press(page, 'Save trip');
  await said(page, 'saved');
  await page.getByRole('button', { name: 'Loaded, truck has left' }).click();
  await press(page, 'Truck has left');
  await page.getByRole('button', { name: 'Mark delivered' }).click();
  await field(page, 'Received weight').fill('30.1');
  await press(page, 'Mark delivered');
  await expect(page.locator('.steps .now')).toContainText('Delivered');
  await expect(page.getByText('0.4 t')).toBeVisible();
  await expect(page.getByText('123456789012')).toBeVisible();
});

test('saving again after the answer was lost does not add a second payment', async ({ page }) => {
  await signIn(page);
  const count = async () => (await api(page, '/payments')).length;
  const before = await count();
  await open(page, 'payments');
  await page.getByRole('button', { name: 'Record payment' }).click();
  await choose(page, 'Party', 'Shakti');
  await field(page, 'Amount received').fill('1234');
  let lost = false;
  await page.route('**/api/payments', async (route) => { if (route.request().method() === 'POST' && !lost) { lost = true; await route.fetch(); await route.abort(); } else await route.continue(); });
  await press(page, 'Save');
  await expect(dialog(page).locator('.notice-red')).toBeVisible();
  await press(page, 'Save');
  await said(page, 'Payment recorded');
  expect(await count()).toBe(before + 1);
});

test('a form that was opened before someone else changed the trip is refused', async ({ page }) => {
  await signIn(page);
  const t = await newTrip(page);
  await open(page, `trips/${t.id}`);
  await page.getByRole('button', { name: 'Edit', exact: true }).click();
  await field(page, 'Notes').fill('typed on an old copy');
  await api(page, `/trips/${t.id}/eway`, 'PATCH', { eway_bill_no: '999988887777' });
  await press(page, 'Save changes');
  await expect(dialog(page).locator('.notice-red')).toBeVisible();
  expect((await api(page, `/trips/${t.id}`)).eway_bill_no).toBe('999988887777');
});

test('what was typed survives Back and a reload, and leaving on purpose or signing out drops it', async ({ page }) => {
  await signIn(page);
  await open(page, 'challans');
  const start = async () => { await page.getByRole('button', { name: 'Add challan' }).click(); await expect(field(page, 'Challan number')).toBeVisible(); };
  await start();
  await field(page, 'Challan number').fill('CG123');
  await page.goBack();
  await open(page, 'challans');
  await start();
  await expect(field(page, 'Challan number')).toHaveValue('CG123');
  await field(page, 'Amount').fill('500');
  await page.reload();
  await start();
  await expect(field(page, 'Amount')).toHaveValue('500');
  await expect(dialog(page).getByText('Picked up where you left off')).toBeVisible();
  await press(page, 'Cancel');
  await press(page, 'Leave');
  await start();
  await expect(field(page, 'Challan number')).toHaveValue('');
  await field(page, 'Challan number').fill('CG9');
  await page.goBack();
  await page.getByRole('button', { name: 'Sign out' }).click();
  await signIn(page);
  await open(page, 'challans');
  await start();
  await expect(field(page, 'Challan number')).toHaveValue('');
});

test('a pump slip fills the trip, and a pasted bill leaves out what is already there', async ({ page }) => {
  await signIn(page);
  const t = await newTrip(page);
  const date = t.trip_date.split('-').reverse().join('/');
  await open(page, 'shops');
  await page.getByRole('button', { name: 'Add pump or shop' }).click();
  await field(page, 'Name').fill('Screen Test Pump');
  await press(page, 'Save');
  await page.getByRole('button', { name: 'Add slip' }).click();
  await choose(page, 'Truck', t.vehicle_no);
  await field(page, 'Litres').fill('100');
  await field(page, 'Amount').fill('9450');
  await expect(dialog(page).getByText('₹94.50 a litre')).toBeVisible();
  await field(page, 'Slip or bill number').fill('501');
  await press(page, 'Save slip');
  await said(page, `Added to trip ${t.lr_number}`);
  await press(page, 'Cancel');
  await page.getByRole('button', { name: 'Paste their bill' }).click();
  await dialog(page).locator('textarea').fill(`Date\tTruck\tSlip\tLitres\tRate\tAmount\n${date}\t${t.vehicle_no}\t501\t100\t94.5\t9450\n${date}\t${t.vehicle_no}\t502\t80\t94.5\t7560`);
  await press(page, 'Add 2 slips');
  await expect(dialog(page)).toContainText('1 slips added');
  await expect(dialog(page)).toContainText('Already recorded');
  await press(page, 'Done');
  await expect(page.getByText('₹17,010.00').first()).toBeVisible();
  const trip = await api(page, `/trips/${t.id}`);
  expect([Number(trip.diesel_litres), Number(trip.diesel_cost)]).toEqual([180, 17010]);
});

test('a FASTag file finds its trip and can be taken back', async ({ page }) => {
  await signIn(page);
  const t = await newTrip(page);
  const now = new Date(Date.now() + 19800000 - 60000).toISOString().slice(0, 19).replace('T', ' ');
  await open(page, 'tolls');
  await page.getByRole('button', { name: 'Load FASTag statement' }).click();
  await dialog(page).locator('input[type=file]').setInputFiles({ name: 'fastag.csv', mimeType: 'text/csv', buffer: Buffer.from(`FASTag statement\nTransaction Date Time,Vehicle Number,Plaza Name,Amount,Transaction ID\n${now},${t.vehicle_no},Screen Plaza,340,X1\n${now},XX00XX0000,Screen Plaza,10,X2\n`) });
  await expect(dialog(page)).toContainText('not in the list');
  await press(page, 'Save 1 row');
  await expect(page.locator('dialog[open]')).toHaveCount(0);
  await expect(page.getByText('Screen Plaza')).toBeVisible();
  expect(Number((await api(page, `/trips/${t.id}`)).toll)).toBe(340);
  await page.getByRole('button', { name: 'Take back last file' }).click();
  await press(page, 'Take back');
  await said(page, '1 toll removed');
  expect(Number((await api(page, `/trips/${t.id}`)).toll)).toBe(0);
});

test('the LR prints one page for each copy, without rates', async ({ page }) => {
  await signIn(page, 'dispatch@demo.local');
  const t = (await api(page, '/trips?status=in_transit')).rows[0];
  await open(page, `trips/${t.id}/lr`);
  await expect(page.locator('.paper')).toHaveCount(3);
  await expect(page.locator('.paper').first()).toContainText('payable by');
  expect(await page.locator('main').innerText()).not.toContain('₹');
  const pdf = (await page.pdf({ format: 'A4' })).toString('latin1');
  expect(pdf.match(/\/Type\s*\/Page\b/g).length).toBe(3);
});

test('an invoice and its payment', async ({ page }) => {
  await signIn(page);
  const t = await newTrip(page);
  const party = (await api(page, `/trips/${t.id}`)).factory_id;
  await open(page, `invoices/new?party=${party}`);
  await page.getByRole('button', { name: 'Make invoice' }).click();
  await expect(page.locator('.paper')).toContainText(t.lr_number);
  await page.getByRole('button', { name: 'Record payment' }).click();
  await press(page, 'Save');
  await said(page, 'Payment recorded');
  await expect(page.locator('h1 .tag')).toHaveText('Paid');
});

test('a driver’s update waits for the signal and then goes by itself', async ({ page, context }) => {
  await page.setViewportSize({ width: 390, height: 800 });
  await signIn(page, '9000000999');
  await page.getByRole('button', { name: 'English' }).click();
  const id = (await api(page, '/me')).current[0].id;
  await context.setOffline(true);
  const moving = page.getByRole('button', { name: 'Moving again' });
  if (await moving.count()) await moving.click();
  await page.locator('.job input[type=number]').first().fill('29.5');
  await page.getByRole('button', { name: 'Unloaded at the party' }).first().click();
  await expect(page.locator('.notice').filter({ hasText: 'waiting to go' })).toBeVisible();
  await context.setOffline(false);
  await expect(page.locator('.notice').filter({ hasText: 'waiting to go' })).toHaveCount(0, { timeout: 40000 });
  expect((await api(page, '/me')).recent.some((r) => r.id === id)).toBe(true);
});

test('motion: figures end on the right number, a truck glides between lanes, menus stay on top', async ({ page }) => {
  await page.clock.install();
  await signIn(page);
  const t = await newTrip(page, { status: 'loading' });
  await open(page, '');
  const money = (await api(page, '/board')).money;
  const figure = page.locator('.figures a').filter({ hasText: 'Parties owe you' }).locator('strong');
  await page.waitForTimeout(1000);
  const shown = await figure.innerText();
  expect(Number(shown.replace(/[^\d.]/g, '')) * (shown.includes('Cr') ? 1e7 : 1e5) / Number(money.receivable)).toBeCloseTo(1, 1);
  expect(await figure.evaluate((n) => parseFloat(getComputedStyle(n.querySelector('.count')).fontSize))).toBeGreaterThan(24);
  // The board reloads by itself; the truck must be seen moving, not jumping.
  await page.evaluate(() => { window.glides = 0; const real = Element.prototype.animate; Element.prototype.animate = function animate(...a) { if (this.dataset?.glide) window.glides += 1; return real.apply(this, a); }; });
  await api(page, `/trips/${t.id}/status`, 'POST', { status: 'in_transit' });
  await page.clock.fastForward(61000);
  await expect(page.locator('.lane-road').getByText(t.vehicle_no.slice(-4))).toBeVisible();
  expect(await page.evaluate(() => window.glides)).toBeGreaterThan(0);
  // A finished entrance must not trap an open menu behind the panel under it.
  await open(page, 'trips');
  await page.waitForTimeout(700);
  const menu = page.locator('.menu summary').first();
  if (await menu.count()) { await menu.click(); await page.waitForTimeout(300); const top = await page.locator('.menu[open] > div > *').last().evaluate((n) => { const b = n.getBoundingClientRect(); return n.contains(document.elementFromPoint(b.x + b.width / 2, b.y + b.height / 2)); }); expect(top).toBe(true); }
});

test('motion: nothing moves for people who switched animations off', async ({ page }) => {
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await signIn(page);
  await open(page, `trips/${(await api(page, '/trips?status=in_transit')).rows[0].id}`);
  expect(await page.evaluate(() => document.getAnimations().length)).toBe(0);
  await open(page, 'statistics');
  expect(await page.evaluate(() => document.getAnimations().length)).toBe(0);
});
