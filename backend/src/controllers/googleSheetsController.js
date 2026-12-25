import crypto from 'node:crypto';
import { query, withTransaction } from '../config/db.js';
import {
  assertCellIsFree,
  getTableConfig,
  normalizeWorkspaceValue,
  publicConfig
} from './workspaceController.js';
import { ApiError } from '../utils/apiError.js';

const GOOGLE_AUTH_URL = 'https://accounts.google.com/o/oauth2/v2/auth';
const GOOGLE_TOKEN_URL = 'https://oauth2.googleapis.com/token';
const GOOGLE_SHEETS_URL = 'https://sheets.googleapis.com/v4/spreadsheets';
const GOOGLE_DRIVE_URL = 'https://www.googleapis.com/drive/v3';
const GOOGLE_SCRIPT_URL = 'https://script.googleapis.com/v1';

const metadataColumns = [
  '__tms_id',
  '__tms_sync_status',
  '__tms_row_version',
  '__tms_checksum',
  '__tms_last_updated',
  '__tms_last_synced',
  '__tms_conflict'
];

const sheetScopes = [
  'openid',
  'email',
  'profile',
  'https://www.googleapis.com/auth/spreadsheets',
  'https://www.googleapis.com/auth/drive.file',
  'https://www.googleapis.com/auth/script.projects'
];

const createEnabledTables = new Set(['vehicles', 'drivers']);

function isConfigured() {
  return Boolean(process.env.GOOGLE_CLIENT_ID && process.env.GOOGLE_CLIENT_SECRET && process.env.GOOGLE_REDIRECT_URI);
}

function encryptionKey() {
  const secret = process.env.GOOGLE_TOKEN_ENCRYPTION_KEY || process.env.JWT_SECRET || 'dev-google-token-key';
  return crypto.createHash('sha256').update(secret).digest();
}

function encryptText(text) {
  if (!text) return null;
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', encryptionKey(), iv);
  const encrypted = Buffer.concat([cipher.update(String(text), 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();
  return `${iv.toString('base64')}:${tag.toString('base64')}:${encrypted.toString('base64')}`;
}

function decryptText(payload) {
  if (!payload) return null;
  const [ivText, tagText, encryptedText] = String(payload).split(':');
  const decipher = crypto.createDecipheriv('aes-256-gcm', encryptionKey(), Buffer.from(ivText, 'base64'));
  decipher.setAuthTag(Buffer.from(tagText, 'base64'));
  return Buffer.concat([
    decipher.update(Buffer.from(encryptedText, 'base64')),
    decipher.final()
  ]).toString('utf8');
}

function nowIso() {
  return new Date().toISOString();
}

function rowVersion(row) {
  return String(row.updated_at || row.created_at || '');
}

function visibleColumns(config) {
  return config.columns.filter((column) => !String(column.key).startsWith('__'));
}

function editableColumns(config) {
  const editable = config.editable || {};
  return visibleColumns(config).filter((column) => editable[column.key]);
}

/** One spelling per value, so 30.000 in the database and 30 in the sheet count as equal. */
function canonical(config, row) {
  const out = {};
  for (const [field, rule] of Object.entries(config.editable || {})) {
    const value = row[field] ?? null;
    try {
      out[field] = normalizeWorkspaceValue(rule, value);
    } catch {
      out[field] = value;
    }
  }
  return out;
}

function checksumForRow(config, row) {
  return crypto.createHash('sha256').update(JSON.stringify(canonical(config, row))).digest('hex');
}

function sheetTitleFor(config) {
  return config.label.replace(/[\\/?*[\]:]/g, ' ').slice(0, 90) || 'Data';
}

function sheetNameLiteral(title) {
  return `'${String(title).replaceAll("'", "''")}'`;
}

function makeSpreadsheetUrl(spreadsheetId) {
  return `https://docs.google.com/spreadsheets/d/${spreadsheetId}/edit`;
}

function formatSheetValue(value) {
  if (value === null || value === undefined) return '';
  if (value instanceof Date) return value.toISOString();
  return String(value);
}

function rowToSheetValues(config, row) {
  const checksum = checksumForRow(config, row);
  const version = rowVersion(row);
  return [
    ...visibleColumns(config).map((column) => (
      ['number', 'money'].includes(column.type) && row[column.key] !== null && row[column.key] !== undefined && row[column.key] !== '' ? Number(row[column.key]) : formatSheetValue(row[column.key])
    )),
    row.id,
    'synced',
    version,
    checksum,
    version,
    nowIso(),
    ''
  ];
}

function dashboardUrl(req) {
  const origin = req.get('origin') || process.env.CLIENT_ORIGIN?.split(',')[0] || `${req.protocol}://${req.get('host')}`;
  return origin;
}

function appsScriptSource(syncWebhookUrl = '', dashboard = '') {
  return `function onOpen() {
  SpreadsheetApp.getUi()
    .createMenu('TMS Actions')
    .addItem('Validate Data', 'validateTmsData')
    .addItem('Sync Now', 'syncNow')
    .addSeparator()
    .addItem('Open Dashboard', 'openDashboard')
    .addItem('Export PDF', 'exportPdf')
    .addToUi();
}

function validateTmsData() {
  SpreadsheetApp.getActive().toast('Use the TMS web app Sync Preview for full row-level validation.', 'Coal TMS', 8);
}

function syncNow() {
  var webhook = '${syncWebhookUrl}';
  if (!webhook) {
    SpreadsheetApp.getActive().toast('Open Coal TMS and click Update From Sheets.', 'Coal TMS', 8);
    return;
  }
  UrlFetchApp.fetch(webhook, { method: 'post', muteHttpExceptions: true });
  SpreadsheetApp.getActive().toast('Sync request sent to Coal TMS.', 'Coal TMS', 8);
}

function openDashboard() {
  var html = HtmlService.createHtmlOutput('<script>window.open("${dashboard}", "_blank");google.script.host.close();</script>');
  SpreadsheetApp.getUi().showModalDialog(html, 'Open Coal TMS');
}

function exportPdf() {
  SpreadsheetApp.getActive().toast('Use File > Download > PDF or the TMS print reports for controlled PDFs.', 'Coal TMS', 8);
}`;
}

async function googleRequest(accessToken, url, options = {}) {
  const response = await fetch(url, {
    ...options,
    headers: {
      Authorization: `Bearer ${accessToken}`,
      'Content-Type': 'application/json',
      ...(options.headers || {})
    }
  });
  const text = await response.text();
  const data = text ? JSON.parse(text) : null;
  if (!response.ok) {
    throw new ApiError(response.status, data?.error?.message || data?.error_description || 'Google API request failed', data);
  }
  return data;
}

async function exchangeCodeForTokens(code) {
  const response = await fetch(GOOGLE_TOKEN_URL, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      code,
      client_id: process.env.GOOGLE_CLIENT_ID,
      client_secret: process.env.GOOGLE_CLIENT_SECRET,
      redirect_uri: process.env.GOOGLE_REDIRECT_URI,
      grant_type: 'authorization_code'
    })
  });
  const data = await response.json();
  if (!response.ok) throw new ApiError(400, data.error_description || 'Google OAuth exchange failed', data);
  return data;
}

