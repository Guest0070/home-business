# Coal TMS

Runs a coal transport business from one place: trucks, drivers, trips, delivery orders, challans, repairs, invoices, payments and bank accounts. One server, one PostgreSQL database, and any browser in the office or on a phone.

## What it does

| Area | What you get |
|---|---|
| Today | Where every truck is, what is stuck, what is not billed, who owes you |
| Tomorrow's plan | Orders, trucks free or due back, and their problems on one page. Put trucks on orders and plan them together |
| Trips | Planned, loading, on the road, delivered, closed. Loading and delivery slips as photos. A check of papers and licence before a truck starts. Coal shortage against what each party allows |
| Trucks | Own and hired trucks, papers with expiry warnings, challans, workshop jobs, and a day-by-day chart that shows idle days |
| Upkeep | Tyres by wheel with cost per km, service by kilometres, what drivers report about their trucks, accidents and claims |
| Drivers | Trips, leave, the cash each driver is holding, expenses from his phone to accept, monthly salary sheet, loans and slips |
| Papers to send | LR, invoice, statement and salary slip as PDF through the phone's share sheet. An invoice joined with its LRs and slips. E-way bills by the hour they end |
| Pumps, shops, FASTag | Credit accounts, diesel slips and tolls that find their own trip |
| Money to save | What is being lost, what is stuck and what looks odd, with the trips behind it |
| Money | GST invoices, part payments, TDS, account statements, hired truck owners, bank accounts, statement import, loans and EMIs, credit and debit notes, follow-up calls and promises, freight rates with a diesel rule, a rate for a new route, cash for the next four weeks |
| Reports | Profit by truck, driver, route and party, and CSV files for Tally or Zoho |
| Statistics | Changes against the period before, month-by-month charts, days each truck was out, extra diesel, how fast parties pay, time lost on the way |
| Spreadsheet | Edit many rows like Excel, with undo and history |
| Android app | Notifications, camera, and driver updates that work without signal |
| Driver phone | Drivers sign in with their phone number and see only their own trips, in Hindi or English |

Press `Ctrl K` (or **Find** on a phone) to jump to any truck, driver, LR, party or invoice.

## Start it

