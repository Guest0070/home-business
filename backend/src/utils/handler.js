import { can } from '../config/permissions.js';
import { ApiError } from './apiError.js';

/** Wraps an async route: return a value to send it as JSON, throw to send an error. */
export const handle = (work, status = 200) => async (req, res, next) => {
  try {
    const result = await work(req, res);
    if (!res.headersSent && result !== undefined) res.status(status).json(result);
  } catch (error) {
    next(error);
  }
};

export const allow = (...permissions) => (req, _res, next) => (
  permissions.some((p) => can(req.user, p)) ? next() : next(new ApiError(403, 'Your login is not allowed to do this. Ask the owner to change your role.'))
);
