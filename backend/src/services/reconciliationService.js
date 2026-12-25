import ExcelJS from 'exceljs';
import { query, withTransaction } from '../config/db.js';
import { ApiError } from '../utils/apiError.js';
import { openWorkbook } from '../utils/upload.js';
import { toPaisa } from '../utils/money.js';
import { normaliseText, parseDateText } from '../utils/excelValues.js';
import { settleOldestFirst } from './billingService.js';

function parseNumber(value) {
  const text = normaliseText(value);
  if (!text) return null;
  const number = Number(text);
  if (!Number.isFinite(number)) return null;
  return number;
}

function getCell(row, headerMap, names) {
  const key = names.find((name) => headerMap.has(name));
  if (!key) return '';
  return row.getCell(headerMap.get(key)).value;
}

async function readReconciliationRows(buffer) {
  const workbook = await openWorkbook(buffer);
  const sheet = workbook.getWorksheet('Reconciliation') || workbook.worksheets[0];
  if (!sheet) throw new ApiError(400, 'Workbook has no sheets');

  const headerMap = new Map();
  sheet.getRow(1).eachCell((cell, colNumber) => {
    headerMap.set(normaliseText(cell.value).toLowerCase(), colNumber);
  });

  if (!headerMap.has('factory_weight_tons') && !headerMap.has('received_weight_tons')) {
    throw new ApiError(400, 'Missing factory_weight_tons or received_weight_tons column');
  }

  const rows = [];
  sheet.eachRow((row, rowNumber) => {
    if (rowNumber === 1) return;

    const lrNumber = normaliseText(getCell(row, headerMap, ['lr_number', 'lr']));
    const vehicleNo = normaliseText(getCell(row, headerMap, ['vehicle_no', 'vehicle_reg', 'truck_no'])).toUpperCase();
    const errors = [];
    let tripDate = null;
    try { tripDate = parseDateText(getCell(row, headerMap, ['trip_date', 'date'])); } catch (error) { errors.push(`trip_date ${error.message}`); }
    const factoryWeightTons = parseNumber(getCell(row, headerMap, ['factory_weight_tons', 'received_weight_tons']));
    const factoryReference = normaliseText(getCell(row, headerMap, ['factory_reference', 'reference_no', 'weighment_no']));
    const notes = normaliseText(getCell(row, headerMap, ['notes', 'narration']));

    if (![lrNumber, vehicleNo, tripDate, factoryWeightTons, factoryReference, notes].some(Boolean)) return;

    rows.push({
      rowNumber,
      lr_number: lrNumber || null,
      vehicle_no: vehicleNo || null,
      trip_date: tripDate || null,
      factory_weight_tons: factoryWeightTons,
      factory_reference: factoryReference || null,
      notes: notes || null,
      errors,
      warnings: []
    });
  });

  return rows;
}

function buildReference(trip, row) {
  return `SHORTAGE:${trip.lr_number || row.trip_date}:${trip.vehicle_no}`;
}