async function refreshAccessToken(tokenRow) {
  const refreshToken = decryptText(tokenRow.refresh_token_encrypted);
  if (!refreshToken) throw new ApiError(409, 'Google refresh token is missing. Reconnect Google Sheets.');

  const response = await fetch(GOOGLE_TOKEN_URL, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      client_id: process.env.GOOGLE_CLIENT_ID,
      client_secret: process.env.GOOGLE_CLIENT_SECRET,
      refresh_token: refreshToken,
      grant_type: 'refresh_token'
    })
  });
  const data = await response.json();
  if (!response.ok) throw new ApiError(409, data.error_description || 'Google token refresh failed', data);

  const expiresAt = data.expires_in
    ? new Date(Date.now() + Number(data.expires_in) * 1000)
    : null;
  await query(
    `UPDATE google_oauth_tokens
     SET access_token_encrypted = $1,
      scope = COALESCE($2, scope),
      token_type = COALESCE($3, token_type),
      expires_at = $4,
      updated_at = NOW()
     WHERE id = $5`,
    [
      encryptText(data.access_token),
      data.scope || null,
      data.token_type || null,
      expiresAt,
      tokenRow.id
    ]
  );
  return data.access_token;
}

async function accessTokenForUser(userId) {
  if (!isConfigured()) throw new ApiError(400, 'Google OAuth is not configured on this server.');
  const result = await query('SELECT * FROM google_oauth_tokens WHERE user_id = $1', [userId]);
  const tokenRow = result.rows[0];
  if (!tokenRow) throw new ApiError(409, 'Google Sheets is not connected for this user.');

  const expiresAt = tokenRow.expires_at ? new Date(tokenRow.expires_at).getTime() : 0;
  if (expiresAt && expiresAt > Date.now() + 60_000) {
    const accessToken = decryptText(tokenRow.access_token_encrypted);
    if (accessToken) return accessToken;
  }
  return refreshAccessToken(tokenRow);
}

async function getGoogleProfile(accessToken) {
  try {
    return await googleRequest(accessToken, 'https://www.googleapis.com/oauth2/v2/userinfo', { method: 'GET' });
  } catch {
    return null;
  }
}

async function saveTokens(userId, tokenData) {
  const expiresAt = tokenData.expires_in
    ? new Date(Date.now() + Number(tokenData.expires_in) * 1000)
    : null;
  const profile = tokenData.access_token ? await getGoogleProfile(tokenData.access_token) : null;
  const previous = await query('SELECT refresh_token_encrypted FROM google_oauth_tokens WHERE user_id = $1', [userId]);
  const refreshEncrypted = tokenData.refresh_token
    ? encryptText(tokenData.refresh_token)
    : previous.rows[0]?.refresh_token_encrypted || null;

  await query(
    `INSERT INTO google_oauth_tokens (
      user_id, google_email, access_token_encrypted, refresh_token_encrypted, scope, token_type, expires_at
     )
     VALUES ($1,$2,$3,$4,$5,$6,$7)
     ON CONFLICT (user_id) DO UPDATE
     SET google_email = EXCLUDED.google_email,
      access_token_encrypted = EXCLUDED.access_token_encrypted,
      refresh_token_encrypted = COALESCE(EXCLUDED.refresh_token_encrypted, google_oauth_tokens.refresh_token_encrypted),
      scope = EXCLUDED.scope,
      token_type = EXCLUDED.token_type,
      expires_at = EXCLUDED.expires_at,
      updated_at = NOW()`,
    [
      userId,
      profile?.email || null,
      encryptText(tokenData.access_token),
      refreshEncrypted,
      tokenData.scope || null,
      tokenData.token_type || null,
      expiresAt
    ]
  );
}

