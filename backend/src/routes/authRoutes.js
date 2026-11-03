import { Router } from 'express';
import { z } from 'zod';
import { login, me } from '../controllers/authController.js';
import { authenticate } from '../middleware/auth.js';
import { validate } from '../middleware/validate.js';

const router = Router();

const loginSchema = z.object({
  body: z.object({
    email: z.string().email(),
    password: z.string().min(1)
  }),
  query: z.object({}).passthrough(),
  params: z.object({})
});

router.post('/login', validate(loginSchema), login);
router.get('/me', authenticate, me);

export default router;
