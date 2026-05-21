# Coal TMS Product Architecture

## Product Direction

Coal TMS should operate as a dual-mode transport operating system:

1. Modern Dashboard Mode for owners, managers, and dispatch leads.
2. Spreadsheet Mode for power users doing daily operations at speed.

PostgreSQL remains the source of truth. Excel and Google Sheets are interface, import, export, collaboration, and automation layers only.

## Current Implementation Slice

The first slice adds a production foundation without replacing stable modules:

- `Dashboard` remains the main executive view.
- `Spreadsheet Mode` is added as a separate workspace.
- Workspace APIs serve paginated, searchable, sortable operational tables.
- Inline edits are written back to PostgreSQL through a whitelist.
- Every inline cell edit is recorded in `workspace_edit_audit`.
- Saved operational views are stored in `workspace_saved_views`.
- Google Sheets sync jobs and automation rule tables are scaffolded as real database concepts, not fake integrations.

## Spreadsheet Workspace

Initial sheets:

- Trips / LR Sheet
- Diesel / Toll / Expenses
- Delivery Orders
- Vehicle Master
- Driver Master
- Driver Salary Sheet
- Party Ledger / Payments
- Bank Transactions
- Compliance Register

Core behaviors:

- Server-side pagination for large data.
- Server-side search and sort.
- Quick operational filters.
- Inline editable cells.
- Tab, Enter, arrow key navigation.
- Multi-cell paste from Excel.
- Undo for recent edits.
- CSV export of the current view.
- Row-level edit history.
- Pinned operational columns.
- Conditional formatting for profit, expiry, diesel flags, dispatch status, and tracker state.

## Backend API Design

Primary workspace routes:

- `GET /api/workspace/tables`
- `GET /api/workspace/insights`
- `GET /api/workspace/:tableKey`
- `PATCH /api/workspace/:tableKey/:id`
- `GET /api/workspace/:tableKey/export.csv`
- `GET /api/workspace/:tableKey/:id/history`
- `GET /api/workspace/:tableKey/views`
- `POST /api/workspace/:tableKey/views`
- `DELETE /api/workspace/:tableKey/views/:viewId`

Google and automation readiness routes:

- `GET /api/workspace/sheets/status`
- `POST /api/workspace/sheets/jobs`
- `GET /api/workspace/automation/blueprint`

## Google Sheets Strategy

Google Sheets must be treated as a collaboration layer, not a database.

Implementation path:

1. Add Google OAuth credentials through environment variables.
2. Store encrypted refresh-token references per user or organization.
3. Allow table/view export jobs to create branch-wise sheets.
4. Add batched writes with retry logs in `google_sheet_sync_logs`.
5. Add conflict rules before enabling any two-way sync.

Two-way sync should be limited to low-risk workflows such as driver attendance, simple dispatch updates, or accountant comments. Trips, payments, and compliance should stay controlled by PostgreSQL-first workflows.

## Automation Engine Strategy

The automation engine should start simple:

Triggers:

- `trip.created`
- `trip.delayed`
- `vehicle.dispatch_blocked`
- `payment.overdue`
- `diesel.abnormal`
- `document.expiring`
- `driver.absent`
- `gps.offline`

Actions:

- Notify manager
- Create task
- Export to Google Sheets
- Send email
- Send webhook
- Generate report

WhatsApp and SMS should be added only with real provider credentials and message templates.

## AI-Ready Intelligence

AI should summarize and explain operational data, not invent data.

High-value AI use cases:

- Explain diesel cost spikes.
- Summarize delayed trips.
- Identify underused vehicles.
- Rank risky customers by payment aging.
- Suggest dispatch focus based on D.O. urgency and compliance.
- Produce daily owner summaries.

The data shape required for this is now stronger because workspace edits, exceptions, and saved views are structured.

## Performance Plan

Near-term:

- Keep dashboard queries aggregated.
- Keep workspace row loading paginated.
- Add indexes for search-heavy fields as real data grows.
- Avoid pulling huge tables into the browser.

Later:

- Cursor pagination for very large ledgers.
- Background export workers.
- Query-level caching for dashboard metrics.
- Optional Redis only when a real bottleneck appears.

## Mobile Plan

Mobile should prioritize action, not desktop table parity.

Best mobile workflows:

- Report halt.
- Mark loading/unloading status.
- Quick vehicle compliance check.
- Driver attendance/status.
- Upload ePOD/photo.
- View assigned trip and route.
- Receive manager alerts.

Spreadsheet mode remains usable on mobile, but drivers should get focused task screens.

## Security Plan

Required controls:

- Keep JWT auth and role checks.
- Add branch-level restrictions before multi-branch rollout.
- Make exports permission-aware.
- Store Google tokens encrypted.
- Audit every sensitive inline edit.
- Keep whitelist-based spreadsheet updates.
- Add backup scripts for PostgreSQL before scheduled syncs/imports.

## Implementation Order

1. Harden spreadsheet mode with validation, column visibility, and bulk actions.
2. Add branch model and branch-aware filtering.
3. Add invoice and GST report builder.
4. Add real Google OAuth and export jobs.
5. Add automation rule builder UI.
6. Add notification center.
7. Add mobile driver workflows.
8. Add AI insight summaries on top of real reports.
9. Add background workers only when exports or sync jobs need them.