async function fetchRowsForSheet(config, viewConfig = {}) {
  const values = [];
  const result = await query(
    `WITH source AS (${config.sourceSql})
     SELECT *
     FROM source
     ORDER BY ${config.defaultSort}
     LIMIT 5000`,
    values
  );
  return result.rows;
}

async function applySheetFormatting(accessToken, spreadsheetId, sheetId, config, rowCount) {
  const columns = visibleColumns(config);
  const totalColumns = columns.length + metadataColumns.length;
  const metadataStart = columns.length;
  const requests = [
    {
      updateSheetProperties: {
        properties: {
          sheetId,
          gridProperties: { frozenRowCount: 1, frozenColumnCount: Math.min(2, columns.length) }
        },
        fields: 'gridProperties.frozenRowCount,gridProperties.frozenColumnCount'
      }
    },
    {
      repeatCell: {
        range: { sheetId, startRowIndex: 0, endRowIndex: 1 },
        cell: {
          userEnteredFormat: {
            backgroundColor: { red: 0.07, green: 0.1, blue: 0.16 },
            textFormat: { foregroundColor: { red: 1, green: 1, blue: 1 }, bold: true },
            horizontalAlignment: 'CENTER'
          }
        },
        fields: 'userEnteredFormat(backgroundColor,textFormat,horizontalAlignment)'
      }
    },
    {
      setBasicFilter: {
        filter: {
          range: { sheetId, startRowIndex: 0, endRowIndex: Math.max(rowCount + 1, 1000), startColumnIndex: 0, endColumnIndex: totalColumns }
        }
      }
    },
    {
      updateDimensionProperties: {
        range: { sheetId, dimension: 'COLUMNS', startIndex: metadataStart, endIndex: totalColumns },
        properties: { hiddenByUser: true },
        fields: 'hiddenByUser'
      }
    },
    {
      addProtectedRange: {
        protectedRange: {
          range: { sheetId, startRowIndex: 0, endRowIndex: 1, startColumnIndex: 0, endColumnIndex: totalColumns },
          description: 'TMS header row',
          warningOnly: true
        }
      }
    }
  ];

  columns.forEach((column, index) => {
    if (column.options?.length) {
      requests.push({
        setDataValidation: {
          range: { sheetId, startRowIndex: 1, endRowIndex: 5000, startColumnIndex: index, endColumnIndex: index + 1 },
          rule: {
            condition: {
              type: 'ONE_OF_LIST',
              values: column.options.map((option) => ({ userEnteredValue: option }))
            },
            strict: true,
            showCustomUi: true
          }
        }
      });
    }
  });

  await googleRequest(accessToken, `${GOOGLE_SHEETS_URL}/${spreadsheetId}:batchUpdate`, {
    method: 'POST',
    body: JSON.stringify({ requests })
  });
}

async function installAppsScript(accessToken, spreadsheetId, dashboard) {
  try {
    const project = await googleRequest(accessToken, `${GOOGLE_SCRIPT_URL}/projects`, {
      method: 'POST',
      body: JSON.stringify({
        title: 'Coal TMS Actions',
        parentId: spreadsheetId
      })
    });
    await googleRequest(accessToken, `${GOOGLE_SCRIPT_URL}/projects/${project.scriptId}/content`, {
      method: 'PUT',
      body: JSON.stringify({
        files: [
          {
            name: 'appsscript',
            type: 'JSON',
            source: JSON.stringify({
              timeZone: 'Asia/Kolkata',
              exceptionLogging: 'STACKDRIVER',
              oauthScopes: [
                'https://www.googleapis.com/auth/spreadsheets.currentonly',
                'https://www.googleapis.com/auth/script.container.ui',
                'https://www.googleapis.com/auth/script.external_request'
              ]
            })
          },
          {
            name: 'Code',
            type: 'SERVER_JS',
            source: appsScriptSource('', dashboard)
          }
        ]
      })
    });
    return { status: 'installed', scriptId: project.scriptId };
  } catch (error) {
    return { status: 'manual_required', error: error.message };
  }
}

