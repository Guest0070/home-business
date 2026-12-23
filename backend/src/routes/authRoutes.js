import { Router } from 'express';
import { z } from 'zod';
import { authenticate } from '../middleware/auth.js';
import { validate } from '../middleware/validate.js';
import {
  changePassword, createOwner, createUser, listUsers, loginUser, needsSetup, publicUser, resetPassword, updateUser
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
})), handle((req) => createOwner(req.body), 201));
// Old copies of the app sent "email"; accept both so an open tab keeps working.
router.post('/login', (req, _res, next) => {
  if (req.body && req.body.login === undefined) req.body.login = req.body.email;
  next();
}, validate(body({ login: f.text(180), password: z.string().min(1).max(200), device: z.enum(['app']).optional() })), handle((req) => loginUser(req.body, req)));
router.get('/me', authenticate, handle((req) => ({ user: publicUser(req.user) })));
router.post('/password', authenticate, validate(body({ current_password: z.string().min(1).max(200), new_password: z.string().min(1).max(200) })),
  handle((req) => changePassword(req.user, req.body)));

export const userRoutes = Router();
userRoutes.use(allow('users.manage'));
userRoutes.get('/', handle(() => listUsers()));
userRoutes.post('/', validate(body(userShape)), handle((req) => createUser(req.body), 201));
userRoutes.put('/:id', validate(idParam), validate(body(userShape)), handle((req) => updateUser(req.user, req.params.id, req.body)));
userRoutes.post('/:id/reset-password', validate(idParam), handle((req) => resetPassword(req.params.id)));

export default router;
