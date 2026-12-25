import { saveFile } from './phone.js';

const base = import.meta.env.VITE_API_URL
  || (import.meta.env.DEV ? `${window.location.protocol}//${window.location.hostname}:4000/api` : `${window.location.origin}/api`);
const tokenKey = 'tms_token';
let onSignedOut = () => {};
export const whenSignedOut = (fn) => { onSignedOut = fn; };
let onMustSet = () => {};
/** The owner made two-step sign in compulsory while this screen was open. */
export const whenSetupNeeded = (fn) => { onMustSet = fn; };

export const getToken = () => { try { return localStorage.getItem(tokenKey); } catch { return null; } };
export const setToken = (token) => { try { if (token) localStorage.setItem(tokenKey, token); else localStorage.removeItem(tokenKey); } catch { /* private window */ } };

/** Whose login the saved token is. Null when it cannot be read. */
const claims = () => { try { return JSON.parse(atob(getToken().split('.')[1].replaceAll('-', '+').replaceAll('_', '/'))); } catch { return {}; } };
export const tokenUser = () => claims().id || null;
/** This sign-in's own line in the list of devices. */
export const tokenSession = () => claims().s || null;

// A save whose answer never came may have reached the office. Pressing Save again within a few minutes
// sends the same id, so the server answers for the first one instead of making a second payment or trip.
const unanswered = new Map();
const newId = () => `${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}${Math.random().toString(36).slice(2)}`;
const describe = (path, body, form) => `${path} ${body ? JSON.stringify(body) : ''} ${form ? [...form].map(([k, v]) => (v instanceof File ? `${v.name}:${v.size}:${v.lastModified}` : `${k}=${v}`)).join() : ''}`;
// A half-dead signal can leave a request hanging for ever, and with it the button that was pressed.
const patience = (path, form) => (form || /backups|google|import|export/.test(path) ? 600000 : 45000);

async function request(path, { method = 'GET', body, form } = {}) {
  const token = getToken();
  let response;
  const same = method === 'POST' && describe(path, body, form);
  const before = same && unanswered.get(same);
  const id = before && Date.now() - before.at < 180000 ? before.id : newId();
  const lost = () => { if (same) unanswered.set(same, { id, at: Date.now() }); };
  const stop = new AbortController();
  const timer = setTimeout(() => stop.abort(), patience(path, form));
  try {
    response = await fetch(`${base}${path}`, {
      method,
      headers: { ...(token && { Authorization: `Bearer ${token}` }), ...(body && { 'Content-Type': 'application/json' }), ...(same && { 'X-Request-Id': id }) },
      body: form || (body ? JSON.stringify(body) : undefined),
      signal: stop.signal
    });
  } catch {
    lost();
    throw Object.assign(new Error('Cannot reach the server. Check the internet or office network and try again.'), { offline: true });
  } finally { clearTimeout(timer); }
  if (response.ok) { unanswered.delete(same); return response; }
  let data = null;
  try { data = await response.json(); } catch { /* not JSON */ }
  // Our server always explains itself. Anything else comes from a tunnel, proxy or Wi-Fi login page in between.
  const ours = typeof data?.message === 'string';
  if (!ours && response.status >= 500) lost(); else unanswered.delete(same);
  const error = new Error(data?.message || (response.status === 413 ? 'This file is too big to send. Take the photo again a little smaller.' : response.status >= 500 ? 'The office computer is not answering. It may be switched off.' : `The server refused the request (${response.status})`));
  error.status = response.status;
  error.offline = !ours;
  error.fields = data?.details?.fields || {};
  error.details = data?.details;
  if (response.status === 401 && ours && token && token === getToken() && !path.startsWith('/auth/login')) onSignedOut(error.message);
  if (data?.details?.mustSetTwoStep) onMustSet();
  throw error;
}

export const api = {
  get: async (path) => (await request(path)).json(),
  post: async (path, body = {}) => (await request(path, { method: 'POST', body })).json(),
  put: async (path, body) => (await request(path, { method: 'PUT', body })).json(),
  patch: async (path, body) => (await request(path, { method: 'PATCH', body })).json(),
  del: async (path) => (await request(path, { method: 'DELETE' })).json(),
  upload: async (path, file, fields = {}) => {
    const form = new FormData();
    Object.entries(fields).forEach(([key, value]) => { if (value !== undefined && value !== null) form.append(key, value); });
    form.append('file', file);
    return (await request(path, { method: 'POST', form })).json();
  },
  blob: async (path) => (await request(path)).blob(),
  download: async (path, filename) => {
    await saveFile(await (await request(path)).blob(), filename);
  }
};

export const queryString = (values) => {
  const params = new URLSearchParams(Object.entries(values).filter(([, v]) => v !== '' && v !== null && v !== undefined && v !== false));
  return params.size ? `?${params}` : '';
};

/** Phone photos are 5 to 10 MB. Shrink them so they upload on a weak signal. */
export async function shrinkPhoto(file, limit = 1600) {
  if (!file.type.startsWith('image/') || file.size < 400000) return file;
  try {
    const bitmap = await createImageBitmap(file, { imageOrientation: 'from-image' });
    const scale = Math.min(1, limit / Math.max(bitmap.width, bitmap.height));
    const canvas = Object.assign(document.createElement('canvas'), { width: Math.round(bitmap.width * scale), height: Math.round(bitmap.height * scale) });
    canvas.getContext('2d').drawImage(bitmap, 0, 0, canvas.width, canvas.height);
    const blob = await new Promise((done) => { canvas.toBlob(done, 'image/jpeg', 0.8); });
    return blob && blob.size < file.size ? new File([blob], `${file.name.replace(/\.\w+$/, '')}.jpg`, { type: 'image/jpeg' }) : file;
  } catch {
    return file;
  }
}
