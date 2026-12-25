const num = (v) => Number(v || 0);
/** Half a paisa goes up, the same way the server rounds (backend/src/utils/money.js). */
export const toPaisa = (value) => Math.round(Number((num(value) * 100).toPrecision(15))) / 100;
export const money = (value) => `${num(value) < 0 ? '−' : ''}₹${Math.abs(num(value)).toLocaleString('en-IN', { maximumFractionDigits: 0 })}`;
export const moneyExact = (value) => `${num(value) < 0 ? '−' : ''}₹${Math.abs(num(value)).toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
/** ₹12.4 L, ₹1.06 Cr */
export const moneyShort = (value) => {
  const n = Math.abs(num(value));
  const sign = num(value) < 0 ? '−' : '';
  if (n >= 1e7) return `${sign}₹${(n / 1e7).toFixed(2)} Cr`;
  if (n >= 1e5) return `${sign}₹${(n / 1e5).toFixed(1)} L`;
  if (n >= 1e4) return `${sign}₹${(n / 1e3).toFixed(0)}k`;
  return money(value);
};
export const tons = (value, unit = true) => (value === null || value === undefined || value === '' ? '–' : `${num(value).toLocaleString('en-IN', { maximumFractionDigits: 3 })}${unit ? ' t' : ''}`);
export const number = (value, digits = 0) => (value === null || value === undefined ? '–' : num(value).toLocaleString('en-IN', { maximumFractionDigits: digits }));

const asDate = (text) => { const [y, m, d] = String(text).slice(0, 10).split('-').map(Number); return new Date(y, m - 1, d); };
export const today = () => new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date());
export const addDays = (text, n) => { const d = asDate(text); d.setDate(d.getDate() + n); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; };
export const date = (text) => {
  if (!text) return '–';
  const d = asDate(text);
  const sameYear = String(text).slice(0, 4) === today().slice(0, 4);
  return d.toLocaleDateString('en-IN', { day: 'numeric', month: 'short', ...(sameYear ? {} : { year: 'numeric' }) });
};
export const fullDate = (text) => (text ? asDate(text).toLocaleDateString('en-IN', { day: '2-digit', month: 'short', year: 'numeric' }) : '–');
export const dateTime = (value) => (value ? new Date(value).toLocaleString('en-IN', { day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit', timeZone: 'Asia/Kolkata' }) : '–');
export const since = (value) => {
  const minutes = Math.max(0, Math.round((Date.now() - new Date(value)) / 60000));
  if (minutes < 60) return `${minutes} min`;
  if (minutes < 48 * 60) return `${Math.round(minutes / 60)} h`;
  return `${Math.round(minutes / 1440)} days`;
};
export const words = (text) => { const t = String(text ?? '').replaceAll('_', ' '); return t.charAt(0).toUpperCase() + t.slice(1); };
export const route = (from, to) => [from, to].filter(Boolean).join(' to ') || 'Route not set';

export const stages = { planned: 'Planned', loading: 'Loading', in_transit: 'On the road', delivered: 'Delivered', closed: 'Closed', cancelled: 'Cancelled' };
export const papers = { insurance: 'Insurance', road_tax: 'Road tax', fitness: 'Fitness', all_india_permit: 'National permit', pollution_certificate: 'PUC', mining_certificate: 'Mining certificate' };
export const haltTypes = { breakdown: 'Breakdown', rto_stop: 'Stopped by RTO', loading_delay: 'Waiting to load', unloading_delay: 'Waiting to unload', other: 'Other reason' };

const ones = ['', 'One', 'Two', 'Three', 'Four', 'Five', 'Six', 'Seven', 'Eight', 'Nine', 'Ten', 'Eleven', 'Twelve', 'Thirteen', 'Fourteen', 'Fifteen', 'Sixteen', 'Seventeen', 'Eighteen', 'Nineteen'];
const tensWords = ['', '', 'Twenty', 'Thirty', 'Forty', 'Fifty', 'Sixty', 'Seventy', 'Eighty', 'Ninety'];
const below1000 = (n) => [n >= 100 ? `${ones[Math.floor(n / 100)]} Hundred` : '', n % 100 < 20 ? ones[n % 100] : `${tensWords[Math.floor((n % 100) / 10)]} ${ones[n % 10]}`].filter(Boolean).join(' ').trim();
/** Rupees in words, the Indian way, for invoices. */
export function amountInWords(value) {
  const paise = Math.round(num(value) * 100);
  let n = Math.floor(paise / 100);
  const parts = [];
  const crore = Math.floor(n / 1e7);
  if (crore) parts.push(`${crore >= 1000 ? amountInWords(crore).replace(/^Rupees | Only$/g, '') : below1000(crore)} Crore`);
  n %= 1e7;
  if (n >= 1e5) parts.push(`${below1000(Math.floor(n / 1e5))} Lakh`);
  n %= 1e5;
  if (n >= 1000) parts.push(`${below1000(Math.floor(n / 1000))} Thousand`);
  if (n % 1000) parts.push(below1000(n % 1000));
  return `Rupees ${parts.join(' ') || 'Zero'}${paise % 100 ? ` and ${below1000(paise % 100)} Paise` : ''} Only`;
}
