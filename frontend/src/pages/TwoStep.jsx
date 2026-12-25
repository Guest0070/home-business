import { useEffect, useState } from 'react';
import { api } from '../lib/api.js';
import { dateTime } from '../lib/format.js';
import { useLoad, useSession } from '../lib/hooks.js';
import { copyText, inApp } from '../lib/phone.js';
import { Button, Dialog, FormDialog, Loaded, Notice, Panel, Table, Tag, useFeedback } from '../ui.jsx';
import './TwoStep.css';

export const codeBox = { name: 'code', inputMode: 'numeric', autoComplete: 'one-time-code', autoCapitalize: 'none', spellCheck: false, maxLength: 20, required: true };

/** The printed page is built inside its own frame, so it looks the same from Settings and from the full setup page. */
function printCodes(codes, who) {
  const frame = document.createElement('iframe');
  frame.style.cssText = 'position:fixed;width:0;height:0;border:0;right:0;bottom:0';
  document.body.append(frame);
  const d = frame.contentDocument;
  const add = (tag, text, style = '') => { const n = d.createElement(tag); n.textContent = text; n.style.cssText = style; d.body.append(n); };
  d.body.style.cssText = 'font:15px sans-serif;padding:24px';
  d.title = 'Printed sign-in codes';
  add('h1', 'Printed codes for Coal TMS', 'font-size:20px');
  add('p', `${who}, ${dateTime(new Date())}`);
  add('p', 'Use one of these when the phone with your codes is lost or broken. Each code works once. Cross it out after use.');
  for (const [i, c] of codes.entries()) add('p', `${i + 1}.   ${c}`, 'font:18px monospace;margin:9px 0');
  frame.contentWindow.focus();
  frame.contentWindow.print();
  setTimeout(() => frame.remove(), 60000);
}

export function PrintedCodes({ codes, who }) {
  const [said, setSaid] = useState('');
  const copy = async () => { try { await copyText(codes.join('\n')); setSaid('Copied'); } catch { setSaid('Copying is not allowed here. Write them down.'); } };
  return (
    <div className="stack">
      <p>These ten codes let you in when your phone is lost. Each works once. <strong>They are shown only now.</strong> Keep them on paper, away from the phone.</p>
      <ol className="codes">{codes.map((c) => <li key={c}><code>{c}</code></li>)}</ol>
      <div className="actions"><Button onClick={copy}>Copy codes</Button>{!inApp && <Button onClick={() => printCodes(codes, who)}>Print codes</Button>}<span role="status" className="quiet">{said}</span></div>
    </div>
  );
}

/** Scan, type the first code, then the ten printed codes. `onDone` runs after the person has seen them. */
export function SetupSteps({ who, onCodes, onDone, onCancel, cancelLabel = 'Cancel' }) {
  const [start, setStart] = useState(null);
  const [codes, setCodes] = useState(null);
  const [problem, setProblem] = useState('');
  const [busy, setBusy] = useState(false);
  const [said, setSaid] = useState('');
  const [turn, setTurn] = useState(0);
  useEffect(() => {
    let live = true;
    api.post('/auth/two-step/start').then((r) => { if (live) { setStart(r); setProblem(''); } }).catch((error) => { if (live) setProblem(error.message); });
    return () => { live = false; };
  }, [turn]);
  const finish = async (event) => {
    event.preventDefault();
    const { code, password } = Object.fromEntries(new FormData(event.target));
    setBusy(true); setProblem('');
    try { setCodes((await api.post('/auth/two-step/finish', { code: code.replace(/\s/g, ''), password })).codes); onCodes?.(); } catch (error) { setProblem(error.message); }
    setBusy(false);
  };
  if (codes) return <div className="stack"><Notice tone="green">Two-step sign in is on.</Notice><PrintedCodes codes={codes} who={who} /><Button kind="primary" onClick={onDone}>I have kept the codes</Button></div>;
  return (
    <form className="stack two-step" onSubmit={finish}>
      <Notice>{problem}</Notice>
      {!start && (problem ? <Button onClick={() => setTurn(turn + 1)}>Try again</Button> : <p className="quiet">Getting your picture ready…</p>)}
      {start && <>
        <p><b>1.</b> Install an authenticator app on your phone. Google Authenticator and Microsoft Authenticator are free.</p>
        <p><b>2.</b> In that app press the plus sign and scan this picture.</p>
        <img src={start.image} alt="Picture to scan with the authenticator app" />
        <div><p className="quiet">If you cannot scan it, choose “Enter a setup key” in the app and type this:</p><div className="secret"><code>{start.secret.match(/.{1,4}/g).join(' ')}</code><Button onClick={async () => { try { await copyText(start.secret); setSaid('Copied'); } catch { setSaid('Type it by hand'); } }}>Copy</Button><span role="status" className="quiet">{said}</span></div></div>
        <label className="field"><span>3. Type the six numbers the app shows</span><input {...codeBox} maxLength={8} className="code-input" /></label>
        <label className="field"><span>4. Your password, to be sure it is you</span><input name="password" type="password" autoComplete="current-password" required maxLength={200} /></label>
      </>}
      <div className="actions">{start && <Button kind="primary" type="submit" busy={busy}>Turn on</Button>}<Button kind="quiet" onClick={onCancel}>{cancelLabel}</Button></div>
    </form>
  );
}