async function pushConnectedSheetData(client, accessToken, connected, req) {
  const config = getTableConfig(connected.table_key);
  const rows = await fetchRowsForSheet(config, connected.view_config || {});
  const headers = [...visibleColumns(config).map((column) => column.label), ...metadataColumns];
  const values = [headers, ...rows.map((row) => rowToSheetValues(config, row))];
  const range = `${sheetNameLiteral(connected.sheet_title)}!A1`;

  await googleRequest(accessToken, `${GOOGLE_SHEETS_URL}/${connected.spreadsheet_id}/values/${encodeURIComponent(range)}?valueInputOption=RAW`, {
    method: 'PUT',
    body: JSON.stringify({ values })
  });

  await applySheetFormatting(accessToken, connected.spreadsheet_id, Number(connected.sheet_id), config, rows.length);

  for (let index = 0; index < rows.length; index += 1) {
    const row = rows[index];
    await client.query(
      `INSERT INTO google_sheet_row_snapshots (
        connected_sheet_id, record_id, sheet_row_number, row_checksum, row_version, last_synced_at
       )
       VALUES ($1,$2,$3,$4,$5,NOW())
       ON CONFLICT (connected_sheet_id, record_id) DO UPDATE
       SET sheet_row_number = EXCLUDED.sheet_row_number,
        row_checksum = EXCLUDED.row_checksum,
        row_version = EXCLUDED.row_version,
        last_synced_at = NOW()`,
      [connected.id, row.id, index + 2, checksumForRow(config, row), rowVersion(row)]
    );
  }

  const updated = await client.query(
    `UPDATE google_connected_sheets
     SET last_synced_at = NOW(),
      last_pushed_at = NOW(),
      last_status = 'pushed',
      last_error = NULL,
      row_count = $1,
      updated_at = NOW()
     WHERE id = $2
     RETURNING *`,
    [rows.length, connected.id]
  );

  await client.query(
    `INSERT INTO google_sheet_sync_logs (
      connected_sheet_id, run_type, status, rows_exported, sheet_url, finished_at
     )
     VALUES ($1,'push','success',$2,$3,NOW())`,
    [connected.id, rows.length, connected.spreadsheet_url]
  );

  return { connected: updated.rows[0], rowsExported: rows.length, appScriptSource: appsScriptSource('', dashboardUrl(req)) };
}

async function fetchConnectedSheetForUser(userId, id) {
  const result = await query(
    `SELECT *
     FROM google_connected_sheets
     WHERE id = $1 AND user_id = $2 AND is_active = TRUE`,
    [id, userId]
  );
  if (!result.rows[0]) throw new ApiError(404, 'Connected sheet not found');
  return result.rows[0];
}

function parseSheetRows(config, values) {
  const headers = values[0] || [];
  const labelToColumn = new Map(visibleColumns(config).map((column) => [column.label, column]));
  const headerMap = headers.map((header) => labelToColumn.get(header) || { key: header, metadata: metadataColumns.includes(header) });
  const rows = [];
  for (let index = 1; index < values.length; index += 1) {
    const raw = values[index] || [];
    if (raw.every((cell) => !String(cell || '').trim())) continue;
    const row = { __sheetRowNumber: index + 1 };
    headerMap.forEach((column, columnIndex) => {
      if (!column?.key) return;
      row[column.key] = raw[columnIndex] ?? '';
    });
    rows.push(row);
  }
  return rows;
}

async function currentAppRow(config, rowId) {
  if (!rowId) return null;
  const result = await query(
    `SELECT *
     FROM (${config.sourceSql}) source
     WHERE id = $1`,
    [rowId]
  );
  return result.rows[0] || null;
}

function sheetEditablePayload(config, row) {
  const payload = {};
  for (const column of editableColumns(config)) {
    if (row[column.key] !== undefined) payload[column.key] = row[column.key];
  }
  return payload;
}

function validateSheetPayload(config, payload, { isNew = false } = {}) {
  const errors = [];
  const normalized = {};
  for (const [field, rule] of Object.entries(config.editable || {})) {
    const raw = payload[field];
    if (raw === undefined && !isNew) continue;
    try {
      normalized[field] = normalizeWorkspaceValue(rule, raw);
    } catch (error) {
      errors.push(`${field}: ${error.message}`);
    }
  }
  return { normalized, errors };
}

async function duplicateWarnings(config, sheetRows) {
  const warningsByRow = new Map();
  const add = (rowNumber, message) => {
    const current = warningsByRow.get(rowNumber) || [];
    current.push(message);
    warningsByRow.set(rowNumber, current);
  };

  if (config.key === 'vehicles') {
    const seen = new Map();
    for (const row of sheetRows) {
      const key = String(row.vehicle_no || '').trim().toUpperCase();
      if (!key) continue;
      if (seen.has(key)) {
        add(row.__sheetRowNumber, `Duplicate vehicle number also appears on row ${seen.get(key)}`);
      } else {
        seen.set(key, row.__sheetRowNumber);
      }
    }
  }

  if (config.key === 'drivers') {
    const seenLicense = new Map();
    for (const row of sheetRows) {
      const key = String(row.license_no || '').trim().toUpperCase();
      if (!key) continue;
      if (seenLicense.has(key)) {
        add(row.__sheetRowNumber, `Duplicate license number also appears on row ${seenLicense.get(key)}`);
      } else {
        seenLicense.set(key, row.__sheetRowNumber);
      }
    }
  }

  return warningsByRow;
}

