import { lazy, Suspense, useEffect, useState } from 'react';
import { api } from '../lib/api.js';
import { inApp } from '../lib/phone.js';
import { keepTrust, trustOf } from '../lib/trust.js';
import { Lorry } from '../motion.jsx';
import { Button, Notice } from '../ui.jsx';
import { codeBox, SetupSteps } from './TwoStep.jsx';

const Help = lazy(() => import('../driver/Help.jsx').then((m) => ({ default: m.Help })));
// A phone a driver has used keeps the accident page within reach, even when his login has ended.
const driversPhone = () => { try { return Boolean(localStorage.getItem('tms_help')); } catch { return false; } };

function useSubmit(work) {
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState('');
  return [busy, problem, async (event) => {
    event.preventDefault();
    setBusy(true);
    setProblem('');
    try { await work(Object.fromEntries(new FormData(event.target))); } catch (error) { setProblem(error.message); }
    setBusy(false);
  }];
}
const Input = ({ label, hint, ...rest }) => <label className="field"><span>{label}</span><input {...rest} />{hint && <small>{hint}</small>}</label>;

const Highway = () => <div className="highway" aria-hidden="true"><i /><Lorry rolling /><Lorry rolling /></div>;

export function SignIn({ onDone, message }) {
  const [setup, setSetup] = useState(false);
  useEffect(() => { api.get('/auth/setup').then((r) => setSetup(r.needed)).catch(() => {}); }, []);
  const [second, setSecond] = useState(null);
  const [ended, setEnded] = useState('');
  const [login, setLogin] = useState('');
  const [help, setHelp] = useState(false);
  const [busy, problem, submit] = useSubmit(async (form) => {
    setEnded('');
    setLogin(form.login);
    const trust = trustOf(form.login);
    const result = await api.post('/auth/login', { ...form, ...(inApp && { device: 'app' }), ...(trust && { trust }) });
    if (result.needs_code) { keepTrust(form.login, null); setSecond(result.ticket); } else onDone(result);
  });
  if (setup) return <Setup onDone={onDone} />;
  if (help) return <Suspense fallback={null}><div className="drv"><main><Help onBack={() => setHelp(false)} /></main></div></Suspense>;
  if (second) return <SecondStep ticket={second} onBack={(why) => { setEnded(why || ''); setSecond(null); }} onDone={(result) => { keepTrust(login, result.trust); onDone(result); }} />;
  return (
    <div className="gate"><form onSubmit={submit}>
      <h1>Coal TMS</h1>
      <Notice>{problem || ended || message}</Notice>
      <Input label="Email or phone number" name="login" autoComplete="username" required defaultValue={login} autoFocus={!login} />
      <Input label="Password" name="password" type="password" autoComplete="current-password" required autoFocus={Boolean(login)} />
      <Button kind="primary" type="submit" busy={busy}>Sign in</Button>
      <p className="quiet">Forgot it? Ask the owner to reset it in Settings, under Logins.</p>
      {driversPhone() && <Button className="help-link" onClick={() => setHelp(true)}>दुर्घटना हो गई / Accident</Button>}
    </form><Highway /></div>
  );
}
function SecondStep({ ticket, onBack, onDone }) {
  const [busy, problem, submit] = useSubmit(async (form) => {
    try { onDone(await api.post('/auth/login/code', { ticket, code: form.code.trim(), trust: form.trust === 'on' })); } catch (error) {
      if (error.status === 401) onBack(error.message); else throw error;
    }
  });
  return (
    <div className="gate"><form onSubmit={submit}>
      <div><h1>Enter your code</h1><p className="quiet">Open the authenticator app on your phone and type the six numbers.</p></div>
      <Notice>{problem}</Notice>
      <label className="field"><span>Code</span><input {...codeBox} className="code-input" autoFocus aria-describedby="code-hint" /><small id="code-hint">Phone lost? Type one of your printed codes here instead.</small></label>
      <label className="check"><input type="checkbox" name="trust" /><span>Remember this device for 30 days<small>Only on your own phone or computer</small></span></label>
      <Button kind="primary" type="submit" busy={busy}>Sign in</Button>
      <Button kind="quiet" onClick={() => onBack()}>Go back</Button>
    </form><Highway /></div>
  );
}
/** Shown before anything else when the owner has made two-step sign in compulsory for this login. */
export function MustSetUp({ user, onDone, onCancel }) {
  return (
    <div className="gate"><div className="gate-wide">
      <div><h1>Set up two-step sign in</h1><p className="quiet">{user.name}, your login can see money and salaries, so it needs a code from your phone besides the password. This takes two minutes and happens once.</p></div>
      <SetupSteps who={user.name} onDone={async () => onDone(await api.get('/auth/me'))} onCancel={onCancel} cancelLabel="Sign out" />
    </div><Highway /></div>
  );
}
function Setup({ onDone }) {
  const [busy, problem, submit] = useSubmit(async (form) => onDone(await api.post('/auth/setup', form)));
  return (
    <div className="gate"><form onSubmit={submit}>
      <div><h1>Set up Coal TMS</h1><p className="quiet">Create the owner’s login. This happens once.</p></div>
      <Notice>{problem}</Notice>
      <Input label="Setup code" name="code" inputMode="numeric" required autoFocus hint="Printed in the server window, and in runtime/backend.log" />
      <Input label="Company name" name="company_name" required />
      <Input label="Your name" name="name" autoComplete="name" required />
      <Input label="Email" name="email" type="email" autoComplete="username" required />
      <Input label="Password" name="password" type="password" autoComplete="new-password" minLength={10} required hint="At least 10 characters" />
      <Button kind="primary" type="submit" busy={busy}>Create owner login</Button>
    </form><Highway /></div>
  );
}
export function ChangePassword({ onDone, onCancel, forced }) {
  const [busy, problem, submit] = useSubmit(async (form) => {
    if (form.new_password !== form.again) throw new Error('The two new passwords do not match');
    onDone(await api.post('/auth/password', { current_password: form.current_password, new_password: form.new_password }));
  });
  return (
    <div className="gate"><form onSubmit={submit}>
      <div><h1>Choose your password</h1>{forced && <p className="quiet">The one you were given only works once.</p>}</div>
      <Notice>{problem}</Notice>
      <Input label="Current password" name="current_password" type="password" autoComplete="current-password" required autoFocus />
      <Input label="New password" name="new_password" type="password" autoComplete="new-password" required hint="At least 10 characters. Drivers can use 6." />
      <Input label="New password again" name="again" type="password" autoComplete="new-password" required />
      <Button kind="primary" type="submit" busy={busy}>Save password</Button>
      <Button kind="quiet" onClick={onCancel}>{forced ? 'Sign out' : 'Go back'}</Button>
    </form><Highway /></div>
  );
}