function Devices() {
  const load = useLoad('/auth/devices');
  const { signOut } = useSession();
  const { attempt, confirm } = useFeedback();
  const end = async (x) => {
    if (!(await confirm({ title: x.this_one ? 'Sign out of this device?' : `End ${x.device}?`, body: x.this_one ? undefined : 'It is signed out at once and must sign in again.', action: x.this_one ? 'Sign out' : 'End' }))) return;
    if (!(await attempt(() => api.del(`/auth/devices/${x.id}`), x.this_one ? null : 'Device signed out'))) return;
    if (x.this_one) signOut(); else load.reload();
  };
  return (
    <Loaded load={load}>{(rows) => <Panel flush title="Signed-in devices" note="End any you do not know, then change your password."><Table rows={rows} empty="No devices yet. They show here from the next sign in." max={15} columns={[
      { key: 'd', label: 'Device', main: true, render: (x) => <><strong>{x.device || 'Unknown device'}</strong> {x.this_one && <Tag tone="green">This device</Tag>} {x.trusted && <Tag tone="blue">Remembered</Tag>}<small>{x.ip}</small></> },
      { key: 's', label: 'Signed in', render: (x) => dateTime(x.created_at) }, { key: 'l', label: 'Last used', render: (x) => dateTime(x.last_seen_at) },
      { key: 'x', label: '', action: true, render: (x) => <div className="actions"><Button kind="quiet" onClick={() => end(x)}>End</Button></div> }
    ]} /></Panel>}</Loaded>
  );
}

