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
      `SELECT u.id, u.name, u.email, u.phone, u.role, u.driver_id, u.must_change_password, u.token_version, u.totp_on, s.id AS session_id, s.ended_at, s.last_seen_at,
         u.role IN ('admin', 'accountant') AND NOT u.totp_on AND (SELECT require_two_step FROM company_settings) AS must_set_two_step
       FROM users u LEFT JOIN user_sessions s ON s.id = $2 AND s.user_id = u.id WHERE u.id = $1 AND u.is_active`,
      [claims.id, claims.s || null]
    );
    const user = result.rows[0];
    if (claims.t || !user || (claims.s && (!user.session_id || user.ended_at)) || user.token_version !== (claims.v ?? 0)) throw new ApiError(401, 'Your session has ended. Please sign in again.');
    user.in_app = claims.app === true;
    if (user.session_id && Date.now() - user.last_seen_at.getTime() > 10 * 60000) query('UPDATE user_sessions SET last_seen_at = NOW(), ip = $2 WHERE id = $1', [user.session_id, String(req.ip || '').slice(0, 60)]).catch(() => {});
    req.user = user;
    if (user.must_change_password && !['/api/auth/me', '/api/auth/password'].includes(req.originalUrl.split('?')[0])) {
      throw new ApiError(403, 'Choose a new password first', { mustChangePassword: true });
    }
    if (user.must_set_two_step && !req.originalUrl.startsWith('/api/auth/')) throw new ApiError(403, 'Set up two-step sign in first', { mustSetTwoStep: true });
    requestContext.run({ userId: user.id }, next);
  } catch (error) {
    next(error);
  }
}
