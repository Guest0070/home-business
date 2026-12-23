import {
  BarChart3, ChartSpline, Banknote, ClipboardList, FileCheck2, Handshake, IdCard, Landmark, LayoutGrid, Menu, Plus, ReceiptIndianRupee, Route, Search, Settings, ShieldAlert, Table2, Truck, Wrench, X
} from 'lucide-react';
import { lazy, Suspense, useCallback, useEffect, useMemo, useState } from 'react';
import { api, getToken, setToken, whenSignedOut } from './lib/api.js';
import { go, Session, useLoad, useRoute } from './lib/hooks.js';
import { shareSession } from './lib/phone.js';
import Find from './Find.jsx';
import { FeedbackProvider } from './ui.jsx';
import { ChangePassword, SignIn } from './pages/SignIn.jsx';

const page = (load, name) => lazy(() => load().then((m) => ({ default: m[name] })));
const fleet = () => import('./pages/Fleet.jsx');
const money = () => import('./pages/Money.jsx');
const pages = {
  '': lazy(() => import('./pages/Today.jsx')), trips: lazy(() => import('./pages/Trips.jsx')), orders: lazy(() => import('./pages/Orders.jsx')),
  trucks: page(fleet, 'Trucks'), papers: page(fleet, 'Papers'), challans: page(fleet, 'Challans'), workshop: page(fleet, 'Workshop'), drivers: lazy(() => import('./pages/Drivers.jsx')),
  invoices: page(money, 'Invoices'), payments: page(money, 'Payments'), hired: page(money, 'Hired'), bank: lazy(() => import('./pages/Bank.jsx')),
  statistics: lazy(() => import('./pages/Statistics.jsx')), reports: lazy(() => import('./pages/Reports.jsx')), sheet: lazy(() => import('./pages/Sheet.jsx')), settings: lazy(() => import('./pages/Settings.jsx'))
};
const TripForm = page(() => import('./pages/Trips.jsx'), 'TripForm');
const DriverApp = lazy(() => import('./driver/DriverApp.jsx'));

const menu = [
  ['Every day', [['', 'Today', LayoutGrid, 'ops.view'], ['trips', 'Trips', Route, 'ops.view'], ['orders', 'Delivery orders', ClipboardList, 'ops.view']]],
  ['Fleet', [['trucks', 'Trucks', Truck, 'ops.view'], ['drivers', 'Drivers', IdCard, 'ops.view'], ['papers', 'Papers', FileCheck2, 'ops.view'], ['challans', 'Challans', ShieldAlert, 'ops.view'], ['workshop', 'Workshop', Wrench, 'ops.view']]],
  ['Money', [['invoices', 'Invoices', ReceiptIndianRupee, 'money.view'], ['payments', 'Payments', Banknote, 'money.view'], ['hired', 'Hired trucks', Handshake, 'money.view'], ['bank', 'Bank and loans', Landmark, 'bank.view'], ['statistics', 'Statistics', ChartSpline, 'reports.view'], ['reports', 'Reports', BarChart3, 'reports.view']]],
  ['Tools', [['sheet', 'Spreadsheet', Table2, 'ops.view'], ['settings', 'Settings', Settings, 'ops.view']]]
];