async function enrichRows(rows) {
  const lrNumbers = rows.map((row) => row.lr_number).filter(Boolean);
  const vehicleDates = rows.filter((row) => !row.lr_number && row.vehicle_no && row.trip_date);

  const [lrTrips, vehicleTrips, existingDeductions] = await Promise.all([
    lrNumbers.length
      ? query(
        `SELECT id, lr_number, trip_date, vehicle_no, vehicle_id, factory_id, factory_name, weight_tons, rate_per_ton, status, received_tons, shortage_allow_pct
         FROM trip_financials
         WHERE status <> 'cancelled' AND lr_number = ANY($1::text[])`,
        [lrNumbers]
      )
      : Promise.resolve({ rows: [] }),
    vehicleDates.length
      ? query(
        `SELECT id, lr_number, trip_date, vehicle_no, vehicle_id, factory_id, factory_name, weight_tons, rate_per_ton, status, received_tons, shortage_allow_pct
         FROM trip_financials
         WHERE status <> 'cancelled' AND (vehicle_no, trip_date) IN (${vehicleDates.map((_, index) => `($${index * 2 + 1}, $${index * 2 + 2}::date)`).join(', ')})`,
        vehicleDates.flatMap((row) => [row.vehicle_no, row.trip_date])
      )
      : Promise.resolve({ rows: [] }),
    query(`SELECT reference_no, amount FROM payments WHERE payment_type = 'shortage_deduction' AND reference_no IS NOT NULL`)
  ]);

  const byLr = new Map(lrTrips.rows.map((trip) => [trip.lr_number, trip]));
  const byVehicleDate = new Map();
  for (const trip of vehicleTrips.rows) {
    const key = `${trip.vehicle_no}|${trip.trip_date}`;
    byVehicleDate.set(key, [...(byVehicleDate.get(key) || []), trip]);
  }
  const existingReferences = new Map(existingDeductions.rows.map((row) => [row.reference_no, Number(row.amount)]));
  const seenComposite = new Set();

  return rows.map((row) => {
    const sameDay = row.lr_number ? [] : byVehicleDate.get(`${row.vehicle_no}|${row.trip_date}`) || [];
    const trip = row.lr_number ? byLr.get(row.lr_number) : sameDay[0];
    if (sameDay.length > 1) row.errors.push(`${row.vehicle_no} made ${sameDay.length} trips that day, so give the LR number`);
    if (trip && ['planned', 'loading'].includes(trip.status)) row.errors.push('This trip has not left the mine yet');

    if (!row.lr_number && (!row.vehicle_no || !row.trip_date)) {
      row.errors.push('Provide lr_number or vehicle_no + trip_date');
    }
    if (row.factory_weight_tons === null || row.factory_weight_tons < 0) {
      row.errors.push('factory_weight_tons must be a valid non-negative number');
    }
    if (!trip) {
      row.errors.push('No trip matched this reconciliation row');
    }

    const composite = `${row.lr_number || trip?.lr_number || row.trip_date}|${row.vehicle_no || trip?.vehicle_no || ''}`;
    if (seenComposite.has(composite)) {
      row.errors.push('Duplicate reconciliation row in this file for the same LR/vehicle');
    }
    seenComposite.add(composite);

    const tripWeight = Number(trip?.weight_tons || 0);
    // only what is above the party's allowed percentage is deducted
    const allowed = tripWeight * Number(trip?.shortage_allow_pct || 0) / 100;
    const arrivedShort = trip && row.factory_weight_tons !== null ? Math.max(tripWeight - row.factory_weight_tons, 0) : 0;
    const shortageTons = Math.max(Number((arrivedShort - allowed).toFixed(3)), 0);
    const deductionAmount = toPaisa(shortageTons.toFixed(3) * Number(trip?.rate_per_ton || 0));
    const referenceNo = trip ? buildReference(trip, row) : null;

    if (trip && row.factory_weight_tons > tripWeight) {
      row.warnings.push('Factory weight is higher than trip weight, so no shortage deduction will be created');
    }
    if (trip && shortageTons === 0) {
      row.warnings.push(arrivedShort > 0 ? `${arrivedShort.toFixed(3)} t short, which is within what this party allows` : 'No shortage detected');
    }
    if (trip?.status === 'closed' && Number(trip.received_tons ?? -1) !== row.factory_weight_tons) {
      row.errors.push('This trip is closed with a different received weight. Reopen it first.');
    }
    if (trip && !trip.factory_id) {
      row.errors.push('Matched trip has no party/factory');
    }
    if (referenceNo && existingReferences.has(referenceNo)) {
      const before = existingReferences.get(referenceNo);
      if (before === deductionAmount) {
        row.action = 'duplicate';
        row.warnings.push('Shortage deduction already exists for this LR and vehicle');
      } else {
        row.action = 'update';
        row.warnings.push(`Changes the deduction from ₹${before} to ₹${deductionAmount}`);
      }
    } else {
      row.action = deductionAmount > 0 ? 'create' : 'skip';
      if (trip && shortageTons > 0 && !deductionAmount) row.warnings.push('The trip has no rate, so no amount can be deducted');
    }

    row.trip = trip || null;
    row.reference_no = referenceNo;
    row.shortage_tons = shortageTons;
    row.deduction_amount = deductionAmount;
    row.preview_text = trip
      ? `${trip.lr_number || '-'} | ${trip.vehicle_no} | ${trip.factory_name || '-'} | shortage ${shortageTons.toFixed(3)} t`
      : 'No matched trip';
    row.final = {
      lr_number: trip?.lr_number || row.lr_number || '-',
      vehicle_no: trip?.vehicle_no || row.vehicle_no || '-',
      trip_date: trip?.trip_date || row.trip_date || '-',
      trip_weight_tons: tripWeight,
      factory_weight_tons: row.factory_weight_tons,
      shortage_tons: shortageTons,
      deduction_amount: deductionAmount
    };

    return row;
  });
}

function buildSummary(rows) {
  return {
    totalRows: rows.length,
    creates: rows.filter((row) => row.action === 'create' && row.errors.length === 0).length,
    updates: rows.filter((row) => row.action === 'update' && row.errors.length === 0).length,
    duplicates: rows.filter((row) => row.action === 'duplicate').length,
    skipped: rows.filter((row) => row.action === 'skip' && row.errors.length === 0).length,
    failed: rows.filter((row) => row.errors.length > 0).length,
    rows
  };
}

