import { Router } from 'express';
import { query, withTransaction } from '../config/db.js';
import { validate } from '../middleware/validate.js';
import { importTolls, previewTolls, removeTolls } from '../services/tollService.js';
import { idParam } from '../utils/fields.js';
import { allow, handle } from '../utils/handler.js';
import { uploadFile } from '../utils/upload.js';

// Tolls read from the FASTag bank's statement.
const router = Router();
const file = uploadFile(['.xlsx', '.csv']);
router.use(allow('cash.view'));
router.get('/', handle(async (req) => {
  const isDate = (v) => (/^\d{4}-\d{2}-\d{2}$/.test(v || '') ? v : null);
  const args = [isDate(req.query.from), isDate(req.query.to), req.query.loose === 'true', String(req.query.search || '').replace(/[^A-Z0-9 ]/gi, '').trim() || null];
  const where = `WHERE ($1::date IS NULL OR c.paid_at::date >= $1) AND ($2::date IS NULL OR c.paid_at::date <= $2) AND (NOT $3 OR c.trip_id IS NULL) AND ($4::text IS NULL OR v.vehicle_no ILIKE '%' || $4 || '%' OR c.plaza ILIKE '%' || $4 || '%')`;
  const [rows, totals, last] = await Promise.all([
    query(`SELECT c.id, c.paid_at, c.plaza, c.amount, c.reference_no, c.cost_on, c.trip_id, c.vehicle_id, v.vehicle_no, t.lr_number, t.driver_name FROM toll_charges c JOIN vehicles v ON v.id = c.vehicle_id LEFT JOIN trips t ON t.id = c.trip_id ${where} ORDER BY c.paid_at DESC, c.id LIMIT 1000`, args),
    query(`SELECT COUNT(*)::INT AS count, COALESCE(SUM(c.amount), 0) AS amount, COUNT(*) FILTER (WHERE c.trip_id IS NULL)::INT AS loose, COALESCE(SUM(c.amount) FILTER (WHERE c.trip_id IS NULL), 0) AS loose_amount FROM toll_charges c JOIN vehicles v ON v.id = c.vehicle_id ${where}`, args),
    query('SELECT batch_id, MAX(created_at) AS at, COUNT(*)::INT AS count, SUM(amount) AS amount FROM toll_charges GROUP BY batch_id ORDER BY at DESC LIMIT 1')
  ]);
  return { rows: rows.rows, totals: totals.rows[0], last: last.rows[0] || null };
}));
router.post('/import/preview', allow('cash.write'), file, handle((req) => previewTolls(req.file.buffer, req.file.originalname)));
router.post('/import', allow('cash.write'), file, handle((req) => importTolls(req.file.buffer, req.file.originalname, req.user.id)));
router.delete('/batch/:id', allow('cash.write'), validate(idParam), handle((req) => withTransaction((c) => removeTolls(c, 'batch_id', req.params.id))));
router.delete('/:id', allow('cash.write'), validate(idParam), handle((req) => withTransaction((c) => removeTolls(c, 'id', req.params.id))));
export default router;
