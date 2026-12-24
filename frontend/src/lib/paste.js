// Reads rows copied from Excel, a website or a message. The columns can be in any order.

// Excel puts tabs between columns. Without them commas separate, so the ones inside an amount like 12,500 come out first.
const cellsOf = (line) => (line.includes('\t') ? line.split('\t') : line.replace(/(^|[\s,;₹.])(\d{1,3}(?:,\d{2,3})*,\d{3})(?!\d)/g, (_all, before, n) => before + n.replaceAll(',', '')).split(/\s*[,;]\s*|\s{2,}/));
const rowsOf = (text) => text.split('\n').map((line) => cellsOf(line).map((c) => c.trim())).filter((c) => c.length >= 3 && c.some((x) => /\d/.test(x)));
const truckIn = (c) => (/^[A-Z]{2}[\s-]?\d{1,2}[\s-]?[A-Z]{0,3}[\s-]?\d{3,4}$/i.test(c) ? c.toUpperCase() : '');
const dateIn = (c) => {
  const d = c.match(/^(\d{1,2})[/.-](\d{1,2})[/.-](\d{4}|\d{2})(?!\d)/);
  return d ? `${d[3].length === 2 ? '20' : ''}${d[3]}-${d[2].padStart(2, '0')}-${d[1].padStart(2, '0')}` : /^\d{4}-\d{2}-\d{2}/.test(c) ? c.slice(0, 10) : '';
};
const plain = (c) => c.replace(/₹|rs\.?|ltrs?\.?|lit(?:re|er)?s?\.?|[,\s]|\/-?$/gi, '');
const amountIn = (cell) => { const n = plain(cell); return /^\d{2,7}(\.\d+)?$/.test(n) ? n : ''; };

export const readChallans = (text) => rowsOf(text).map((cells) => {
  const row = { challan_no: '', vehicle_no: '', offence_date: '', amount: '', offence: '' };
  for (const c of cells) {
    if (!row.vehicle_no && truckIn(c)) row.vehicle_no = truckIn(c);
    else if (!row.offence_date && dateIn(c)) row.offence_date = dateIn(c);
    else if (!row.amount && amountIn(c)) row.amount = amountIn(c);
    else if (!row.challan_no && /\d/.test(c) && /^[\w/-]{5,}$/.test(c)) row.challan_no = c;
    else if (!row.offence) row.offence = c;
  }
  return row;
});

/** Diesel slips: date, truck, litres, amount, slip number, and perhaps the rate. Litres and amount are told apart by the price of a litre. */
export const readSlips = (text) => {
  const lines = rowsOf(text);
  const seen = new Map(); // the price of a litre is the same on many rows, the litres are not
  for (const c of lines.flat()) { const n = Number(plain(c)); if (n) seen.set(n, (seen.get(n) || 0) + 1); }
  return lines.map((cells) => {
  const row = { entry_date: '', vehicle_no: '', litres: '', amount: '', bill_no: '' };
  const rest = [];
  for (const c of cells) {
    if (!row.vehicle_no && truckIn(c)) row.vehicle_no = truckIn(c);
    else if (!row.entry_date && dateIn(c)) row.entry_date = dateIn(c);
    else if (c) rest.push(c);
  }
  const numbers = rest.map((c, at) => ({ at, n: /^\d+(\.\d+)?$/.test(plain(c)) ? Number(plain(c)) : 0 })).filter((x) => x.n > 0);
  let best = null;
  for (const l of numbers) for (const a of numbers) {
    const price = a.n / l.n;
    if (l === a || price < 60 || price > 160) continue;
    // A third number that is exactly the price settles it. Then neither litres nor rate can be mistaken for the slip number.
    const rate = numbers.find((r) => r !== l && r !== a && Math.abs(r.n - price) < 0.6);
    // 80 x 94.5 = 7560 also reads as 94.5 x 80. The number that repeats is the price; otherwise litres come first.
    const swapped = rate && ((seen.get(rate.n) - seen.get(l.n)) || rate.at - l.at) < 0;
    const score = (rate ? 1000 : 0) - (swapped ? 500 : 0) - (l.at > a.at ? 10 : 0) + a.at;
    if (!best || score > best.score) best = { l, a, rate, score };
  }
  const used = new Set();
  if (best) { row.litres = String(best.l.n); row.amount = String(best.a.n); [best.l, best.a, best.rate].forEach((x) => x && used.add(x.at)); } else if (numbers.length) { const a = numbers.at(-1); row.amount = String(a.n); used.add(a.at); }
  row.bill_no = rest.find((c, at) => !used.has(at) && /\d/.test(c) && /^[\w/-]{1,40}$/.test(c)) || '';
  return row;
  }).filter((r) => r.vehicle_no || r.entry_date);
};
