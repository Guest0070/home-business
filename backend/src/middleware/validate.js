import { z } from 'zod';
import { ApiError } from '../utils/apiError.js';

const plainWords = {
  invalid_type: (i) => (i.input === undefined || i.input === null || Number.isNaN(i.input) && i.expected !== 'number' ? 'This is required' : ['number', 'int'].includes(i.expected) ? (i.expected === 'int' ? 'Enter a whole number' : 'Enter a number') : 'This value cannot be read'),
  invalid_value: (i) => (i.input === undefined || i.input === '' ? 'This is required' : 'Choose one from the list'),
  invalid_union: () => 'This value cannot be read',
  too_small: (i) => (i.origin === 'string' ? `At least ${i.minimum} characters` : i.origin === 'array' ? `At least ${i.minimum}` : `Must be ${i.inclusive ? 'at least' : 'more than'} ${i.minimum}`),
  too_big: (i) => (i.origin === 'string' ? `Up to ${i.maximum} characters` : i.origin === 'array' ? `Up to ${i.maximum} at a time` : `Must be ${i.maximum} or less`)
};
z.config({ customError: (issue) => plainWords[issue.code]?.(issue) });

export function validate(schema) {
  return (req, _res, next) => {
    const parsed = schema.safeParse({ body: req.body ?? {}, query: req.query ?? {}, params: req.params ?? {} });
    if (!parsed.success) {
      const fields = {};
      for (const issue of parsed.error.issues) {
        const key = issue.path.slice(1).join('.') || 'form';
        fields[key] ??= issue.message;
      }
      const [first, message] = Object.entries(fields)[0];
      return next(new ApiError(400, first.startsWith('eway') ? message : `${first.replaceAll('_', ' ').replace(/ id$/, '')}: ${message}`, { fields }));
    }
    req.body = parsed.data.body;
    req.query = parsed.data.query;
    req.params = parsed.data.params;
    next();
  };
}
