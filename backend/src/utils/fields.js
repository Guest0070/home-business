import { z } from 'zod';

const blankToUndefined = (value) => (value === '' || value === null ? undefined : value);
const realDate = (text) => {
  const date = new Date(`${text}T00:00:00Z`);
  return !Number.isNaN(date.getTime()) && date.toISOString().slice(0, 10) === text;
};

// Slips like 0026 or 2126 would land in the wrong financial year.
const sensibleYear = (text) => text >= '1950' && text < '2100';

// Blank form fields arrive as ''. Optional fields treat that as "not given" and store NULL.
export const f = {
  uuid: () => z.guid('Choose one from the list'),
  optUuid: () => z.preprocess(blankToUndefined, z.guid('Choose one from the list').optional()),
  date: () => z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Enter a date').refine(realDate, 'That date does not exist').refine(sensibleYear, 'Check the year'),
  optDate: () => z.preprocess(blankToUndefined, z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Enter a date').refine(realDate, 'That date does not exist').refine(sensibleYear, 'Check the year').optional()),
  text: (max = 160, min = 1) => z.string().trim().min(min, 'This is required').max(max),
  optText: (max = 2000) => z.preprocess(blankToUndefined, z.string().trim().max(max).optional()),
  amount: () => z.preprocess(blankToUndefined, z.coerce.number({ error: 'Enter an amount' }).positive('Must be more than zero').max(1e10)),
  optNumber: (min = 0, max = 1e10) => z.preprocess(blankToUndefined, z.coerce.number().min(min).max(max).optional()),
  number0: () => z.preprocess((v) => blankToUndefined(v) ?? 0, z.coerce.number().min(0).max(1e10)),
  bool: (fallback = false) => z.boolean().optional().default(fallback),
  gstin: () => z.preprocess((v) => (typeof v === 'string' ? v.trim().toUpperCase() || undefined : blankToUndefined(v)),
    z.string().regex(/^\d{2}[A-Z]{5}\d{4}[A-Z][1-9A-Z]Z[0-9A-Z]$/, 'GSTIN should be 15 characters, like 22AAAAA0000A1Z5').optional()),
  stateCode: () => z.preprocess(blankToUndefined, z.string().regex(/^\d{2}$/, 'Two digits, like 22').optional())
};

export const body = (shape) => z.object({ body: z.object(shape), query: z.object({}).passthrough(), params: z.object({}).passthrough() });
export const idParam = z.object({
  body: z.any().optional(), query: z.object({}).passthrough(), params: z.object({ id: z.guid() }).passthrough()
});
