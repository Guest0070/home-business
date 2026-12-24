// What someone typed in a form that closed without being saved: a wrong tap on Back, a reload, a login that ran out.
// Kept in this tab only, for a day. Leaving a form on purpose throws it away.
const prefix = 'tms_form:';
const day = 86400000;
const hash = (text) => { let h = 5381; for (let i = 0; i < text.length; i += 1) h = (h * 33 + text.charCodeAt(i)) % 4294967296; return h.toString(36); };

/** The same form, opened for the same thing by the same person. When the thing itself has changed since, it is a different form. */
export const formKey = (userId, ...parts) => (userId ? { name: `${prefix}${userId}:${hash(JSON.stringify(parts))}`, about: JSON.stringify(parts) } : null);
export function readForm(key) {
  if (!key) return null;
  try { const d = JSON.parse(sessionStorage.getItem(key.name)); return d && d.about === key.about && Date.now() - d.at < day ? d.changes : null; } catch { return null; }
}
export function keepForm(key, initial, form, secret = []) {
  if (!key) return;
  const changes = Object.fromEntries(Object.entries(form).filter(([k, v]) => !secret.includes(k) && v !== initial[k]));
  try { if (Object.keys(changes).length) sessionStorage.setItem(key.name, JSON.stringify({ about: key.about, at: Date.now(), changes })); else sessionStorage.removeItem(key.name); } catch { /* storage full or private window */ }
}
export const forgetForm = (key) => { if (key) try { sessionStorage.removeItem(key.name); } catch { /* nothing to clear */ } };
/** Everything, or everything that is not this user's. */
export function forgetForms(exceptUser) {
  try { for (const name of Object.keys(sessionStorage)) if (name.startsWith(prefix) && !(exceptUser && name.startsWith(`${prefix}${exceptUser}:`))) sessionStorage.removeItem(name); } catch { /* private window */ }
}