async function buildSyncPreview(connected) {
  const accessToken = await accessTokenForUser(connected.user_id);
  const config = getTableConfig(connected.table_key);
  const range = `${sheetNameLiteral(connected.sheet_title)}!A1:ZZ`;
  const data = await googleRequest(accessToken, `${GOOGLE_SHEETS_URL}/${connected.spreadsheet_id}/values/${encodeURIComponent(range)}`, { method: 'GET' });
  const sheetRows = parseSheetRows(config, data.values || []);
  const warningsByRow = await duplicateWarnings(config, sheetRows);
  const newRecords = [];
  const updatedRecords = [];
  const invalidRows = [];
  const conflicts = [];
  const unchangedRows = [];
  const presentIds = new Set();

  for (const sheetRow of sheetRows) {
    const recordId = String(sheetRow.__tms_id || '').trim();
    const payload = sheetEditablePayload(config, sheetRow);
    const warnings = warningsByRow.get(sheetRow.__sheetRowNumber) || [];

    if (!recordId) {
      if (!createEnabledTables.has(config.key)) {
        invalidRows.push({
          rowNumber: sheetRow.__sheetRowNumber,
          reason: 'New rows from Google Sheets are not enabled for this sheet yet. Add the record in the app first, then push to Sheets.',
          values: payload,
          warnings
        });
        continue;
      }
      const validation = validateSheetPayload(config, payload, { isNew: true });
      if (validation.errors.length) {
        invalidRows.push({ rowNumber: sheetRow.__sheetRowNumber, reason: validation.errors.join('; '), values: payload, warnings });
      } else {
        newRecords.push({ rowNumber: sheetRow.__sheetRowNumber, values: validation.normalized, warnings });
      }
      continue;
    }

    presentIds.add(recordId);
    const appRow = await currentAppRow(config, recordId);
    if (!appRow) {
      conflicts.push({
        rowNumber: sheetRow.__sheetRowNumber,
        recordId,
        reason: 'The sheet row points to a record that no longer exists in PostgreSQL.',
        strategy: 'manual_review',
        values: payload,
        warnings
      });
      continue;
    }

    const validation = validateSheetPayload(config, payload);
    if (validation.errors.length) {
      invalidRows.push({ rowNumber: sheetRow.__sheetRowNumber, recordId, reason: validation.errors.join('; '), values: payload, warnings });
      continue;
    }

    const appHash = checksumForRow(config, appRow);
    const appValues = canonical(config, appRow);
    const sheetValues = canonical(config, { ...appRow, ...validation.normalized });
    const sheetHash = checksumForRow(config, { ...appRow, ...validation.normalized });
    const baseHash = String(sheetRow.__tms_checksum || '').trim();
    const sheetChanged = sheetHash !== appHash;
    const appChangedSinceLastSync = baseHash && baseHash !== appHash;

    if (!sheetChanged) {
      unchangedRows.push({ rowNumber: sheetRow.__sheetRowNumber, recordId, warnings });
      continue;
    }

    if (appChangedSinceLastSync) {
      conflicts.push({
        rowNumber: sheetRow.__sheetRowNumber,
        recordId,
        reason: 'Both app and sheet changed since last sync.',
        strategy: 'manual_merge',
        appValues: sheetEditablePayload(config, appRow),
        sheetValues: validation.normalized,
        warnings
      });
      continue;
    }

    updatedRecords.push({
      appHash,
      rowNumber: sheetRow.__sheetRowNumber,
      recordId,
      changes: Object.fromEntries(
        Object.entries(sheetValues).filter(([field, value]) => appValues[field] !== value)
      ),
      warnings
    });
  }

  const snapshots = await query(
    `SELECT record_id, sheet_row_number
     FROM google_sheet_row_snapshots
     WHERE connected_sheet_id = $1`,
    [connected.id]
  );
  const deletedRecords = snapshots.rows
    .filter((row) => !presentIds.has(String(row.record_id)))
    .map((row) => ({
      recordId: row.record_id,
      lastSheetRowNumber: row.sheet_row_number,
      reason: 'Row was removed from the connected sheet. Delete is not automatic; review manually.'
    }));

  return {
    connectedSheetId: connected.id,
    table: publicConfig(config),
    summary: {
      newRecords: newRecords.length,
      updatedRecords: updatedRecords.length,
      deletedRecords: deletedRecords.length,
      invalidRows: invalidRows.length,
      conflicts: conflicts.length,
      unchangedRows: unchangedRows.length
    },
    newRecords,
    updatedRecords,
    deletedRecords,
    invalidRows,
    conflicts,
    unchangedRows
  };
}

async function updateStandardRowFromSheet(client, config, rowId, changes, userId) {
  for (const [field, value] of Object.entries(changes)) {
    if (!config.editable?.[field]) continue;
    await assertCellIsFree(client, config, rowId, field);
    const before = await client.query(`SELECT ${field} FROM ${config.baseTable} WHERE id = $1`, [rowId]);
    const updatedAtSql = config.hasUpdatedAt === false ? '' : ', updated_at = NOW()';
    await client.query(
      `UPDATE ${config.baseTable}
       SET ${field} = $1${updatedAtSql}
       WHERE id = $2`,
      [value, rowId]
    );
    await client.query(
      `INSERT INTO workspace_edit_audit (table_key, row_id, field_name, old_value, new_value, edited_by)
       VALUES ($1,$2,$3,$4,$5,$6)`,
      [
        config.key,
        rowId,
        field,
        before.rows[0]?.[field] === null || before.rows[0]?.[field] === undefined ? null : String(before.rows[0][field]),
        value === null || value === undefined ? null : String(value),
        userId
      ]
    );
  }
}

