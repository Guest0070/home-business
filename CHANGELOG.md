# Changes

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
