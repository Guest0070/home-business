const base = import.meta.env.VITE_API_URL
  || (import.meta.env.DEV ? `${window.location.protocol}//${window.location.hostname}:4000/api` : `${window.location.origin}/api`);
const tokenKey = 'tms_token';
let onSignedOut = () => {};
export const whenSignedOut = (fn) => { onSignedOut = fn; };

export const getToken = () => { try { return localStorage.getItem(tokenKey); } catch { return null; } };
export const setToken = (token) => { try { if (token) localStorage.setItem(tokenKey, token); else localStorage.removeItem(tokenKey); } catch { /* private window */ } };

async function request(path, { method = 'GET', body, form } = {}) {
  const token = getToken();
  let response;
  try {
    response = await fetch(`${base}${path}`, {
      method,
      headers: { ...(token && { Authorization: `Bearer ${token}` }), ...(body && { 'Content-Type': 'application/json' }) },
      body: form || (body ? JSON.stringify(body) : undefined)
    });
  } catch {
    throw new Error('Cannot reach the server. Check the internet or office network and try again.');
  }
  if (response.ok) return response;
  let data = null;
  try { data = await response.json(); } catch { /* not JSON */ }
  const error = new Error(data?.message || `The server refused the request (${response.status})`);
  error.status = response.status;
  error.fields = data?.details?.fields || {};
  error.details = data?.details;
  if (response.status === 401 && token && path !== '/auth/login') onSignedOut(error.message);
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
    Object.entries(fields).forEach(([key, value]) => form.append(key, value));
    form.append('file', file);
    return (await request(path, { method: 'POST', form })).json();
  },
  blob: async (path) => (await request(path)).blob(),
  download: async (path, filename) => {
    const url = URL.createObjectURL(await (await request(path)).blob());
    const link = Object.assign(document.createElement('a'), { href: url, download: filename });
    document.body.append(link);
    link.click();
    link.remove();
    setTimeout(() => URL.revokeObjectURL(url), 10000);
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
