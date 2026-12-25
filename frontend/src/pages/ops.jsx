import { Copy } from 'lucide-react';
import { useEffect, useState } from 'react';
import { api } from '../lib/api.js';
import { date } from '../lib/format.js';
import { copyText } from '../lib/phone.js';
import { Dialog, useFeedback } from '../ui.jsx';

/** The server writes some dates as 2026-12-28 inside a sentence. */
export const readable = (text) => String(text ?? '').replace(/\b\d{4}-\d\d-\d\d\b/g, (d) => date(d));

export function CopyButton({ text, what, children }) {
  const { toast } = useFeedback();
  const copy = async () => { try { await copyText(text); toast(`${what} copied`); } catch { toast('This browser did not allow copying', 'red'); } };
  return <button type="button" className="copy-btn" aria-label={`Copy ${what.toLowerCase()} ${text}`} title="Copy" onClick={copy}>{children ?? text}<Copy size={15} aria-hidden /></button>;
}

/**
 * Starts a trip. When papers are not in order the server answers 409 with what is missing:
 * the owner or a manager may give a reason and go on, anyone else is told whom to ask.
 */
export async function startTrip(send, { can, confirm, otherwise }) {
  try { return await send(); } catch (error) {
    const missing = error.details?.notReady;
    if (error.status !== 409 || !missing) throw error;
    if (!can('trips.approve')) throw Object.assign(new Error(`${readable(error.message)} Only the owner or a manager can allow it. ${otherwise}`), { status: 409 });
    const reason = await confirm({ title: 'This truck is not ready', body: `${readable(error.message)} You can still allow it. Your name and reason are kept with the trip.`, reason: 'Why may it go?', action: 'Allow and start', cancel: 'Do not start' });
    if (!reason) throw Object.assign(new Error(`Not started. ${readable(missing.join('. '))}.`), { status: 409 });
    return send(reason);
  }
}

/** A photo kept on the server. It needs the login, so it cannot be a plain image address. */
export function Photo({ file, label }) {
  const [url, setUrl] = useState('');
  const [failed, setFailed] = useState(false);
  const [open, setOpen] = useState(false);
  useEffect(() => {
    let made = '';
    let live = true;
    api.blob(`/files/${file.id}`).then((blob) => { if (live) { made = URL.createObjectURL(blob); setUrl(made); } }).catch(() => { if (live) setFailed(true); });
    return () => { live = false; if (made) URL.revokeObjectURL(made); };
  }, [file.id]);
  if (failed) return <span className="quiet">The photo could not be loaded.</span>;
  return <>
    <button type="button" className="photo" aria-label={`Open photo: ${label}`} onClick={() => setOpen(true)} disabled={!url}>{url && <img src={url} alt="" />}</button>
    {open && <Dialog title={label} wide onClose={() => setOpen(false)}><img className="viewer" src={url} alt={label} /></Dialog>}
  </>;
}
