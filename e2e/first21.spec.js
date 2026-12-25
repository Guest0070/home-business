import { expect, test } from '@playwright/test';
import { codeAt, stepNow } from '../backend/src/services/twoStep.js';

// The features of release 2.3. Runs after app.spec.js on the same database.
const errors = [];
test.beforeEach(({ page }) => { errors.length = 0; page.on('pageerror', (e) => errors.push(`${page.url()} ${e.message}`)); });
test.afterEach(() => { expect(errors, 'errors in the browser').toEqual([]); });

const typeLogin = async (page, who) => { await page.goto('/'); await page.fill('[name=login]', who); await page.fill('[name=password]', 'demo-pass-123'); await page.click('button[type=submit]'); };
const signIn = async (page, who = 'owner@demo.local') => { await typeLogin(page, who); await expect(page.locator('.side, .drv')).toBeAttached(); };
const open = async (page, path) => { await page.goto(`/#/${path}`); await expect(page.locator('.skeleton')).toHaveCount(0); };
const api = (page, path, method = 'GET', body = undefined) => page.evaluate(async ([p, m, b]) => {
  const r = await fetch(`/api${p}`, { method: m, headers: { authorization: `Bearer ${localStorage.getItem('tms_token')}`, 'content-type': 'application/json' }, body: b && JSON.stringify(b) });
  return r.json();
}, [path, method, body]);
const dialog = (page) => page.locator('dialog[open]').last();
const field = (page, label) => dialog(page).getByLabel(label, { exact: false }).first();
const press = (page, name) => dialog(page).getByRole('button', { name }).click();
const said = (page, text) => expect(page.locator('.toast').filter({ hasText: text }).first()).toBeVisible();
const fits = async (page) => expect(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBeLessThanOrEqual(1);
const picture = { name: 'bill.png', mimeType: 'image/png', buffer: Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64') };
/** The owner in a second browser window, while the driver is in the first. */
const other = async (browser, who) => { const context = await browser.newContext(); const page = await context.newPage(); await signIn(page, who); return page; };
const driverOf = async (page) => (await api(page, '/users')).find((u) => u.phone === '9000000999').driver_id;
/** A planned trip for the demo driver, on a truck that may start. */
const plannedTrip = async (page) => {
  const driver = await driverOf(page);
  for (const t of (await api(page, '/trips?status=in_transit')).rows.filter((x) => x.driver_id === driver)) await api(page, `/trips/${t.id}/status`, 'POST', { status: 'delivered', received_tons: t.weight_tons });
  const v = (await api(page, '/vehicles')).filter((x) => x.ownership === 'own' && x.status === 'available' && !x.current_trip_id && x.dispatch_compliance_status === 'clear').at(-1);
  const [mines, parties, board] = [await api(page, '/mines'), await api(page, '/factories'), await api(page, '/board')];
  return { ...(await api(page, '/trips', 'POST', { trip_date: board.date, vehicle_id: v.id, driver_id: driver, mine_id: mines[0].id, factory_id: parties[0].id, rate_per_ton: 1000, status: 'planned' })), vehicle_no: v.vehicle_no };
};

test('two-step sign in: set up, a code, a printed code, a remembered device, and off again', async ({ page, browser }) => {
  test.setTimeout(90000);
  await signIn(page, 'accounts@demo.local');
  await open(page, 'settings/security');
  await page.getByRole('button', { name: 'Turn on' }).click();
  await expect(dialog(page).locator('img')).toBeVisible();
  const secret = (await dialog(page).locator('.secret code').innerText()).replace(/\s/g, '');
  await field(page, 'Your password').fill('demo-pass-123');
  await field(page, 'six numbers').fill('000000');
  await press(page, 'Turn on');
  await expect(dialog(page).locator('.notice-red')).toContainText('does not match');
  const first = stepNow();
  await field(page, 'six numbers').fill(codeAt(secret, first));
  await press(page, 'Turn on');
  await expect(dialog(page).locator('.codes code')).toHaveCount(10);
  const codes = await dialog(page).locator('.codes code').allInnerTexts();
  expect(new Set(codes).size).toBe(10);
  await press(page, 'I have kept the codes');
  await expect(page.locator('main')).toContainText('asks for a code on every new device');
  await page.getByRole('button', { name: 'Sign out' }).click();

  await page.route('**/auth/login/code', (route) => route.fulfill({ status: 401, contentType: 'application/json', body: '{"message":"That took too long. Enter your password again."}' }), { times: 1 });
  await typeLogin(page, 'accounts@demo.local');
  await page.getByLabel('Code').fill('123456');
  await page.click('button[type=submit]');
  await expect(page.getByText('That took too long')).toBeVisible();
  await expect(page.locator('[name=login]')).toHaveValue('accounts@demo.local');
  await typeLogin(page, 'accounts@demo.local');
  const box = page.getByLabel('Code');
  await expect(box).toHaveAttribute('autocomplete', 'one-time-code');
  await box.fill(codeAt(secret, first)); // used once already
  await page.click('button[type=submit]');
  await expect(page.locator('.notice-red')).toContainText('already used');
  await box.fill(codeAt(secret, first + 1));
  await page.getByLabel('Remember this device').check();
  await page.click('button[type=submit]');
  await expect(page.locator('.side')).toBeAttached();
  await page.getByRole('button', { name: 'Sign out' }).click();
  await signIn(page, 'accounts@demo.local'); // remembered: no code
  await open(page, 'settings/security');
  await expect(page.locator('main .table')).toContainText('Remembered');

  // On a browser it does not know, a printed code works, once, and few left are mentioned.
  const elsewhere = await (await browser.newContext()).newPage();
  for (const [i, code] of codes.slice(0, 7).entries()) {
    await typeLogin(elsewhere, 'accounts@demo.local');
    await elsewhere.getByLabel('Code').fill(i ? code : code.toUpperCase().replace('-', ' '));
    await elsewhere.click('button[type=submit]');
    await expect(elsewhere.locator('.side')).toBeAttached();
    if (i < 6) await elsewhere.getByRole('button', { name: 'Sign out' }).click();
  }
  await expect(elsewhere.locator('.codes-left')).toContainText('3 printed codes left');

  // The first browser ends the second one.
  await page.reload();
  const mine = page.locator('main .table tbody tr').filter({ hasNotText: 'This device' }).first();
  await mine.getByRole('button', { name: 'End' }).click();
  await press(page, 'End');
  await said(page, 'Device signed out');
  await elsewhere.goto('/#/trips');
  await elsewhere.reload();
  await expect(elsewhere.locator('[name=login]')).toBeVisible();

  await page.getByRole('button', { name: 'Turn off' }).click();
  await field(page, 'Your password').fill('demo-pass-123');
  await press(page, 'Turn off');
  await said(page, 'Two-step sign in is off');
  await expect(page.locator('main')).toContainText('needs only a password');
});

test('two-step sign in can be required, and the owner can clear a lost phone', async ({ page, browser }) => {
  await signIn(page);
  await open(page, 'settings/company');
  await page.getByLabel('Insurance phone').fill('9000000500');
  await page.getByRole('button', { name: 'Save settings' }).click();
  await said(page, 'Settings saved');
  const accounts = await other(browser, 'accounts@demo.local');
  await api(page, '/settings', 'PUT', { ...(await api(page, '/settings')), require_two_step: true });
  await accounts.goto('/#/payments'); // already open when the rule changed
  await expect(accounts.getByRole('heading', { name: 'Set up two-step sign in' })).toBeVisible();
  const secret = (await accounts.locator('.secret code').innerText()).replace(/\s/g, '');
  await accounts.getByLabel('six numbers').fill(codeAt(secret, stepNow()));
  await accounts.getByLabel('Your password').fill('demo-pass-123');
  await accounts.getByRole('button', { name: 'Turn on' }).click();
  await accounts.getByRole('button', { name: 'I have kept the codes' }).click();
  await expect(accounts.locator('.side')).toBeAttached();

  // The owner is held to it as well, then clears a colleague and lifts the rule.
  await page.reload();
  const own = (await page.locator('.secret code').innerText()).replace(/\s/g, '');
  await page.getByLabel('six numbers').fill(codeAt(own, stepNow()));
  await page.getByLabel('Your password').fill('demo-pass-123');
  await page.getByRole('button', { name: 'Turn on' }).click();
  await page.getByRole('button', { name: 'I have kept the codes' }).click();
  await open(page, 'settings/security');
  await page.locator('tr').filter({ hasText: 'Demo Accounts' }).getByRole('button', { name: 'Phone lost' }).click();
  await press(page, 'Turn it off');
  await said(page, 'off for Demo Accounts');
  await page.getByRole('button', { name: 'Stop requiring it' }).click();
  await press(page, 'Stop requiring it');
  await said(page, 'optional again');
  expect((await api(page, '/settings')).insurance_phone).toBe('9000000500');
  await api(page, '/auth/two-step/stop', 'POST', { password: 'demo-pass-123' });
});

test('a driver’s expense waits without signal, reaches the office once, and the answer comes back', async ({ page, context, browser }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await signIn(page, '9000000999');
  await page.getByRole('link', { name: 'Expense' }).click();
  await expect(page.getByText('किस चीज़ का खर्चा?')).toBeVisible();
  await page.getByRole('button', { name: 'English' }).click();
  await fits(page);
  await context.setOffline(true);
  const send = async (kind, amount, more = {}) => {
    await page.locator(`.pic-btn input[value=${kind}]`).check();
    await page.getByLabel('How many rupees?').fill(String(amount));
    if (more.litres) await page.getByLabel('How many litres?').fill(String(more.litres));
    if (more.photo) { await page.locator('.photo-field input').setInputFiles(picture); await expect(page.locator('.photo-field img')).toBeVisible(); }
    await page.getByRole('button', { name: 'Send expense' }).click();
  };
  await send('diesel', 9771, { litres: 100, photo: true });
  await expect(page.locator('.claims')).toContainText('Not sent yet');
  await send('police', 777);
  await expect(page.locator('.claims li').filter({ hasText: 'Not sent yet' })).toHaveCount(2);
  let lost = 0; // the first one arrives, but its answer does not, so the phone sends it again
  await page.route('**/claim', async (route) => { if (lost) { await route.continue(); return; } lost += 1; await route.fetch(); await route.abort(); });
  await context.setOffline(false);
  await expect.poll(() => lost).toBe(1);
  await page.waitForTimeout(500);
  await page.evaluate(() => window.dispatchEvent(new Event('online')));
  await expect(page.locator('.claims')).not.toContainText('Not sent yet', { timeout: 40000 });
  await expect(page.locator('.claims li').filter({ hasText: '₹9,771' })).toContainText('Office is checking');

  const office = await other(browser, 'owner@demo.local');
  const list = (await api(office, '/claims?status=waiting')).filter((c) => [9771, 777].includes(Number(c.amount)));
  expect(list.length).toBe(2);
  const diesel = list.find((c) => c.kind === 'diesel');
  expect([Number(diesel.litres), diesel.photos.length]).toEqual([100, 1]);
  const litres = Number((await api(office, `/trips/${diesel.trip_id}`)).diesel_litres);
  await open(office, 'claims');
  const row = office.locator('main').getByText('₹9,771').first();
  await expect(row).toBeVisible();
  await api(office, `/claims/${diesel.id}/accept`, 'POST', {});
  await api(office, `/claims/${list.find((c) => c.kind === 'police').id}/refuse`, 'POST', { reason: 'No receipt' });
  expect(Number((await api(office, `/trips/${diesel.trip_id}`)).diesel_litres)).toBe(litres + 100);
  await page.reload();
  await expect(page.locator('.claims li').filter({ hasText: '₹9,771' })).toContainText('Accepted');
  await expect(page.locator('.claims li').filter({ hasText: '₹777' })).toContainText('No receipt');
});

test('the truck check: bad brakes hold the truck until the office answers', async ({ page, browser }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const office = await other(browser, 'owner@demo.local');
  const trip = await plannedTrip(office);
  await signIn(page, '9000000999');
  await page.getByRole('link', { name: 'जाँच शुरू करें' }).click();
  await page.getByRole('button', { name: 'ब्रेक' }).click();
  await expect(page.getByRole('button', { name: 'ब्रेक' })).toHaveAttribute('aria-pressed', 'true');
  await page.locator('.photo-field input').setInputFiles(picture);
  await fits(page);
  await page.getByRole('button', { name: '1 खराबी ऑफिस को बताएँ' }).click();
  await expect(page.getByText('ब्रेक: ऑफिस देख रहा है')).toBeVisible();
  await page.getByRole('button', { name: 'मैं खदान पहुँच गया' }).click();
  await expect(page.locator('.notice-red')).toContainText('ब्रेक खराब बताया गया है');
  const report = (await api(office, `/checks?vehicleId=${trip.vehicle_id}`)).find((c) => c.trip_id === trip.id);
  expect([report.faults, report.status, report.photos.length]).toEqual([['brakes'], 'open', 1]);
  await api(office, `/checks/${report.id}/answer`, 'POST', { answer: 'Brakes adjusted' });
  await page.locator('.notice-red').getByRole('button').click();
  await page.getByRole('button', { name: 'मैं खदान पहुँच गया' }).click();
  await expect(page.getByText('लोडिंग चल रही है')).toBeVisible();
  await api(office, `/trips/${trip.id}/status`, 'POST', { status: 'cancelled' });
});

test('the accident page works with no signal, and signed out', async ({ page, context }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await signIn(page, '9000000999');
  await context.setOffline(true);
  await page.getByRole('link', { name: 'दुर्घटना' }).click();
  for (const no of ['108', '112', '9000000000', '9000000500']) await expect(page.locator(`a[href="tel:${no}"]`)).toBeVisible();
  await expect(page.locator('.accident > li')).toHaveCount(4);
  await page.locator('.accident input[type=file]').setInputFiles(picture);
  await expect(page.getByText('saved to the trip')).toBeVisible();
  await fits(page);
  await context.setOffline(false);
  await page.goto('/#/');
  await expect(page.locator('.notice-blue').filter({ hasText: 'भेजना बाकी' })).toHaveCount(0, { timeout: 40000 });
  await page.getByRole('button', { name: 'बाहर निकलें' }).click();
  await page.getByRole('button', { name: 'Accident' }).click();
  await expect(page.locator('a[href="tel:9000000000"]')).toBeVisible();
});

test('the side menu fits a small laptop, remembers what was open, and works from the keyboard', async ({ page }) => {
  await page.setViewportSize({ width: 1366, height: 768 });
  await signIn(page);
  const group = (name) => page.locator('.side').getByRole('button', { name, exact: true });
  await expect(group('Fleet')).toHaveAttribute('aria-expanded', 'false');
  for (const path of ['', 'trucks', 'invoices', 'salaries', 'statistics', 'settings']) {
    await open(page, path);
    await expect(page.locator('.side a[aria-current]')).toBeInViewport();
    expect(await page.locator('.side').evaluate((n) => n.scrollHeight - n.clientHeight), `${path}: the menu needs scrolling`).toBeLessThanOrEqual(1);
  }
  await group('Money in').focus();
  await page.keyboard.press('Enter');
  await expect(page.locator('.side').getByRole('link', { name: 'Follow-up' })).toBeVisible();
  await page.reload();
  await expect(group('Money in')).toHaveAttribute('aria-expanded', 'true');
  await page.locator('.side').getByRole('link', { name: 'Payments', exact: true }).click();
  await page.waitForTimeout(400);
  const gap = await page.locator('.side nav').evaluate((n) => { const a = n.querySelector('a[aria-current]'); return Math.abs(parseFloat(n.style.getPropertyValue('--y')) - a.offsetTop); });
  expect(gap).toBeLessThan(1);
});

test('tomorrow’s plan: put a truck on an order, save, and the driver list for the mine shows it', async ({ page }) => {
  await signIn(page);
  await open(page, 'plan');
  const truck = page.locator('.plan-truck[role=checkbox]').first();
  const no = (await truck.getAttribute('aria-label')).split(',')[0];
  await truck.click();
  await expect(truck).toHaveAttribute('aria-checked', 'true');
  const order = page.locator('.plan-order').last();
  await order.getByRole('button', { name: 'Put 1 truck here' }).click();
  const driver = page.getByLabel(`Driver for ${no}`);
  if (!(await driver.inputValue())) await driver.selectOption({ index: 1 });
  const name = (await driver.locator('option:checked').innerText()).replace(/ \(.*/, '');
  await page.reload(); // an unsaved plan survives
  await expect(driver).toBeVisible();
  await page.getByRole('button', { name: 'Plan 1 trip' }).click();
  await said(page, '1 trip planned');
  const line = page.locator('.plan-paper tr').filter({ hasText: no });
  await expect(line).toContainText(name);
});

test('the month’s salaries: a loan is cut, the sum adds up, and the driver sees how', async ({ page, browser }) => {
  await signIn(page);
  const driver = await driverOf(page);
  const month = (await api(page, '/board')).date.slice(0, 7);
  const row = (await api(page, `/salaries/${month}`)).open.find((r) => r.driver_id === driver);
  await api(page, '/salaries/loans', 'POST', { driver_id: driver, given_on: `${month}-01`, amount: 9000, monthly_cut: 1500 });
  const start = (await api(page, `/salaries/${month}`)).open.find((r) => r.driver_id === driver);
  const net = Number(row.salary) - start.leave_cut + 750 - start.loan_cut - Number(row.paid_before);
  await open(page, `salaries/${month}`);
  await page.getByLabel(`Extra for ${row.name}`, { exact: true }).fill('750');
  await expect(page.getByLabel(`Pay ${row.name}`)).toBeDisabled();
  await page.getByLabel(`Reason for the extra for ${row.name}`).fill('Diwali');
  await page.getByLabel(`Pay ${row.name}`).check();
  await page.getByRole('button', { name: 'Pay ticked' }).click();
  await press(page, 'Record as paid');
  await said(page, '1 paid');
  const paid = (await api(page, `/salaries/${month}`)).paid.find((r) => r.driver_id === driver);
  expect(Number(paid.net)).toBe(net);
  const phone = await other(browser, '9000000999');
  await phone.getByRole('link', { name: 'Salary' }).click();
  const slip = phone.locator('.slip').first();
  await expect(slip.locator('.total')).toContainText(net.toLocaleString('en-IN'));
  await expect(slip).toContainText('Diwali');
});

test('a bill is corrected with a credit note and the party owes less', async ({ page }) => {
  await signIn(page);
  const bill = (await api(page, '/invoices')).find((i) => Number(i.balance) > 5000 && i.status !== 'cancelled');
  await open(page, `invoices/${bill.id}`);
  await page.getByText('More', { exact: true }).click();
  await page.getByRole('button', { name: 'Correct this bill' }).click();
  await field(page, 'Take off, before GST').fill('1000');
  await field(page, 'Reason').fill('Shortage agreed after billing');
  await press(page, 'Make the note');
  await said(page, 'made');
  const after = await api(page, `/invoices/${bill.id}`);
  const note = after.notes_made.at(-1);
  expect(Number(note.taxable_amount)).toBe(1000);
  expect(Number(after.total_amount)).toBe(Number(bill.total_amount)); // the bill itself never changes
  expect(Number(after.balance)).toBeCloseTo(Number(bill.balance) - Number(note.total_amount), 2);
  await open(page, `invoices/${bill.id}/notes/${note.id}`);
  await expect(page.locator('.paper')).toContainText(note.note_no);
});

test('a tyre goes from the store to a wheel and back, and its kilometres are counted', async ({ page }) => {
  await signIn(page);
  await open(page, 'tyres');
  await page.getByRole('button', { name: 'Add tyres' }).click();
  await field(page, 'Serial numbers').fill('SCREEN-1\nSCREEN-2');
  await field(page, 'Brand').fill('Test Brand');
  await press(page, 'Add tyres');
  await said(page, '2 tyres added');
  const { tyres } = await api(page, '/tyres');
  const busy = new Set(tyres.map((t) => t.vehicle_id));
  const truck = (await api(page, '/vehicles')).find((v) => v.ownership === 'own' && !busy.has(v.id));
  const meter = ((await api(page, '/service')).trucks.find((t) => t.id === truck.id)?.km_now || 100000) + 10;
  await open(page, `tyres/truck/${truck.id}`);
  await page.getByRole('button', { name: /^Axle 1 left:/ }).click();
  await page.getByRole('button', { name: 'Fit one from the store' }).click();
  await dialog(page).getByRole('button', { name: 'SCREEN-1' }).click();
  await field(page, 'Meter reading').fill(String(meter));
  await press(page, 'Save');
  await said(page, 'fitted');
  await expect(page.getByRole('button', { name: /^Axle 1 left: SCREEN-1/ })).toBeVisible();
  const mine = async () => (await api(page, '/tyres')).tyres.find((t) => t.serial_no === 'SCREEN-1');
  expect((await mine()).position).toBe('1L');
  await page.getByRole('button', { name: 'Take off' }).click();
  await field(page, 'Meter reading').fill(String(meter + 250));
  await press(page, 'Save');
  await said(page, 'moved to the store');
  expect([(await mine()).place, Number((await mine()).ran)]).toEqual(['store', 250]);
});