async function updateExpenseRowFromSheet(client, config, rowId, changes, userId) {
  await client.query('SELECT id FROM trips WHERE id = $1 FOR UPDATE', [rowId]);
  const defaults = {
    diesel_litres: 0,
    diesel_cost: 0,
    driver_allowance: 0,
    toll: 0,
    other_expenses: 0
  };
  for (const [field, value] of Object.entries(changes)) {
    if (!config.editable?.[field]) continue;
    defaults[field] = value;
    const before = await client.query('SELECT * FROM expenses WHERE trip_id = $1', [rowId]);
    await client.query(
      `INSERT INTO expenses (trip_id, diesel_litres, diesel_cost, driver_allowance, toll, other_expenses)
       VALUES ($1,$2,$3,$4,$5,$6)
       ON CONFLICT (trip_id) DO UPDATE
       SET ${field} = EXCLUDED.${field},
        updated_at = NOW()`,
      [rowId, defaults.diesel_litres, defaults.diesel_cost, defaults.driver_allowance, defaults.toll, defaults.other_expenses]
    );
    await client.query(
      `INSERT INTO workspace_edit_audit (table_key, row_id, field_name, old_value, new_value, edited_by)
       VALUES ($1,$2,$3,$4,$5,$6)`,
      [
        config.key,
        rowId,
        field,
        before.rows[0]?.[field] === null || before.rows[0]?.[field] === undefined ? null : String(before.rows[0][field]),
        value === null || value === undefined ? null : String(value),
        userId
      ]
    );
  }
}

async function createRecordFromSheet(client, config, values, userId) {
  if (config.key === 'vehicles') {
    const existing = await client.query('SELECT id FROM vehicles WHERE UPPER(vehicle_no) = UPPER($1)', [values.vehicle_no]);
    if (existing.rows[0]) throw new ApiError(400, `Vehicle ${values.vehicle_no} already exists`);
    const result = await client.query(
      `INSERT INTO vehicles (vehicle_no, ownership, owner_name, chassis_last5, gps_provider, gps_vehicle_ref, status, is_active)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8)
       RETURNING id`,
      [
        values.vehicle_no,
        values.ownership,
        values.owner_name || null,
        values.chassis_last5 || null,
        values.gps_provider || null,
        values.gps_vehicle_ref || null,
        values.status || 'available',
        values.is_active ?? true
      ]
    );
    return result.rows[0].id;
  }

  if (config.key === 'drivers') {
    const result = await client.query(
      `INSERT INTO drivers (
        name, phone, license_no, salary, per_trip_allowance, status, vacation_from, vacation_to, notes, is_active
       )
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)
       RETURNING id`,
      [
        values.name,
        values.phone || null,
        values.license_no || null,
        values.salary || 0,
        values.per_trip_allowance || 0,
        values.status || 'available',
        values.vacation_from || null,
        values.vacation_to || null,
        values.notes || null,
        values.is_active ?? true
      ]
    );
    await client.query(
      `INSERT INTO driver_status_history (driver_id, status, start_date, end_date, notes)
       VALUES ($1,$2,CURRENT_DATE,$3,$4)`,
      [result.rows[0].id, values.status || 'available', values.vacation_to || null, 'Created from Google Sheets sync']
    );
    return result.rows[0].id;
  }

  throw new ApiError(400, `New rows are not enabled for ${config.label}`);
}

export async function googleStatus(req, res, next) {
  try {
    const token = await query(
      `SELECT google_email, scope, expires_at, updated_at
       FROM google_oauth_tokens
       WHERE user_id = $1`,
      [req.user.id]
    );
    const connected = await query(
      `SELECT id, table_key, name, spreadsheet_id, spreadsheet_url, sync_mode, last_synced_at,
        last_pushed_at, last_pulled_at, last_status, last_error, row_count, created_at
       FROM google_connected_sheets
       WHERE user_id = $1 AND is_active = TRUE
       ORDER BY updated_at DESC`,
      [req.user.id]
    );
    res.json({
      configured: isConfigured(),
      connected: Boolean(token.rows[0]),
      googleAccount: token.rows[0] || null,
      scopes: sheetScopes,
      connectedSheets: connected.rows,
      sourceOfTruth: 'PostgreSQL',
      mode: 'Google Sheets is an operational input and collaboration layer.'
    });
  } catch (error) {
    next(error);
  }
}

