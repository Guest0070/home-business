import { Router } from 'express';
import { z } from 'zod';
import { query, withTransaction } from '../config/db.js';
import { validate } from '../middleware/validate.js';
import { addToTrip } from '../services/tripCosts.js';
import { ApiError } from '../utils/apiError.js';
import { body, f, idParam } from '../utils/fields.js';
import { allow, handle } from '../utils/handler.js';

// What drivers spent on the road. The driver types it, the office accepts it, and only then does it count.
const router = Router();
router.use(allow('cash.view'));
const costs = (c, sign = 1) => (c.kind === 'diesel' ? { diesel_cost: sign * c.amount, diesel_litres: sign * Number(c.litres || 0) } : c.kind === 'toll' ? { toll: sign * c.amount } : { other_expenses: sign * c.amount });

router.get('/', handle(async (req) => (await query(
  `SELECT c.*, d.name AS driver_name, d.phone AS driver_phone, t.lr_number, t.trip_date, t.status AS trip_status, v.vehicle_no, m.name AS mine_name, p.name AS factory_name, u.name AS decided_by_name,
     e.toll AS trip_toll, e.diesel_cost AS trip_diesel, e.other_expenses AS trip_other,
     (SELECT json_agg(json_build_object('id', a.id, 'mime_type', a.mime_type, 'label', a.label)) FROM attachments a WHERE a.entity_type = 'claim' AND a.entity_id = c.id) AS photos
   FROM expense_claims c JOIN drivers d ON d.id = c.driver_id JOIN trips t ON t.id = c.trip_id JOIN vehicles v ON v.id = t.vehicle_id LEFT JOIN mines m ON m.id = t.mine_id LEFT JOIN factories p ON p.id = t.factory_id
   LEFT JOIN expenses e ON e.trip_id = t.id LEFT JOIN users u ON u.id = c.decided_by
   WHERE ($1::text IS NULL OR c.status = $1) ORDER BY c.status = 'waiting' DESC, COALESCE(c.decided_at, c.created_at) DESC LIMIT 500`, [['waiting', 'accepted', 'refused'].includes(req.query.status) ? req.query.status : null])).rows));

const locked = async (client, id) => {
  const claim = (await client.query('SELECT * FROM expense_claims WHERE id = $1 FOR UPDATE', [id])).rows[0];
  if (!claim) throw new ApiError(404, 'Expense not found');
  return claim;
};
router.post('/:id/accept', allow('cash.write'), validate(idParam), validate(body({ amount: f.optNumber(0.01, 1e7) })), handle((req) => withTransaction(async (client) => {
  const claim = await locked(client, req.params.id);
  if (claim.status !== 'waiting') throw new ApiError(409, 'Someone has already answered this one');
  const final = { ...claim, amount: req.body.amount ?? Number(claim.amount) };
  await addToTrip(client, claim.trip_id, costs(final));
  const reason = Number(final.amount) === Number(claim.amount) ? null : `Asked for ₹${Number(claim.amount).toLocaleString('en-IN')}`;
  return (await client.query("UPDATE expense_claims SET status = 'accepted', asked = amount, amount = $1, reason = $2, decided_by = $3, decided_at = NOW() WHERE id = $4 RETURNING *", [final.amount, reason, req.user.id, claim.id])).rows[0];
})));
router.post('/:id/refuse', allow('cash.write'), validate(idParam), validate(body({ reason: f.text(300, 2) })), handle((req) => withTransaction(async (client) => {
  const claim = await locked(client, req.params.id);
  if (claim.status !== 'waiting') throw new ApiError(409, 'Someone has already answered this one');
  return (await client.query("UPDATE expense_claims SET status = 'refused', reason = $1, decided_by = $2, decided_at = NOW() WHERE id = $3 RETURNING *", [req.body.reason, req.user.id, claim.id])).rows[0];
})));
router.post('/:id/undo', allow('cash.write'), validate(idParam), validate(z.object({ body: z.any(), params: z.any(), query: z.any() })), handle((req) => withTransaction(async (client) => {
  const claim = await locked(client, req.params.id);
  if (claim.status === 'waiting') throw new ApiError(409, 'This one is still waiting');
  if (claim.status === 'accepted') await addToTrip(client, claim.trip_id, costs(claim, -1));
  return (await client.query("UPDATE expense_claims SET status = 'waiting', amount = COALESCE(asked, amount), reason = NULL, decided_by = NULL, decided_at = NULL WHERE id = $1 RETURNING *", [claim.id])).rows[0];
})));
export default router;
