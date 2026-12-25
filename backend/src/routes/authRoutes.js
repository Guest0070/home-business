import { Router } from 'express';
import { z } from 'zod';
import { authenticate } from '../middleware/auth.js';
import { validate } from '../middleware/validate.js';
import {
  changePassword, clearTwoStep, createOwner, createUser, endDevice, finishTwoStep, listDevices, listUsers, loginCode, loginUser, needsSetup, newCodes, publicUser, resetPassword, startTwoStep, stopTwoStep, updateUser
} from '../services/authService.js';
import { body, f, idParam } from '../utils/fields.js';
import { allow, handle } from '../utils/handler.js';

const router = Router();
const roles = z.enum(['admin', 'manager', 'accountant', 'dispatcher', 'viewer', 'driver']);
const userShape = {
  name: f.text(120, 2), email: z.preprocess((v) => v || undefined, z.string().trim().email('Enter a full email address').optional()),
  phone: f.optText(20), role: roles, driver_id: f.optUuid(), is_active: f.bool(true)
};

router.get('/setup', handle(async () => ({ needed: await needsSetup() })));
router.post('/setup', validate(body({
  code: f.text(40), name: f.text(120, 2), email: z.string().trim().email('Enter a full email address'), password: z.string().max(200), company_name: f.optText(160)
})), handle((req) => createOwner(req.body, req), 201));
// Old copies of the app sent "email"; accept both so an open tab keeps working.
router.post('/login', (req, _res, next) => {
  if (req.body && req.body.login === undefined) req.body.login = req.body.email;
  next();
}, validate(body({ login: f.text(180), password: z.string().min(1).max(200), device: z.enum(['app']).optional(), trust: z.string().max(100).optional() })), handle((req) => loginUser(req.body, req)));
router.post('/login/code', validate(body({ ticket: z.string().max(2000), code: f.text(20, 6), trust: f.bool(false) })), handle((req) => loginCode(req.body, req)));
router.post('/two-step/start', authenticate, handle((req) => startTwoStep(req.user)));
router.post('/two-step/finish', authenticate, validate(body({ code: f.text(20, 6), password: z.string({ error: 'Enter your password' }).min(1, 'Enter your password').max(200) })), handle((req) => finishTwoStep(req.user, req.body)));
const withPassword = validate(body({ password: z.string().min(1).max(200) }));
router.post('/two-step/stop', authenticate, withPassword, handle((req) => stopTwoStep(req.user, req.body)));
router.post('/two-step/codes', authenticate, withPassword, handle((req) => newCodes(req.user, req.body)));
router.get('/devices', authenticate, handle((req) => listDevices(req.user)));
router.delete('/devices/:id', authenticate, validate(idParam), handle((req) => endDevice(req.user, req.params.id)));
router.get('/me', authenticate, handle((req) => ({ user: publicUser(req.user) })));
router.post('/password', authenticate, validate(body({ current_password: z.string().min(1).max(200), new_password: z.string().min(1).max(200) })),
  handle((req) => changePassword(req.user, req.body, req)));

export const userRoutes = Router();
userRoutes.use(allow('users.manage'));
userRoutes.get('/', handle(() => listUsers()));
userRoutes.post('/', validate(body(userShape)), handle((req) => createUser(req.body), 201));
userRoutes.put('/:id', validate(idParam), validate(body(userShape)), handle((req) => updateUser(req.user, req.params.id, req.body)));
userRoutes.post('/:id/reset-password', validate(idParam), handle((req) => resetPassword(req.params.id)));
userRoutes.post('/:id/clear-two-step', validate(idParam), handle((req) => clearTwoStep(req.params.id)));

export default router;
