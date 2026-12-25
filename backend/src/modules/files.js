import { Router } from 'express';
import { query, withTransaction } from '../config/db.js';
import { can } from '../config/permissions.js';
import { validate } from '../middleware/validate.js';
import { ApiError } from '../utils/apiError.js';
import { idParam } from '../utils/fields.js';
import { handle } from '../utils/handler.js';
import { uploadFile } from '../utils/upload.js';

const router = Router();
const owners = { trip: 'trips', vehicle: 'vehicles', driver: 'drivers', challan: 'traffic_challans', maintenance: 'maintenance_jobs', compliance: 'vehicle_compliance_items', order: 'delivery_orders', accident: 'accidents', check: 'truck_checks', claim: 'expense_claims' };
const writePermissions = { trip: ['trips.write'], vehicle: ['fleet.write'], driver: ['drivers.write'], challan: ['fleet.write', 'cash.write'], maintenance: ['fleet.write'], compliance: ['fleet.write'], order: ['orders.write'], accident: ['fleet.write'], check: ['fleet.write'], claim: ['cash.write'] };

/** Trust the bytes, not the name or the type the browser claims. */
export function detectType(data) {
  if (data.subarray(0, 3).equals(Buffer.from([0xff, 0xd8, 0xff]))) return 'image/jpeg';
  if (data.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return 'image/png';
  if (data.subarray(0, 4).toString('latin1') === 'RIFF' && data.subarray(8, 12).toString('latin1') === 'WEBP') return 'image/webp';
  if (data.subarray(0, 5).toString('latin1') === '%PDF-') return 'application/pdf';
  return null;
}
export const fileUpload = uploadFile(['.jpg', '.jpeg', '.png', '.webp', '.pdf'], 6);
/** The same, for a form that may come with a photo or without one. */
export const optionalFile = (req, res, next) => (req.is('multipart/form-data') ? fileUpload(req, res, next) : next());

export async function storeFile({ entityType, entityId, label, file, userId, once = false }) {
  const mime = detectType(file.buffer);
  if (!mime) throw new ApiError(400, 'Only photos and PDF files can be attached');
  return withTransaction(async (client) => {
    if (!(await client.query(`SELECT 1 FROM ${owners[entityType]} WHERE id = $1 FOR NO KEY UPDATE`, [entityId])).rows[0]) throw new ApiError(404, 'The record for this file was not found');
    if (once) {
      const same = (await client.query('SELECT id, label, file_name, mime_type, size_bytes, created_at FROM attachments WHERE entity_type = $1 AND entity_id = $2 AND size_bytes = $3 AND data = $4 LIMIT 1', [entityType, entityId, file.size, file.buffer])).rows[0];
      if (same) return same;
    }
    const count = (await client.query('SELECT COUNT(*)::INT AS n FROM attachments WHERE entity_type = $1 AND entity_id = $2', [entityType, entityId])).rows[0].n;
    if (count >= 20) throw new ApiError(409, 'This record already has 20 files');
    return (await client.query(
      `INSERT INTO attachments (entity_type, entity_id, label, file_name, mime_type, size_bytes, data, uploaded_by) VALUES ($1,$2,$3,$4,$5,$6,$7,$8)
       RETURNING id, label, file_name, mime_type, size_bytes, created_at`,
      [entityType, entityId, label?.slice(0, 80) || null, file.originalname.replace(/[^\w.\- ()]/g, '_').slice(-200), mime, file.size, file.buffer, userId])).rows[0];
  });
}
const checkType = (type) => { if (!Object.hasOwn(owners, type)) throw new ApiError(404, 'Files cannot be attached here'); return type; };
// What a driver spent is for the people who handle cash, like the list it belongs to.
const mayRead = (user, type) => can(user, 'ops.view') && (type !== 'claim' || can(user, 'cash.view'));
const isUuid = (value) => /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(value);

router.get('/:type/:entityId', handle(async (req) => {
  const type = checkType(req.params.type);
  if (!mayRead(req.user, type)) throw new ApiError(403, 'Your login cannot see these files');
  if (!isUuid(req.params.entityId)) throw new ApiError(404, 'Record not found');
  // police and court papers of an accident are for the owner and manager, and whoever added them
  return (await query('SELECT id, label, file_name, mime_type, size_bytes, created_at FROM attachments WHERE entity_type = $1 AND entity_id = $2 AND ($3 OR uploaded_by = $4) ORDER BY created_at', [type, req.params.entityId, type !== 'accident' || can(req.user, 'trips.approve'), req.user.id])).rows;
}));
router.post('/:type/:entityId', (req, _res, next) => {
  try {
    const type = checkType(req.params.type);
    if (!writePermissions[type].some((p) => can(req.user, p))) throw new ApiError(403, 'Your login cannot add files here');
    if (!isUuid(req.params.entityId)) throw new ApiError(404, 'Record not found');
    next();
  } catch (error) { next(error); }
}, fileUpload, handle((req) => storeFile({ entityType: req.params.type, entityId: req.params.entityId, label: req.body.label, file: req.file, userId: req.user.id }), 201));
router.get('/:id', validate(idParam), handle(async (req, res) => {
  const row = (await query('SELECT * FROM attachments WHERE id = $1', [req.params.id])).rows[0];
  if (!row) throw new ApiError(404, 'File not found');
  if (!mayRead(req.user, row.entity_type) && row.uploaded_by !== req.user.id) throw new ApiError(403, 'Your login cannot see this file');
  if (row.entity_type === 'accident' && !can(req.user, 'trips.approve') && row.uploaded_by !== req.user.id) throw new ApiError(403, 'Only the owner or a manager can see this file');
  res.setHeader('Content-Type', row.mime_type);
  res.setHeader('Content-Disposition', `inline; filename="${row.file_name}"`);
  res.setHeader('Cache-Control', 'private, max-age=86400');
  res.send(row.data);
}));
router.delete('/:id', validate(idParam), handle(async (req) => {
  const row = (await query('SELECT entity_type, entity_id, uploaded_by FROM attachments WHERE id = $1', [req.params.id])).rows[0];
  if (!row) throw new ApiError(404, 'File not found');
  if (!writePermissions[row.entity_type].some((p) => can(req.user, p))) throw new ApiError(403, 'Your login cannot remove this file');
  if (row.entity_type === 'accident' && !can(req.user, 'trips.approve') && row.uploaded_by !== req.user.id) throw new ApiError(403, 'Only the owner or a manager can remove this file');
  if (row.entity_type === 'trip' && !can(req.user, 'trips.approve')) {
    const settled = await query("SELECT 1 FROM trips t WHERE t.id = $1 AND (t.status = 'closed' OR EXISTS (SELECT 1 FROM invoice_lines l WHERE l.trip_id = t.id AND l.is_active))", [row.entity_id]);
    if (settled.rows[0]) throw new ApiError(403, 'This trip is closed or billed, so only the owner or a manager can remove its slips');
  }
  if (row.entity_type === 'claim' && !can(req.user, 'trips.approve') && (await query("SELECT 1 FROM expense_claims WHERE id = $1 AND status <> 'waiting'", [row.entity_id])).rows[0]) throw new ApiError(403, 'This expense is already answered, so only the owner or a manager can remove its bill');
  await query('DELETE FROM attachments WHERE id = $1', [req.params.id]);
  return { message: 'File removed' };
}));
export default router;
