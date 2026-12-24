const months = { jan: 1, feb: 2, mar: 3, apr: 4, may: 5, jun: 6, jul: 7, aug: 8, sep: 9, oct: 10, nov: 11, dec: 12 };

/** Plain text of an Excel cell, whatever Excel stored there (formula, rich text, link, date). */
export function normaliseText(value) {
  if (value === null || value === undefined) return '';
  if (value instanceof Date) return Number.isNaN(value.getTime()) ? '' : value.toISOString().slice(0, 10);
  if (typeof value === 'object') {
    if (value.richText) return value.richText.map((part) => part.text).join('').trim();
    if ('result' in value) return normaliseText(value.result);
    if (value.text !== undefined) return normaliseText(value.text);
    if (value.error) return String(value.error); // #REF! and friends must be seen, not read as blank
    if (value.formula || value.sharedFormula) return '';
  }
  return String(value).trim();
}

/** Accepts 2026-12-23, 23/12/2026, 23-12-26, 23 Dec 2026. Day always comes before month. */
export function parseDateText(value) {
  const text = normaliseText(value);
  if (!text) return null;
  let year; let month; let day;
  let match = text.match(/^(\d{4})-(\d{1,2})-(\d{1,2})(?:[T ].*)?$/);
  if (match) [, year, month, day] = match;
  else if ((match = text.match(/^(\d{1,2})[/.\- ](\d{1,2})[/.\- ](\d{4}|\d{2})(?: .*)?$/))) [, day, month, year] = match;
  else if ((match = text.match(/^(\d{1,2})[/.\- ]([a-z]{3})[a-z]*[/.\- ,]+(\d{4}|\d{2})$/i))) {
    [, day, month, year] = match;
    month = months[month.toLowerCase()];
  }
  if (year && String(year).length === 2) year = `20${year}`;
  const iso = `${year}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
  const date = new Date(`${iso}T00:00:00Z`);
  if (!match || Number.isNaN(date.getTime()) || date.toISOString().slice(0, 10) !== iso) {
    throw new Error('must be a date like 23/12/2026');
  }
  return iso;
}
