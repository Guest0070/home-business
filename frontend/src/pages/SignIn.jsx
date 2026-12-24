import { useEffect, useState } from 'react';
import { api } from '../lib/api.js';
import { inApp } from '../lib/phone.js';
import { Lorry } from '../motion.jsx';
import { Button, Notice } from '../ui.jsx';

function useSubmit(work) {
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState('');
  return [busy, problem, async (event) => {
    event.preventDefault();
    setBusy(true);
    setProblem('');
    try { await work(Object.fromEntries(new FormData(event.target))); } catch (error) { setProblem(error.message); setBusy(false); }
  }];
}
const Input = ({ label, hint, ...rest }) => <label className="field"><span>{label}</span><input {...rest} />{hint && <small>{hint}</small>}</label>;

const Highway = () => <div className="highway" aria-hidden="true"><i /><Lorry rolling /><Lorry rolling /></div>;

export function SignIn({ onDone, message }) {
  const [setup, setSetup] = useState(false);
  useEffect(() => { api.get('/auth/setup').then((r) => setSetup(r.needed)).catch(() => {}); }, []);
  const [busy, problem, submit] = useSubmit(async (form) => onDone(await api.post('/auth/login', { ...form, ...(inApp && { device: 'app' }) })));
  if (setup) return <Setup onDone={onDone} />;
  return (
    <div className="gate"><form onSubmit={submit}>
      <h1>Coal TMS</h1>
      <Notice>{problem || message}</Notice>
      <Input label="Email or phone number" name="login" autoComplete="username" required autoFocus />
      <Input label="Password" name="password" type="password" autoComplete="current-password" required />
      <Button kind="primary" type="submit" busy={busy}>Sign in</Button>
      <p className="quiet">Forgot it? Ask the owner to reset it in Settings, under Logins.</p>
    </form><Highway /></div>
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