function ForOffice({ saveSettings }) {
  const users = useLoad('/users');
  const settings = useLoad('/settings');
  const { user: me } = useSession();
  const { attempt, confirm } = useFeedback();
  const [busy, setBusy] = useState(false);
  const required = Boolean(settings.data?.require_two_step);
  const flip = async () => {
    if (!required && !me.two_step && !(await confirm({ title: 'Require it for owner and accounts?', body: 'You have not set it up yourself yet, so you will be asked to do that right away. Keep your phone ready.', action: 'Require it', danger: false }))) return;
    if (required && !(await confirm({ title: 'Stop requiring it?', body: 'Logins that already use it keep it. Others can sign in with only a password.', action: 'Stop requiring it' }))) return;
    setBusy(true);
    if (await attempt(() => saveSettings({ require_two_step: !required }), required ? 'It is optional again' : 'Owner and accounts must now use it')) { settings.reload(); users.reload(); }
    setBusy(false);
  };
  const clear = async (u) => { if (await confirm({ title: `Turn off two-step sign in for ${u.name}?`, body: 'Do this only when the phone and the printed codes are lost. Speak to the person first. They are signed out everywhere and get in with the password alone.', action: 'Turn it off' }) && await attempt(() => api.post(`/users/${u.id}/clear-two-step`))) users.reload(); };
  return (
    <Loaded load={users}>{(rows) => <Panel flush title="Who uses two-step sign in" note={required ? 'Required for owner and accounts. Others can choose.' : 'Optional for everyone. Owner and accounts can see bank and salaries, so it is best to require it for them.'} actions={settings.data && <Button kind={required ? 'plain' : 'primary'} busy={busy} onClick={flip}>{required ? 'Stop requiring it' : 'Require for owner and accounts'}</Button>}>
      <Table rows={rows.filter((u) => u.is_active && u.role !== 'driver')} columns={[
        { key: 'n', label: 'Name', main: true, render: (u) => <><strong>{u.name}</strong><small>{u.role_label}</small></> },
        { key: 't', label: 'Two-step sign in', render: (u) => (u.two_step ? <Tag tone="green">On</Tag> : required && ['admin', 'accountant'].includes(u.role) ? <Tag tone="amber">Asked at next use</Tag> : <Tag>Off</Tag>) },
        { key: 'x', label: '', action: true, render: (u) => u.two_step && u.id !== me.id && <div className="actions"><Button kind="quiet" onClick={() => clear(u)}>Phone lost, turn off</Button></div> }
      ]} /></Panel>}</Loaded>
  );
}

export function Security({ saveSettings, canManage }) {
  const { user, accept } = useSession();
  const [open, setOpen] = useState('');
  const [codes, setCodes] = useState(null);
  const [turn, setTurn] = useState(0);
  const { toast } = useFeedback();
  const refresh = async () => { accept(await api.get('/auth/me')); setTurn((n) => n + 1); };
  const close = () => setOpen('');
  const password = [{ name: 'password', label: 'Your password', type: 'password', required: true, autoComplete: 'current-password' }];
  return (
    <div className="stack">
      <Panel title="Two-step sign in" note="After your password, a code from your phone. A stolen password alone then opens nothing." actions={user.two_step ? <><Button onClick={() => setOpen('codes')}>Make new printed codes</Button><Button kind="quiet" onClick={() => setOpen('stop')}>Turn off</Button></> : <Button kind="primary" onClick={() => setOpen('setup')}>Turn on</Button>}>
        <p>{user.two_step ? <><Tag tone="green">On</Tag> Your login asks for a code on every new device.</> : <><Tag>Off</Tag> Your login needs only a password.</>}</p>
      </Panel>
      <Devices key={turn} />
      {canManage && <ForOffice key={`office${turn}`} saveSettings={saveSettings} />}
      {open === 'setup' && <SetupDialog who={user.name} onClose={close} onDone={() => { close(); refresh(); }} />}
      {open === 'stop' && <FormDialog title="Turn off two-step sign in" note="Your password alone will open this login again." saveLabel="Turn off" fields={password} onClose={close} onSave={async (f) => { await api.post('/auth/two-step/stop', f); close(); toast('Two-step sign in is off'); refresh(); }} />}
      {open === 'codes' && <FormDialog title="Make new printed codes" note="The old printed codes stop working." saveLabel="Make codes" fields={password} onClose={close} onSave={async (f) => { const r = await api.post('/auth/two-step/codes', f); close(); setCodes(r.codes); }} />}
      {codes && <Dialog locked title="New printed codes" onClose={() => setCodes(null)} foot={<Button kind="primary" onClick={() => setCodes(null)}>I have kept the codes</Button>}><PrintedCodes codes={codes} who={user.name} /></Dialog>}
    </div>
  );
}
/** Closing the window after the codes were made still counts as done, or the page would go on saying it is off. */
const SetupDialog = ({ who, onClose, onDone }) => { const [locked, setLocked] = useState(false); return <Dialog title="Turn on two-step sign in" locked={locked} onClose={onDone}><SetupSteps onCodes={() => setLocked(true)} who={who} onDone={onDone} onCancel={onClose} /></Dialog>; };
