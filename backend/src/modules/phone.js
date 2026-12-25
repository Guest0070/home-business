import path from 'node:path';
import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { Router } from 'express';
import { query } from '../config/db.js';
import { can } from '../config/permissions.js';
import { loadAlerts } from '../services/alertService.js';
import { handle } from '../utils/handler.js';

/** What the phone app checks in the background. Each id is shown as a notification once. */
const router = Router();
router.get('/', handle(async (req) => {
  if (can(req.user, 'driver.self')) {
    if (!req.user.driver_id) return [];
    const trips = await query("SELECT id, vehicle_no, mine_name, factory_name FROM trip_financials WHERE driver_id = $1 AND status IN ('planned', 'loading') ORDER BY trip_date LIMIT 5", [req.user.driver_id]);
    return trips.rows.map((t) => ({ id: `trip-${t.id}`, title: 'नई ट्रिप / New trip', body: [t.vehicle_no, [t.mine_name, t.factory_name].filter(Boolean).join(' - ')].filter(Boolean).join(': '), link: '/' }));
  }
  if (!can(req.user, 'ops.view')) return [];
  // A long list of late bills must not push out a truck with bad brakes, so bills come last.
  const urgent = (await loadAlerts(req.user)).filter((a) => a.severity === 'high');
  return [...urgent.filter((a) => a.kind !== 'invoice'), ...urgent.filter((a) => a.kind === 'invoice')].slice(0, 40)
    .map((a) => ({ id: `${a.kind}-${a.id}`, title: [a.vehicle_no, a.title].filter(Boolean).join(': '), body: a.kind === 'halt' || a.kind === 'check' || a.kind === 'promise' || a.kind === 'backup' || a.kind === 'eway' || a.kind === 'order' || a.kind === 'invoice' ? a.detail : '', link: a.link.replace(/^#/, '') }));
}));
export default router;

const apk = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..', process.env.ANDROID_APK || 'runtime/coal-tms.apk');
/** The office puts the app file on its own server, so phones need no Play Store. */
export function sendAndroidApp(_req, res) {
  if (!existsSync(apk)) return res.status(404).json({ message: 'The Android app file is not on this server yet' });
  return res.sendFile(apk, { headers: { 'Content-Type': 'application/vnd.android.package-archive', 'Content-Disposition': 'attachment; filename="coal-tms.apk"', 'Cache-Control': 'no-cache' } });
}
