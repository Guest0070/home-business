import { CheckCheck, FileText } from 'lucide-react';
import { useEffect, useState } from 'react';
import { api } from '../lib/api.js';
import { date } from '../lib/format.js';
import { sendFile, shareWay } from '../lib/phone.js';
import { Button, Dialog, Notice, useFeedback } from '../ui.jsx';
import './papers.css';

const indianDay = (at) => new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date(at));
const line = (s) => `${s.kind === 'bundle' ? 'Sent with slips' : s.kind === 'reminder' ? 'Reminder sent' : 'Sent'} on ${date(indianDay(s.sent_at))}${s.sent_by ? ` by ${s.sent_by}` : ''}${s.sent_to ? ` to ${s.sent_to}` : ''}`;
/** Answers “you never sent it”: the newest one in full, older ones on request. */
export function SentLine({ sends }) {
  if (!sends?.length) return null;
  return <div className="sent no-print"><CheckCheck size={16} aria-hidden /><span>{line(sends[0])}</span>{sends.length > 1 && <details><summary>{sends.length - 1} more</summary><ul>{sends.slice(1).map((s) => <li key={s.sent_at}>{line(s)}</li>)}</ul></details>}</div>;
}
export const fileSize = (bytes) => (bytes < 1e6 ? `${Math.max(1, Math.round(bytes / 1000))} KB` : `${(bytes / 1e6).toFixed(1)} MB`);

const hints = {
  sheet: 'Your phone will ask where to send it. Choose WhatsApp, then the person.',
  app: 'Your phone will ask where to send it. Choose WhatsApp, then the person.',
  open: 'The file opens on your phone. Use its share button and choose WhatsApp. A newer version of the app does this in one step.',
  web: 'The file is saved to Downloads and WhatsApp opens with the message typed. Attach the file there.'
};
/** Sends one paper. The file loads while the person looks at the message, because a phone only shares straight after a tap. */
export function SendDialog({ path, name, kind, id, title, to, phone, message, onClose, onSent }) {
  const [file, setFile] = useState(null);
  const [problem, setProblem] = useState('');
  const [attempts, setAttempts] = useState(0);
  const [form, setForm] = useState({ to: to || '', phone: phone || '', text: message });
  const [asking, setAsking] = useState(false);
  const [busy, setBusy] = useState(false);
  const { toast } = useFeedback();
  useEffect(() => {
    let here = true;
    setProblem('');
    api.blob(path).then((b) => here && setFile(new File([b], `${name.replace(/[^\w.\- ]+/g, '-')}.pdf`, { type: 'application/pdf' })))
      .catch((error) => here && setProblem(error.status || error.offline ? error.message : 'The file did not arrive whole. Try again.'));
    return () => { here = false; };
  }, [path, name, attempts]);
  const record = async () => {
    setBusy(true);
    setProblem('');
    try { await api.post('/papers/sent', { kind, id, to: form.to.trim().slice(0, 160) }); toast('Noted as sent'); onSent(); } catch (error) { setAsking(true); setProblem(`Sent, but it could not be noted here. ${error.message}`); setBusy(false); }
  };
  const send = async () => {
    setProblem('');
    try {
      const done = await sendFile(file, form);
      if (done) await record(); else if (done === null) setAsking(true);
    } catch (error) { setProblem(error.message); }
  };
  const field = (key, label, extra) => <label className="field"><span>{label}</span><input value={form[key]} onChange={(e) => setForm({ ...form, [key]: e.target.value })} {...extra} /></label>;
  const way = file && shareWay(file);
  return (
    <Dialog title={title} onClose={onClose} foot={<><Notice>{problem}</Notice>{asking
      ? <><Button disabled={busy} onClick={onClose}>Not sent</Button><Button onClick={send} disabled={busy}>Open again</Button><Button kind="primary" busy={busy} onClick={record}>Yes, it is sent</Button></>
      : <><Button onClick={onClose}>Cancel</Button>{problem && !file ? <Button kind="primary" onClick={() => setAttempts(attempts + 1)}>Try again</Button> : <Button kind="primary" busy={!file || busy} onClick={send}>Send on WhatsApp</Button>}</>}</>}>
      <div className="send-file"><FileText size={20} aria-hidden /><span>{name}.pdf<small>{file ? fileSize(file.size) : problem ? 'Not ready' : 'Getting it ready…'}</small></span></div>
      {asking ? <p>Did it go out? Say yes only after you pressed send in WhatsApp. The date and your name are then kept with this paper.</p> : (
        <div className="send-form">
          {field('to', 'Who gets it', { maxLength: 160 })}
          {way === 'web' && field('phone', 'WhatsApp number', { inputMode: 'tel', maxLength: 40, placeholder: 'Leave blank to choose in WhatsApp' })}
          <label className="field"><span>Message</span><textarea rows={3} value={form.text} maxLength={1000} onChange={(e) => setForm({ ...form, text: e.target.value })} /></label>
          {way && <p className="quiet">{hints[way]}</p>}
        </div>)}
    </Dialog>
  );
}