export async function googleAuthUrl(req, res, next) {
  try {
    if (!isConfigured()) throw new ApiError(400, 'Set GOOGLE_CLIENT_ID, GOOGLE_CLIENT_SECRET, and GOOGLE_REDIRECT_URI first.');
    const state = crypto.randomBytes(32).toString('hex');
    await query(
      `INSERT INTO google_oauth_states (state, user_id, redirect_after, expires_at)
       VALUES ($1,$2,$3,NOW() + INTERVAL '10 minutes')`,
      [state, req.user.id, req.query.redirect || null]
    );
    const url = new URL(GOOGLE_AUTH_URL);
    url.searchParams.set('client_id', process.env.GOOGLE_CLIENT_ID);
    url.searchParams.set('redirect_uri', process.env.GOOGLE_REDIRECT_URI);
    url.searchParams.set('response_type', 'code');
    url.searchParams.set('scope', sheetScopes.join(' '));
    url.searchParams.set('access_type', 'offline');
    url.searchParams.set('prompt', 'consent');
    url.searchParams.set('state', state);
    res.json({ url: url.toString() });
  } catch (error) {
    next(error);
  }
}

export async function googleOAuthCallback(req, res, next) {
  try {
    if (!isConfigured()) throw new ApiError(400, 'Google OAuth is not configured.');
    const { code, state, error } = req.query;
    if (error) throw new ApiError(400, `Google OAuth failed: ${error}`);
    if (!code || !state) throw new ApiError(400, 'Google OAuth callback is missing code or state.');

    const stateResult = await query(
      `DELETE FROM google_oauth_states
       WHERE state = $1 AND expires_at > NOW()
       RETURNING *`,
      [state]
    );
    const stateRow = stateResult.rows[0];
    if (!stateRow) throw new ApiError(400, 'Google OAuth state expired. Try connecting again.');

    const tokenData = await exchangeCodeForTokens(code);
    await saveTokens(stateRow.user_id, tokenData);
    res.setHeader('Content-Type', 'text/html; charset=utf-8');
    res.send(`
      <main style="font-family:Inter,system-ui;padding:32px;line-height:1.5">
        <h2>Google Sheets connected</h2>
        <p>You can close this tab and return to Coal TMS.</p>
      </main>
    `);
  } catch (error) {
    next(error);
  }
}

export async function createConnectedSheet(req, res, next) {
  try {
    const config = getTableConfig(req.params.tableKey);
    const accessToken = await accessTokenForUser(req.user.id);
    const title = String(req.body.name || `Coal TMS - ${config.label}`).trim();
    const sheetTitle = sheetTitleFor(config);

    const spreadsheet = await googleRequest(accessToken, GOOGLE_SHEETS_URL, {
      method: 'POST',
      body: JSON.stringify({
        properties: { title },
        sheets: [
          { properties: { title: sheetTitle, gridProperties: { frozenRowCount: 1 } } },
          { properties: { title: '_TMS_Config', hidden: true } }
        ]
      })
    });

    const dataSheet = spreadsheet.sheets.find((sheet) => sheet.properties.title === sheetTitle) || spreadsheet.sheets[0];
    const script = await installAppsScript(accessToken, spreadsheet.spreadsheetId, dashboardUrl(req));
    const connected = await withTransaction(async (client) => {
      const inserted = await client.query(
        `INSERT INTO google_connected_sheets (
          user_id, table_key, name, spreadsheet_id, sheet_id, sheet_title, spreadsheet_url,
          sync_mode, view_config, last_status, row_count
         )
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,'created',0)
         RETURNING *`,
        [
          req.user.id,
          config.key,
          title,
          spreadsheet.spreadsheetId,
          dataSheet.properties.sheetId,
          sheetTitle,
          spreadsheet.spreadsheetUrl || makeSpreadsheetUrl(spreadsheet.spreadsheetId),
          req.body.sync_mode || 'two_way_preview',
          req.body.view_config || {}
        ]
      );
      const row = inserted.rows[0];
      await client.query(
        `UPDATE google_connected_sheets
         SET last_error = $1
         WHERE id = $2`,
        [script.status === 'installed' ? null : `Apps Script manual install required: ${script.error || 'Google Script API unavailable'}`, row.id]
      );
      return row;
    });

    await withTransaction(async (client) => {
      await pushConnectedSheetData(client, accessToken, connected, req);
    });

    const refreshed = await fetchConnectedSheetForUser(req.user.id, connected.id);
    res.status(201).json({
      connectedSheet: refreshed,
      appScript: script,
      appScriptSource: appsScriptSource('', dashboardUrl(req))
    });
  } catch (error) {
    next(error);
  }
}

export async function listConnectedSheets(req, res, next) {
  try {
    const result = await query(
      `SELECT *
       FROM google_connected_sheets
       WHERE user_id = $1 AND is_active = TRUE
       ORDER BY updated_at DESC`,
      [req.user.id]
    );
    res.json(result.rows);
  } catch (error) {
    next(error);
  }
}

export async function pushConnectedSheet(req, res, next) {
  try {
    const connected = await fetchConnectedSheetForUser(req.user.id, req.params.id);
    const accessToken = await accessTokenForUser(req.user.id);
    const result = await withTransaction((client) => pushConnectedSheetData(client, accessToken, connected, req));
    res.json(result);
  } catch (error) {
    next(error);
  }
}

