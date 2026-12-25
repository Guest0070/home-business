// The small part of Express that this server uses, without a network.
import { Buffer } from 'buffer';
const layerFor = (path, whole) => {
  if (!path || path === '/') return { test: (p) => (whole ? (p === '/' ? {} : null) : {}), cut: '' };
  if (path === '*') return { test: () => ({}), cut: '' };
  const names = [];
  const source = path.replace(/:(\w+)/g, (_, n) => { names.push(n); return '([^/]+)'; });
  const re = new RegExp(`^${source}${whole ? '/?$' : '(?=/|$)'}`);
  return { test: (p) => { const m = p.match(re); return m && { params: Object.fromEntries(names.map((n, i) => [n, decodeURIComponent(m[i + 1])])), cut: whole ? '' : m[0] }; } };
};
export function Router() {
  const layers = [];
  const router = (req, res, done) => {
    let i = 0;
    const saved = { path: req.path, params: req.params };
    const next = (error) => {
      req.path = saved.path; req.params = saved.params;
      const layer = layers[i];
      i += 1;
      if (!layer) return done(error);
      if (layer.method && layer.method !== req.method) return next(error);
      const hit = layer.match.test(req.path);
      if (!hit) return next(error);
      if (hit.params) req.params = layer.method ? hit.params : saved.params;
      if (hit.cut) req.path = req.path.slice(hit.cut.length) || '/';
      let k = 0;
      const step = (problem) => {
        const work = layer.handlers[k];
        k += 1;
        if (!work) return next(problem);
        const handles = work.length === 4;
        if (Boolean(problem) !== handles) return step(problem);
        try { return handles ? work(problem, req, res, step) : work(req, res, step); } catch (thrown) { return step(thrown); }
      };
      return step(error);
    };
    return next();
  };
  const add = (method) => (path, ...handlers) => {
    if (typeof path === 'function') { handlers.unshift(path); path = ''; }
    if (Array.isArray(path)) { path.forEach((one) => router[method.toLowerCase() || 'use'](one, ...handlers)); return router; }
    layers.push({ method, match: layerFor(path, Boolean(method)), handlers: handlers.flat() });
    return router;
  };
  router.use = add('');
  for (const m of ['get', 'post', 'put', 'patch', 'delete']) router[m] = add(m.toUpperCase());
  return router;
}
class Response {
  constructor(done) { this.done = done; this.statusCode = 200; this.headers = {}; this.parts = []; this.headersSent = false; }
  status(code) { this.statusCode = code; return this; }
  setHeader(name, value) { this.headers[name.toLowerCase()] = String(value); return this; }
  set(name, value) { return this.setHeader(name, value); }
  type(value) { return this.setHeader('content-type', value === 'html' ? 'text/html' : value); }
  write(part) { this.headersSent = true; this.parts.push(typeof part === 'string' ? Buffer.from(part) : part); return true; }
  end(part) { if (part) this.write(part); this.headersSent = true; this.done({ status: this.statusCode, headers: this.headers, body: Buffer.concat(this.parts) }); }
  json(value) { if (!this.headers['content-type']) this.type('application/json'); this.end(JSON.stringify(value)); }
  send(value) { if (value !== null && typeof value === 'object' && !(value instanceof Uint8Array)) this.json(value); else this.end(value ?? ''); }
  redirect() { this.status(400).json({ message: 'This works in the installed app, not in the demo.' }); }
  destroy() { this.done({ status: 500, headers: {}, body: Buffer.alloc(0) }); }
}
export default function express() {
  const app = Router();
  Object.assign(app, { disable() {}, set() {}, listen() {} });
  /** Takes a plain description of a request and resolves with the answer. */
  app.answer = ({ method, url, headers = {}, body, file }) => new Promise((resolve) => {
    const at = new URL(url, 'http://demo');
    const req = { method, url: at.pathname + at.search, originalUrl: at.pathname + at.search, path: at.pathname, query: Object.fromEntries(at.searchParams), params: {}, headers, body, demoFile: file, ip: '127.0.0.1', protocol: 'https', socket: { remoteAddress: '127.0.0.1' }, get: (n) => headers[n.toLowerCase()], is: () => Boolean(file), on() {} };
    app(req, new Response(resolve), (error) => resolve({ status: 500, headers: { 'content-type': 'application/json' }, body: Buffer.from(JSON.stringify({ message: error?.message || 'Not found' })) }));
  });
  return app;
}
const skip = () => (_req, _res, next) => next();
express.json = skip; express.static = skip;
