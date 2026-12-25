import { ArrowLeft, Camera } from 'lucide-react';
import { useEffect, useMemo, useState } from 'react';
import { shrinkPhoto } from '../lib/api.js';
import { useLoad } from '../lib/hooks.js';
import { useFeedback } from '../ui.jsx';

/** Made once for each thing the driver sends, so the office can tell a repeat from a second expense. */
export const newRef = () => `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 12)}`;

/** Loads a list and keeps the last answer on the phone, to show when there is no signal. */
export function useKept(path, name, user) {
  const load = useLoad(path);
  const key = `tms_driver_keep_${name}`;
  const known = useMemo(() => { try { const k = JSON.parse(localStorage.getItem(key)); return k?.user === user ? k.data : null; } catch { return null; } }, [key, user]);
  useEffect(() => { if (load.data) try { localStorage.setItem(key, JSON.stringify({ user, data: load.data })); } catch { /* storage full or private window */ } }, [load.data, key, user]);
  return { ...load, data: load.data || known };
}

export function Screen({ title, t, children }) {
  return <><div className="drv-title"><a className="btn btn-plain" href="#/"><ArrowLeft size={22} aria-hidden />{t.back}</a><h1>{title}</h1></div>{children}</>;
}

/** One photo from the camera, made small, with a look at it before it goes. */
export function PhotoField({ label, again, remove, bad, value, onChange }) {
  const [url, setUrl] = useState(null);
  const [busy, setBusy] = useState(false);
  const { toast } = useFeedback();
  useEffect(() => { if (!value) { setUrl(null); return undefined; } const u = URL.createObjectURL(value); setUrl(u); return () => URL.revokeObjectURL(u); }, [value]);
  const take = async (event) => {
    const file = event.target.files[0];
    event.target.value = '';
    if (!file) return;
    setBusy(true);
    const small = await shrinkPhoto(file);
    setBusy(false);
    // Refused here, where a new one can still be taken, and not hours later by the office.
    if (!['image/jpeg', 'image/png', 'image/webp'].includes(small.type) || small.size > 6e6) toast(bad, 'red'); else onChange(small);
  };
  return (
    <div className="photo-field">
      {url && <img src={url} alt="" />}
      <label className="btn btn-plain big"><Camera size={24} aria-hidden />{url ? again : label}<input type="file" className="hidden-file" accept="image/*" capture="environment" disabled={busy} onChange={take} /></label>
      {url && <button type="button" className="btn btn-quiet" onClick={() => onChange(null)}>{remove}</button>}
    </div>
  );
}
