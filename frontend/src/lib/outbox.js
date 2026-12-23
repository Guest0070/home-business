import { useCallback, useEffect, useState } from 'react';
import { api } from './api.js';
import { sharePending } from './phone.js';

// Driver updates go here first and leave in order, so a trip can be finished with no signal at all.
// They sit in IndexedDB because photos do not fit in ordinary browser storage.
let opening;
const database = () => {
  opening ??= new Promise((done, fail) => {
    const request = indexedDB.open('tms_outbox', 1);
    request.onupgradeneeded = () => request.result.createObjectStore('jobs', { keyPath: 'id', autoIncrement: true });
    request.onsuccess = () => done(request.result);
    request.onerror = () => { opening = undefined; fail(request.error); };
  });
  return opening;
};
async function store(mode, work) {
  const db = await database();
  return new Promise((done, fail) => {
    const change = db.transaction('jobs', mode);
    const request = work(change.objectStore('jobs'));
    change.oncomplete = () => done(request.result);
    change.onabort = () => fail(change.error);
  });
}
const waiting = async (user) => (await store('readonly', (s) => s.getAll())).filter((job) => job.user === user);
const send = (job) => (job.file ? api.upload(job.path, new File([job.file], job.fileName, { type: job.file.type }), job.body) : api.post(job.path, { ...job.body, at: job.at }));
// No answer, a sleeping server or an ended session: keep it. Anything else is the office saying no.
const keep = (error) => !error.status || error.status >= 500 || [401, 408, 429].includes(error.status);

export function useOutbox(user, { onSent, onRefused }) {
  const [jobs, setJobs] = useState([]);
  const refresh = useCallback(async () => { const list = await waiting(user).catch(() => []); setJobs(list); sharePending(list.length); return list; }, [user]);
  const flush = useCallback(async () => {
    const run = async () => {
      let sent = 0;
      for (const job of await waiting(user).catch(() => [])) {
        try { await send(job); sent += 1; } catch (error) {
          if (keep(error)) break;
          onRefused(error.message);
        }
        await store('readwrite', (s) => s.delete(job.id));
      }
      if (sent) await onSent();
      return (await refresh()).length;
    };
    // Two open tabs must not send the same update side by side.
    return navigator.locks ? navigator.locks.request('tms_outbox', run) : run();
  }, [user, refresh, onSent, onRefused]);
  /** Returns true when it reached the office now, false when it is waiting for signal. */
  const add = useCallback(async (path, body = {}, file = null) => {
    const job = { user, path, body, at: new Date().toISOString(), ...(file && { file, fileName: file.name }) };
    try { await store('readwrite', (s) => s.add(job)); } catch { await send(job); await onSent(); return true; }
    return (await flush()) === 0;
  }, [user, flush, onSent]);
  useEffect(() => {
    refresh().then(flush);
    const timer = setInterval(flush, 30000);
    window.addEventListener('online', flush);
    return () => { clearInterval(timer); window.removeEventListener('online', flush); };
  }, [refresh, flush]);
  return { jobs, add, flush };
}

/** Shows the trip as the driver left it, before the office has heard. */
export function withWaiting(data, jobs) {
  if (!data || !jobs.length) return data;
  let current = data.current.map((t) => ({ ...t }));
  let recent = data.recent;
  for (const job of jobs) {
    const [, id, kind, more] = job.path.match(/^\/me\/trips\/([^/]+)\/(status|halt|photo)(\/end)?$/) || [];
    const trip = current.find((t) => t.id === id);
    if (!trip) continue;
    if (kind === 'photo') trip.photos += 1;
    else if (kind === 'halt') trip.halt = more ? null : { halt_type: job.body.halt_type, started_at: job.at };
    else {
      Object.assign(trip, job.body);
      if (job.body.status === 'delivered') { current = current.filter((t) => t !== trip); recent = [trip, ...recent]; }
    }
  }
  return { ...data, current, recent };
}
