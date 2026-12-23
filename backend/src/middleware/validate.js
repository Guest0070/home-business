import { ApiError } from '../utils/apiError.js';

export function validate(schema) {
  return (req, _res, next) => {
    const parsed = schema.safeParse({ body: req.body ?? {}, query: req.query ?? {}, params: req.params ?? {} });
    if (!parsed.success) {
      const fields = {};
      for (const issue of parsed.error.issues) {
        const key = issue.path.slice(1).join('.') || 'form';
        fields[key] ??= issue.message === 'Required' ? 'This is required' : issue.message;
      }
      const [first, message] = Object.entries(fields)[0];
      return next(new ApiError(400, `${first.replaceAll('_', ' ').replace(/ id$/, '')}: ${message}`, { fields }));
    }
    req.body = parsed.data.body;
    req.query = parsed.data.query;
    req.params = parsed.data.params;
    next();
  };
}