export async function previewConnectedSheetSync(req, res, next) {
  try {
    const connected = await fetchConnectedSheetForUser(req.user.id, req.params.id);
    const preview = await buildSyncPreview(connected);
    const stored = await query(
      `INSERT INTO google_sheet_sync_previews (connected_sheet_id, table_key, preview_payload, created_by, expires_at)
       VALUES ($1,$2,$3,$4,NOW() + INTERVAL '30 minutes')
       RETURNING id, created_at, expires_at`,
      [connected.id, connected.table_key, preview, req.user.id]
    );
    await query(
      `UPDATE google_connected_sheets
       SET last_pulled_at = NOW(),
        last_status = $1,
        updated_at = NOW()
       WHERE id = $2`,
      [preview.summary.conflicts || preview.summary.invalidRows ? 'preview_needs_review' : 'preview_ready', connected.id]
    );
    res.json({ previewId: stored.rows[0].id, ...preview });
  } catch (error) {
    next(error);
  }
}

export async function confirmConnectedSheetSync(req, res, next) {
  try {
    const connected = await fetchConnectedSheetForUser(req.user.id, req.params.id);
    const previewResult = await query(
      `SELECT *
       FROM google_sheet_sync_previews
       WHERE id = $1 AND connected_sheet_id = $2 AND created_by = $3 AND expires_at > NOW()`,
      [req.body.preview_id, connected.id, req.user.id]
    );
    const previewRow = previewResult.rows[0];
    if (!previewRow) throw new ApiError(404, 'Sync preview expired. Run Update From Sheets again.');

    const preview = previewRow.preview_payload;
    if (preview.conflicts?.length || preview.invalidRows?.length) {
      throw new ApiError(409, 'Resolve conflicts and invalid rows before confirming sync.', preview.summary);
    }

    const config = getTableConfig(connected.table_key);
    const applied = await withTransaction(async (client) => {
      // A preview is used once, even when the push back to Google fails afterwards.
      const claimed = await client.query('DELETE FROM google_sheet_sync_previews WHERE id = $1 RETURNING id', [previewRow.id]);
      if (!claimed.rows[0]) throw new ApiError(409, 'These changes were already applied. Run Update From Sheets again.');
      let created = 0;
      let updated = 0;

      for (const item of preview.newRecords || []) {
        await createRecordFromSheet(client, config, item.values, req.user.id);
        created += 1;
      }

      for (const item of preview.updatedRecords || []) {
        if (!item.changes || Object.keys(item.changes).length === 0) continue;
        const row = (await client.query(`SELECT * FROM (${config.sourceSql}) source WHERE id = $1`, [item.recordId])).rows[0];
        if (!row || (item.appHash && checksumForRow(config, row) !== item.appHash)) throw new ApiError(409, 'Something changed in the app since this preview, so nothing was applied. Run Update From Sheets again.');
        if (config.updateMode === 'expenseByTrip') {
          await updateExpenseRowFromSheet(client, config, item.recordId, item.changes, req.user.id);
        } else {
          await updateStandardRowFromSheet(client, config, item.recordId, item.changes, req.user.id);
        }
        updated += 1;
      }

      await client.query(
        `INSERT INTO google_sheet_sync_logs (
          connected_sheet_id, run_type, status, rows_created, rows_updated, rows_conflicted, rows_failed, sheet_url, finished_at
         )
         VALUES ($1,'pull_confirm','success',$2,$3,$4,$5,$6,NOW())`,
        [
          connected.id,
          created,
          updated,
          preview.summary.conflicts || 0,
          preview.summary.invalidRows || 0,
          connected.spreadsheet_url
        ]
      );

      await client.query(
        `UPDATE google_connected_sheets
         SET last_synced_at = NOW(),
          last_pulled_at = NOW(),
          last_status = 'synced',
          last_error = NULL,
          updated_at = NOW()
         WHERE id = $1`,
        [connected.id]
      );

      return { created, updated };
    });

    let message = 'Google Sheet changes applied to PostgreSQL.';
    try {
      const accessToken = await accessTokenForUser(req.user.id);
      const refreshed = await fetchConnectedSheetForUser(req.user.id, connected.id);
      await withTransaction((client) => pushConnectedSheetData(client, accessToken, refreshed, req));
    } catch (error) {
      console.error('Google Sheet refresh failed after a sync:', error.message);
      message = 'The changes are saved in the app, but the Google Sheet could not be refreshed. Push to it again later.';
    }
    res.json({ message, ...applied });
  } catch (error) {
    next(error);
  }
}

export async function connectedSheetLogs(req, res, next) {
  try {
    const connected = await fetchConnectedSheetForUser(req.user.id, req.params.id);
    const result = await query(
      `SELECT *
       FROM google_sheet_sync_logs
       WHERE connected_sheet_id = $1
       ORDER BY started_at DESC
       LIMIT 80`,
      [connected.id]
    );
    res.json(result.rows);
  } catch (error) {
    next(error);
  }
}

export async function appsScriptTemplate(req, res, next) {
  try {
    res.type('text/plain').send(appsScriptSource('', dashboardUrl(req)));
  } catch (error) {
    next(error);
  }
}