export async function previewReconciliationWorkbook(buffer) {
  const rows = await enrichRows(await readReconciliationRows(buffer));
  if (!rows.length) throw new ApiError(400, 'No reconciliation rows found');
  return buildSummary(rows);
}

export async function importReconciliationWorkbook(buffer, userId) {
  const summary = await previewReconciliationWorkbook(buffer);
  await withTransaction(async (client) => {
    const parties = new Set();
    // Parties first, always in the same order, so this never meets an invoice or payment half way.
    await client.query('SELECT id FROM factories WHERE id = ANY($1::uuid[]) ORDER BY id FOR NO KEY UPDATE', [[...new Set(summary.rows.filter((r) => !r.errors.length).map((r) => r.trip.factory_id))]]);
    for (const row of summary.rows) {
      if (row.errors.length) continue;
      await client.query("UPDATE trips SET received_tons = $1, updated_at = NOW() WHERE id = $2 AND status IN ('in_transit', 'delivered')", [row.factory_weight_tons, row.trip.id]);
      if (row.action === 'update') { // the weight was corrected, so the deduction follows it
        parties.add(row.trip.factory_id);
        const old = (await client.query("SELECT id FROM payments WHERE reference_no = $1 AND payment_type = 'shortage_deduction'", [row.reference_no])).rows[0];
        if (!old) continue;
        await client.query('DELETE FROM payment_invoice_allocations WHERE payment_id = $1', [old.id]);
        if (row.deduction_amount > 0) await client.query('UPDATE payments SET amount = $1, narration = $2 WHERE id = $3', [row.deduction_amount, `Shortage deduction for ${row.trip.lr_number || row.trip.vehicle_no}: ${row.shortage_tons.toFixed(3)} t`, old.id]);
        else await client.query('DELETE FROM payments WHERE id = $1', [old.id]);
        continue;
      }
      if (row.action !== 'create') continue;
      parties.add(row.trip.factory_id);
      await client.query(
        `INSERT INTO payments (
          factory_id, delivery_order_id, trip_id, payment_type, payment_date, amount,
          mode, reference_no, narration, notes, created_by
        )
        VALUES ($1,NULL,$2,'shortage_deduction',$3,$4,'shortage_deduction',$5,$6,$7,$8)
        ON CONFLICT (reference_no) WHERE payment_type = 'shortage_deduction' AND reference_no IS NOT NULL DO NOTHING`,
        [
          row.trip.factory_id,
          row.trip.id,
          row.trip.trip_date,
          row.deduction_amount,
          row.reference_no,
          `Shortage deduction for ${row.trip.lr_number || row.trip.vehicle_no}: ${row.shortage_tons.toFixed(3)} t`,
          row.notes || row.factory_reference || null,
          userId
        ]
      );
    }
    for (const id of parties) await settleOldestFirst(client, id);
  });

  return {
    totalRows: summary.totalRows,
    created: summary.creates,
    updated: summary.updates,
    duplicates: summary.duplicates,
    skipped: summary.skipped,
    failed: summary.failed,
    errors: summary.rows.filter((row) => row.errors.length).map((row) => ({
      row: row.rowNumber,
      lr_number: row.lr_number,
      vehicle_no: row.vehicle_no,
      errors: row.errors
    }))
  };
}

export async function buildReconciliationTemplateWorkbook() {
  const workbook = new ExcelJS.Workbook();
  workbook.creator = 'Coal TMS';
  workbook.created = new Date();
  const sheet = workbook.addWorksheet('Reconciliation');
  sheet.columns = [
    { header: 'lr_number', key: 'lr_number', width: 20 },
    { header: 'vehicle_no', key: 'vehicle_no', width: 18 },
    { header: 'trip_date', key: 'trip_date', width: 14 },
    { header: 'factory_weight_tons', key: 'factory_weight_tons', width: 20 },
    { header: 'factory_reference', key: 'factory_reference', width: 24 },
    { header: 'notes', key: 'notes', width: 34 }
  ];
  sheet.addRow({
    lr_number: 'LR-20260418-0001',
    vehicle_no: 'CG04AB1234',
    trip_date: '2026-04-18',
    factory_weight_tons: 27.82,
    factory_reference: 'WEIGH-001',
    notes: 'Factory shortage report'
  });
  sheet.getRow(1).font = { bold: true, color: { argb: 'FFFFFFFF' } };
  sheet.getRow(1).fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF0F766E' } };
  sheet.views = [{ state: 'frozen', ySplit: 1 }];
  return workbook;
}