function Office({ user, signOut }) {
  const { parts } = useRoute();
  const [open, setOpen] = useState(false);
  const [theme, setTheme] = useState(document.documentElement.dataset.theme || 'light');
  const [finding, setFinding] = useState(false);
  const [adding, setAdding] = useState(false);
  const alerts = useLoad('/board/alerts', { every: 120000 });
  const settings = useLoad('/settings');
  const current = pages[parts[0] || ''] ? parts[0] || '' : '';
  const Screen = pages[current];
  const urgent = alerts.data?.filter((a) => a.severity === 'high').length || 0;
  useEffect(() => { setOpen(false); window.scrollTo(0, 0); }, [parts.join('/')]);
  useEffect(() => { document.documentElement.dataset.theme = theme; try { localStorage.setItem('tms_theme', theme); } catch { /* private window */ } }, [theme]);
  useEffect(() => {
    const key = (e) => { if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') { e.preventDefault(); if (!document.querySelector('dialog[open]')) setFinding(true); } };
    window.addEventListener('keydown', key);
    return () => window.removeEventListener('keydown', key);
  }, []);
  const screens = menu.flatMap(([, items]) => items).filter(([, , , permission]) => user.permissions.includes(permission));
  const mayAdd = user.permissions.includes('trips.write');
  return (
    <div className="app">
      <div className="topbar no-print"><span>{settings.data?.company_name || 'Coal TMS'}</span><button type="button" className="icon-btn" aria-label="Open menu" onClick={() => setOpen(true)}><Menu /></button></div>
      <aside className={`side no-print${open ? ' open' : ''}`}>
        <button type="button" className="icon-btn side-close" aria-label="Close menu" onClick={() => setOpen(false)}><X /></button>
        <div className="brand">{settings.data?.company_name || 'Coal TMS'}<small>{user.name}, {user.role_label.toLowerCase()}</small></div>
        <button type="button" className="find-open" onClick={() => { setOpen(false); setFinding(true); }}><Search size={17} aria-hidden />Find anything<kbd>Ctrl K</kbd></button>
        <nav aria-label="Main">
          {menu.map(([group, items]) => {
            const allowed = items.filter(([, , , permission]) => user.permissions.includes(permission));
            return allowed.length ? <div key={group}><h2>{group}</h2>{allowed.map(([key, label, Icon]) => <a key={key} href={`#/${key}`} aria-current={current === key ? 'page' : undefined}><Icon size={18} aria-hidden />{label}{key === '' && urgent > 0 && <em title={`${urgent} urgent`}>{urgent}</em>}</a>)}</div> : null;
          })}
        </nav>
        <div className="side-foot"><button type="button" onClick={() => setTheme(theme === 'dark' ? 'light' : 'dark')}>{theme === 'dark' ? 'Light' : 'Dark'} screen</button><br /><button type="button" onClick={signOut}>Sign out</button></div>
      </aside>
      <main className="main"><Suspense fallback={<div className="skeleton"><i /><i /><i /></div>}><Screen key={current} parts={parts.slice(1)} /></Suspense></main>
      <nav className="dock no-print" aria-label="Quick">
        <a href="#/" aria-current={current === '' ? 'page' : undefined}><LayoutGrid size={21} aria-hidden />Today</a>
        <a href="#/trips" aria-current={current === 'trips' ? 'page' : undefined}><Route size={21} aria-hidden />Trips</a>
        {mayAdd ? <button type="button" className="add" onClick={() => setAdding(true)}><Plus size={21} aria-hidden />New trip</button> : <a href="#/trucks" aria-current={current === 'trucks' ? 'page' : undefined}><Truck size={21} aria-hidden />Trucks</a>}
        <button type="button" onClick={() => setFinding(true)}><Search size={21} aria-hidden />Find</button>
        <button type="button" onClick={() => setOpen(true)}><Menu size={21} aria-hidden />Menu</button>
      </nav>
      {finding && <Find screens={screens} onNewTrip={mayAdd ? () => setAdding(true) : null} onClose={() => setFinding(false)} />}
      {adding && <Suspense fallback={null}><TripForm onClose={() => setAdding(false)} onSaved={(t) => { setAdding(false); go(`/trips/${t.id}`); }} /></Suspense>}
    </div>
  );
}

// A driver's app must open with no signal, so his name and role are kept on the phone. Office screens need the server anyway.
const driverKey = 'tms_driver_user';
const remember = (user) => { try { if (user?.role === 'driver' && !user.must_change_password) localStorage.setItem(driverKey, JSON.stringify(user)); else { localStorage.removeItem(driverKey); localStorage.removeItem('tms_driver_trips'); } } catch { /* private window */ } };
const remembered = () => { try { return JSON.parse(localStorage.getItem(driverKey)); } catch { return null; } };

export default function App() {
  const [user, setUser] = useState(null);
  const [checking, setChecking] = useState(Boolean(getToken()));
  const [message, setMessage] = useState('');
  const accept = useCallback((result) => {
    if (result.token) setToken(result.token);
    remember(result.user);
    shareSession(getToken());
    setUser(result.user);
    setMessage('');
  }, []);
  const signOut = useCallback(() => { setToken(null); remember(null); shareSession(null); setUser(null); go('/'); }, []);
  useEffect(() => whenSignedOut((why) => { setToken(null); remember(null); shareSession(null); setUser(null); setMessage(why); }), []);
  useEffect(() => {
    if (!getToken()) return;
    api.get('/auth/me').then(accept).catch((error) => {
      const known = remembered();
      if (!error.status && known) setUser(known); else if (error.status !== 401) setMessage(error.message);
    }).finally(() => setChecking(false));
  }, [accept]);
  const session = useMemo(() => ({ user, signOut, accept }), [user, signOut, accept]);
  if (checking) return <div className="gate" />;
  if (!user) return <SignIn onDone={accept} message={message} />;
  if (user.must_change_password) return <ChangePassword onDone={accept} onCancel={signOut} forced />;
  return (
    <Session.Provider value={session}>
      <FeedbackProvider>{user.role === 'driver' ? <Suspense fallback={null}><DriverApp /></Suspense> : <Office user={user} signOut={signOut} />}</FeedbackProvider>
    </Session.Provider>
  );
}
