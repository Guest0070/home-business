import './page.css';
import './bridge.js';
import '@fontsource/mukta/400.css';
import '@fontsource/mukta/500.css';
import '@fontsource/mukta/600.css';
import '@fontsource/barlow-condensed/latin-500.css';
import '@fontsource/barlow-condensed/latin-600.css';
import '@fontsource/barlow-condensed/latin-700.css';
import '../frontend/src/styles.css';
import { useCallback, useEffect, useState } from 'react';
import { createRoot } from 'react-dom/client';
import App from '../frontend/src/App.jsx';
import { api, setToken } from '../frontend/src/lib/api.js';
import { onNote, whenReady, watchLoading } from './bridge.js';

const people = [['owner@demo.local', 'Owner'], ['accounts@demo.local', 'Accounts'], ['dispatch@demo.local', 'Dispatch'], ['9000000999', 'Driver']];

function Demo() {
  const [load, setLoad] = useState({ share: 0 });
  const [who, setWho] = useState('');
  const [turn, setTurn] = useState(0);
  const [busy, setBusy] = useState(true);
  const [note, setNote] = useState('');
  const look = useCallback(async (login) => {
    setBusy(true);
    try {
      const { token } = await api.post('/auth/login', { login, password: 'demo-pass-123' });
      setToken(token);
      window.location.hash = '#/';
      setWho(login);
      setTurn((n) => n + 1);
    } catch (error) { setNote(error.message); }
    setBusy(false);
  }, []);
  useEffect(() => { document.documentElement.dataset.theme ||= 'light'; watchLoading(setLoad); onNote(setNote); whenReady.then(() => look(people[0][0]), () => {}); }, [look]);
  useEffect(() => { if (!note) return undefined; const t = setTimeout(() => setNote(''), 6000); return () => clearTimeout(t); }, [note]);
  return (
    <>
      <header className="demo-bar no-print">
        <span><b>Demo with made-up data.</b> Try anything. Reloading the page starts it fresh.</span>
        <div role="group" aria-label="Look as">{people.map(([login, label]) => <button key={login} type="button" aria-pressed={who === login} disabled={busy} onClick={() => look(login)}>{label}</button>)}</div>
      </header>
      {note && <p className="demo-note" role="status">{note}</p>}
      {turn ? <App key={turn} /> : (
        <main className="demo-wait">
          <h1>Coal TMS</h1>
          {load.failed ? <p>The demo could not start: {load.failed}. Try a newer Chrome, Edge, Firefox or Safari.</p> : <>
            <p>{load.starting ? 'Starting the office…' : 'Loading the app and its database. This happens once per visit.'}</p>
            <div className="demo-track" role="progressbar" aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(load.share * 100)} aria-label="Loading"><i style={{ width: `${load.share * 100}%` }} /></div>
            <p>{load.megabytes || '0.0'} of {load.total} MB</p></>}
        </main>
      )}
    </>
  );
}
createRoot(document.getElementById('root')).render(<Demo />);
