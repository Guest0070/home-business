# Changes

## 2.2.0 (24 December 2026)

**Motion**
- A trip's stages are a road. The truck drives to the new stage when the trip moves on, and stands still when it is stopped.
- On Today, a truck glides from one lane to the next when its status changes. Figures roll to their new value from the one you saw last.
- Charts grow in, menus and tabs slide their marker, forms rise from the bottom on a phone, and the dark screen spreads from the button.
- A driver who marks a load as unloaded gets a full-screen tick.
- Two tippers drive past on the sign-in screen.
- People who switched animations off on their phone or computer see none of this, and nothing moves on paper.

## 2.1.0 (24 December 2026)

**New**
- **Lorry receipt.** Every trip prints an LR in three copies: consignee, driver, office. It has the details GST asks a transporter for, and no rates.
- **E-way bill.** Number and last valid day on each trip. You are warned the day before it ends and on the day itself, and the driver sees it on his phone.
- **Pumps and shops.** Accounts for everyone who gives you credit. A diesel slip fills the trip it belongs to; diesel already typed on the trip is not counted twice. Paste a pump's whole monthly bill at once, print the account, record payments. Workshop jobs can go on a shop's account.
- **FASTag tolls.** Load the bank's statement as Excel or CSV. Each toll goes to the trip the truck was on at that hour. A toll typed by hand is kept. A file can be taken back.
- **Money to save.** One page with extra diesel, coal that did not arrive, trips at a loss, challans, idle trucks, late and unmade invoices, missing slips, cash with drivers, tolls with no trip, and tolls charged twice.
- The first invoice number of the year can be set, to go on from an old invoice book.

**Changed**
- A form closed by accident (Back, reload, login ran out) opens again with what you typed. Kept in that tab for a day, dropped when you leave on purpose or sign out. Passwords are never kept.
- Reports and Statistics count a trip once it has left the mine. Planned and loading trips no longer add freight.
- Payments from before the update are marked "from the old books" and do not pay new invoices by themselves. Payments has a button to use one after all.
- Reports take off tolls and shop bills that belong to no trip.

**For developers**
- `e2e/` clicks through the real app in a browser: every screen on desktop and phone, and the paths where data could be lost. GitHub runs it on every push.

## 2.0.1 (24 December 2026)

A bug hunt over the whole app. Every server fix has a test in `backend/test/hardening.test.js`.

**Crashes**
- PostgreSQL restarting in the middle of a save no longer ends the server.
- Android: the app no longer closes when the phone runs out of memory for the page.

**Lost or wrong data**
- Loading a bank statement or a shortage sheet from the screen works. The dialog asked for an address the server did not have.
- Two people editing one trip: the second is told, instead of undoing the first.
- A double click, or Save pressed again after a lost answer, no longer makes a second payment or trip.
- The weight a driver sends after the office has moved the trip is kept.
- Delivery from the office is saved with the time of delivery, not the time of loading.
- A driver's updates are never sent under someone else's login, and refused ones stay on his screen.
- The spreadsheet saves to the row you typed in, even if the list was sorted meanwhile.
- `1500/-`, `4-50` or half a date in a form is pointed out instead of saved as blank.
- Leave booked for later waits for its day. Older leave is counted once.
- Changing a delivery order no longer moves the freight of trips already made on it.

**Money**
- A payment typed in after its statement line was imported is counted once in the bank book.
- A billed trip cannot step back to loading, or change its date, LR, truck or mine, until the invoice is cancelled.
- Weight edits, cancellations and payments at the same moment as an invoice can no longer make them disagree.
- Half a paisa of GST rounds up.
- Unpaid invoices and unbilled loads are never cut off a long list.
- What is owed for a hired truck, and cash with a driver, stay as they were when the truck is sold or the driver changed.
- A corrected shortage sheet corrects the deduction.
- Dispatch can no longer change the bank book through advances, challans or workshop bills.

**Also**
- Password guessing: each person has one limit, however the phone number is typed.
- The slip of a closed trip can be marked as received.
- Before a database update the server makes a backup.
- Old, locked or damaged Excel files are explained.

## 2.0.0

The rebuild: trips from planning to closing, GST invoices, driver phone screen, Android app, statistics, web demo.
