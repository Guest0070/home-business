// "Remember this device": the server's proof that this browser passed the second step, kept for each login name.
const key = 'tms_trust';
const name = (login) => String(login || '').trim().toLowerCase();
const all = () => { try { return JSON.parse(localStorage.getItem(key)) || {}; } catch { return {}; } };
export const trustOf = (login) => all()[name(login)];
export function keepTrust(login, trust) {
  const list = all();
  if (trust) list[name(login)] = trust; else delete list[name(login)];
  try { localStorage.setItem(key, JSON.stringify(list)); } catch { /* private window: it asks for a code next time */ }
}
export const anyTrust = () => Object.keys(all()).length > 0;
