import jwt from 'jsonwebtoken';
import { requestContext } from '../config/context.js';
import { query } from '../config/db.js';
import { ApiError } from '../utils/apiError.js';

/** The role comes from the database on every request, so switching a login off works at once. */
export async function authenticate(req, _res, next) {
  try {
    const header = req.headers.authorization;
    if (!header?.startsWith('Bearer ')) throw new ApiError(401, 'Please sign in');
    let claims;
    try {
      claims = jwt.verify(header.slice(7), process.env.JWT_SECRET, { algorithms: ['HS256'] });
    } catch {
      throw new ApiError(401, 'Your session has ended. Please sign in again.');
    }
    const result = await query(
      'SELECT id, name, email, phone, role, driver_id, must_change_password, token_version FROM users WHERE id = $1 AND is_active',
      [claims.id]
    );
    const user = result.rows[0];
    if (!user || user.token_version !== (claims.v ?? 0)) throw new ApiError(401, 'Your session has ended. Please sign in again.');
    user.in_app = claims.app === true;
    req.user = user;
    if (user.must_change_password && !['/api/auth/me', '/api/auth/password'].includes(req.originalUrl.split('?')[0])) {
      throw new ApiError(403, 'Choose a new password first', { mustChangePassword: true });
    }
    requestContext.run({ userId: user.id }, next);
  } catch (error) {
    next(error);
  }
}
