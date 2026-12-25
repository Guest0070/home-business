import { Router } from 'express';
import { z } from 'zod';
import { query, withTransaction } from '../config/db.js';
import { can, redact } from '../config/permissions.js';
import { validate } from '../middleware/validate.js';
import { buildDeliveryOrderExportWorkbook, buildDeliveryOrderTemplateWorkbook, importDeliveryOrdersFromWorkbook, previewDeliveryOrderWorkbook } from '../services/deliveryOrderExcelService.js';
import { ApiError } from '../utils/apiError.js';
import { body, f, idParam } from '../utils/fields.js';
import { allow, handle } from '../utils/handler.js';
import { sendWorkbook, uploadFile } from '../utils/upload.js';
import { insertRow, updateRow } from './fleet.js';

const router = Router();
const excel = uploadFile(['.xlsx']);
const shape = {
  do_number: z.string().trim().min(1, 'Enter the D.O. number').max(80).transform((v) => v.toUpperCase()), issue_date: f.date(), mine_id: f.optUuid(), factory_id: f.optUuid(), total_tons: f.amount(), rate_per_ton: f.optNumber(),
  dispatch_target_date: f.optDate(), valid_until: f.optDate(), broker_name: f.optText(140), priority: z.enum(['low', 'normal', 'high', 'urgent']).default('normal'),
  status: z.enum(['open', 'completed', 'cancelled']).default('open'), notes: f.optText()
};
function prepare(user, input) {
  if (input.valid_until && input.valid_until < input.issue_date) throw new ApiError(400, 'The D.O. expires before it is issued');
  const row = { ...input };
  if (!can(user, 'money.view')) delete row.rate_per_ton;
  return row;
}
router.use(allow('ops.view'));
router.get('/', handle(async (req) => redact(req.user, (await query(
  "SELECT o.*, p.trucks_a_day, p.recent_a_day, p.last_day, p.loads_left FROM delivery_order_progress o LEFT JOIN order_plan p ON p.id = o.id ORDER BY CASE o.status WHEN 'open' THEN 1 WHEN 'completed' THEN 2 ELSE 3 END, (p.recent_a_day < p.trucks_a_day) DESC NULLS LAST, o.valid_until NULLS LAST, o.issue_date DESC LIMIT 1000")).rows)));
router.get('/template', allow('orders.write'), handle(async (_q, res) => sendWorkbook(res, await buildDeliveryOrderTemplateWorkbook(), 'do-import-template.xlsx')));
router.get('/export', allow('money.view'), handle(async (_q, res) => sendWorkbook(res, await buildDeliveryOrderExportWorkbook(), 'delivery-orders.xlsx')));
router.post('/import/preview', allow('orders.write'), allow('money.view'), excel, handle((req) => previewDeliveryOrderWorkbook(req.file.buffer)));
router.post('/import', allow('orders.write'), allow('money.view'), excel, handle((req) => importDeliveryOrdersFromWorkbook(req.file.buffer, req.user.id)));
router.get('/:id', validate(idParam), handle(async (req) => {
  const order = (await query('SELECT o.*, p.trucks_a_day, p.recent_a_day, p.last_day, p.loads_left, p.avg_load FROM delivery_order_progress o LEFT JOIN order_plan p ON p.id = o.id WHERE o.id = $1', [req.params.id])).rows[0];
  if (!order) throw new ApiError(404, 'Delivery order not found');
  const trips = await query("SELECT id, trip_date, lr_number, status, vehicle_no, driver_name, weight_tons, received_tons, freight FROM trip_financials WHERE delivery_order_id = $1 ORDER BY trip_date DESC, created_at DESC", [order.id]);
  return { ...redact(req.user, order), trips: redact(req.user, trips.rows) };
}));
router.post('/', allow('orders.write'), validate(body(shape)), handle((req) => withTransaction(async (c) => redact(req.user, await insertRow(c, 'delivery_orders', { ...prepare(req.user, req.body), created_by: req.user.id }))), 201));
router.put('/:id', allow('orders.write'), validate(idParam), validate(body(shape)), handle(async (req) => redact(req.user, await updateRow({ query }, 'delivery_orders', req.params.id, { ...prepare(req.user, req.body), updated_at: new Date() }, 'Delivery order'))));
router.delete('/:id', allow('orders.write'), validate(idParam), handle(async (req) => {
  const used = await query('SELECT 1 WHERE EXISTS (SELECT 1 FROM trips WHERE delivery_order_id = $1) OR EXISTS (SELECT 1 FROM payments WHERE delivery_order_id = $1)', [req.params.id]);
  if (used.rows[0]) throw new ApiError(409, 'Trips or payments use this D.O., so it cannot be deleted. Mark it cancelled instead.');
  if (!(await query('DELETE FROM delivery_orders WHERE id = $1 RETURNING id', [req.params.id])).rows[0]) throw new ApiError(404, 'Delivery order not found');
  return { mode: 'deleted', message: 'Delivery order deleted' };
}));
export default router;