You need [Node.js](https://nodejs.org) 20 or newer and PostgreSQL 14 or newer.

**Ubuntu or Debian, new computer.** This installs everything and starts the app:

```bash
./scripts/linux-one-shot-hosted.sh
```

**Windows:** `.\scripts\start-hosted.ps1` (stop with `.\scripts\stop-hosted.ps1`)

**Mac or Linux:** `./scripts/start-hosted.sh` (stop with `./scripts/stop-hosted.sh`)

If PostgreSQL is not set up yet and you have Docker, run `docker compose up -d` first. It matches the address already in `backend/.env.example`. For your own PostgreSQL, put its address in `DATABASE_URL` in `backend/.env`.

The script installs what is missing, builds the screens, updates the database and prints the address. On the first run it also prints a **setup code**. Open the address, type the code and make the owner login. There is no default password.

To look around with made-up data, use a separate empty database:

```bash
cd backend
DEMO_PASSWORD=choose-one npm run db:demo
```

The script refuses to touch a database that already has trucks or trips.

## Update from the old version

1. Stop the app and take a backup of the database: `pg_dump --format=custom --file=before-update.dump "YOUR DATABASE_URL"`
2. Get the new code and run the start script. The database is updated by itself, and your data stays.
3. Sign in on the server computer. If you still use `admin@coal-tms.local` with the old default password, it only works from that computer, and you must choose a new one.
4. Open **Settings, Logins**. Old roles were carried over: `admin` is Owner, `company` is Manager, and `user` is Dispatch. Check that each person has the right one.
5. Open **Settings, Company** and ask your CA which GST choice applies to you before making the first invoice.

Trips older than three days were marked delivered, because the old app never recorded delivery. The spreadsheet lets you correct them in bulk.

## Who can do what

| | Owner | Manager | Accounts | Dispatch | View only | Driver |
|---|---|---|---|---|---|---|
| Trips | Edit | Edit | Edit | Edit | See | Own trips |
| Trucks, drivers, delivery orders | Edit | Edit | See | Edit | See | No |
| Rates, profit, bank, salary | Yes | Yes | Yes | No | No | No |
| Logins, company settings, backups | Yes | No | No | No | No | No |

The exact list is in `backend/src/config/permissions.js`. The server checks it on every request and leaves money fields out of the answer for people who may not see them.

### Two-step sign in

Everyone can turn it on in **Settings**: after the password, a code from an authenticator app. The owner can require it for owner and accounts logins. Ten printed codes help when the phone is lost. If the only owner loses both, run `npm run clear-two-step -- EMAIL` in `backend` on the server.

## Backups

The server makes one backup a day in `runtime/backups` and keeps 30. The owner can see the list and make one now in **Settings, Backups**. A backup on the same computer does not help if that computer breaks, so set up the copy outside the building:

- **Another disk or a shared folder:** put its path in `BACKUP_COPY_DIR` in `backend/.env`.
- **Cloud storage:** any S3 kind (Cloudflare R2, Backblaze B2, Amazon S3, Wasabi) with `BACKUP_S3_ENDPOINT`, `BACKUP_S3_BUCKET`, `BACKUP_S3_KEY`, `BACKUP_S3_SECRET` and `BACKUP_S3_REGION`. Open the account in the owner's name. Old copies there are not deleted by the app, so set a lifecycle rule.

The copy is encrypted before it leaves. **Settings, Backups** shows its key once you ask: write it on paper and keep it in two places, because without it nobody can open the copies. A copy that fails is shown on Today. Once a month the newest copy is fetched, opened and restored into a spare database to prove that it works. For the full test the database login needs the right to create databases (`ALTER ROLE ... CREATEDB`); without it, the copy is only opened and listed.

To bring the business back on another computer from an outside copy:

```bash
cd backend
npm run open-copy -- coal-tms-DATE.enc coal-tms-DATE.dump    # asks for the key
```

Then restore the `.dump` as below.

To restore into a new, empty database:

```bash
pg_restore --no-owner --dbname="postgres://USER:PASSWORD@localhost:5432/NEW_DATABASE" coal-tms-DATE.dump
```

Backups need `pg_dump` of the same or a newer version than the server. Set `PG_DUMP` in `backend/.env` if it is not found.

## Use it from outside the office

Do not open port 4000 on your router. Use a tunnel that gives you HTTPS, such as Cloudflare Tunnel, pointed at `http://127.0.0.1:4000`, and set `TRUST_PROXY=1` in `backend/.env`. Without that line, login limits treat all visitors as one person.

On a server that should start the app after a reboot:

```bash
npm install -g pm2
node scripts/app.mjs prepare
pm2 start ecosystem.config.cjs && pm2 save && pm2 startup
```

## Android app

The app shows this server's own screens, so it does not need an update when a screen changes. On top of the browser it adds:

- **Drivers can work without signal.** Trip updates and slip photos stay on the phone and go to the office, in order and with the right time, when the signal is back and the app is open.
- **Notifications** for new trips (drivers) and urgent alerts (office). The phone asks the server about every 15 minutes, and Android may stretch that to save battery.
- The camera, files saved to Downloads, printing, and a login that lasts 30 days.

To set it up:

1. Put `coal-tms.apk` in the `runtime` folder on the server.
2. On the phone, open `http://YOUR-SERVER:4000/app.html`, install the app, then press **Connect the app**. **Settings, Phone app** has a button that sends this page on WhatsApp.
3. Sign in with the usual login. A lost phone: end that device in **Settings**, or reset the person's password in **Settings, Logins**, and the phone is signed out at once.

An office Wi-Fi address such as `192.168.1.20` works only inside the office. Drivers need the tunnel described above, and for addresses on the internet the app accepts only https. It needs Android 7 or newer with an up-to-date Android System WebView.

To build it, install the Android SDK and run `./gradlew assembleRelease` in `android`. Without the signing key the result cannot be installed. The key belongs in `android/signing` and is never on GitHub: **keep a copy somewhere safe, because phones refuse an update signed with another key.** Raise `versionCode` in `android/app/build.gradle.kts` for every version you hand out.

## Settings

All of them are in `backend/.env`, with notes in [`backend/.env.example`](backend/.env.example). Never put `backend/.env` on GitHub. WheelsEye opens in its own portal, because live GPS needs API access from them. Google Sheets export needs your own Google client ID.

## Web demo

`demo` packs the whole app, server and PostgreSQL included, into one folder of static files with made-up data. Every visitor gets a private copy that resets on reload. Nothing in it touches your real data.

```bash
cd frontend && npm ci && cd ../backend && npm ci && cd ../demo && npm ci
npm run build    # makes demo/dist, which any static web host can serve
```

## Change the code

```bash
node scripts/app.mjs start dev    # live reload on http://127.0.0.1:5173
node scripts/app.mjs status
```

```text
backend/db/migrations   numbered database changes. Add a new file, never edit an old one
backend/db/views.sql    all calculations: profit, dues, shortage, driver cash
backend/src/modules     one file for each area of the app
backend/test            tests
frontend/src/pages      one file for each screen
frontend/src/driver     the driver phone screen
android                 the Android app, and android/e2e tests it on an emulator
frontend/src/ui.jsx     shared buttons, forms and tables
```

Things that have gone wrong before, so check them when you change something:

- **One screen test for each import.** Server tests passed while two import dialogs asked for the wrong address. `ImportDialog` posts to `base` and `base/preview`.
- **Lock before you add up.** Anything that reads trips, invoices or payments and then writes money locks them first, in this order: party, then trips, then payments.
- **Rules that protect money live in the database** (`guard_trip`, `guard_expense`), because forms, the spreadsheet, Excel and Google all write to the same tables. In a `BEFORE` trigger, computed columns such as `freight` are still empty, so leave them out of comparisons.
- **A form that saves a whole record sends back the `updated_at` it opened with**, so an old form cannot undo a newer change.
- **A trip's diesel and toll have one owner.** Slips and FASTag lines reach a trip only through `services/tripCosts.js`. A cost with no trip shows up in the view `other_costs`; every report adds that view.
- **Motion lives in `frontend/src/motion.jsx` and the last block of `styles.css`.** It shows what changed, takes under half a second (the road truck a little over one), and stays inside the `prefers-reduced-motion` block. Entrances use `backwards`, never `both`, or open menus end up behind the next panel.
- **Trips keep their own copy of what a truck or D.O. was that day** (`hired_owner`, mine, party). Never read it from today's truck or D.O.
- **A credit or debit note never changes its invoice.** `invoice_status.balance`, `party_ledger` and the statement all take notes into account, so read the balance from there.
- **A driver's expense counts only when accepted,** and then it is inside the trip's costs. `driver_cash` takes it out of the trip again and counts it for the man who paid, once.
- **A paid salary month does not change.** Corrections go into the next month; only the owner can reopen a driver's latest one.
- **Whether a truck may start is decided in `services/readiness.js`.** Every way of starting a trip goes through `assertCanMove`.
- **A tyre is in one place at a time,** and every move goes through `modules/upkeep.js` with a meter reading.
- **Round money with `toPaisa`,** never with plain `Math.round`.

The tests make and delete their own databases, so the user in the address needs the right to create databases. Use a local PostgreSQL, never the real one:

```bash
cd backend
TEST_DATABASE_URL=postgres://USER:PASSWORD@localhost:5432/postgres npm test

# Screens. Needs an EMPTY database you can throw away, and a built frontend.
cd ../frontend && npm run build && cd ../e2e && npm ci && npx playwright install chromium
E2E_DATABASE_URL=postgres://USER:PASSWORD@localhost:5432/EMPTY_DB npm test
```
