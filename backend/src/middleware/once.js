// When an answer is lost on a weak signal, the person presses Save again. The screen then
// sends the same request id, and gets the first answer instead of a second payment or trip.
const answers = new Map();
const keepMs = 15 * 60 * 1000;

export function once(req, res, next) {
  const key = req.headers['x-request-id'];
  if (req.method !== 'POST' || !key || key.length > 80) { next(); return; }
  const id = `${req.user.id} ${req.originalUrl} ${key}`;
  const earlier = answers.get(id);
  if (earlier) {
    earlier.answer.then((first) => { if (first) res.status(first.status).json(first.body); else next(); });
    return;
  }
  for (const [old, entry] of answers) { if (Date.now() - entry.at < keepMs) break; answers.delete(old); }
  let done;
  answers.set(id, { at: Date.now(), answer: new Promise((resolve) => { done = resolve; }) });
  const json = res.json.bind(res);
  res.json = (body) => {
    if (res.statusCode < 400) done({ status: res.statusCode, body });
    else { answers.delete(id); done(null); }
    return json(body);
  };
  next();
}
