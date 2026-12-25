import {
  BarChart3, Calculator, CalendarCheck2, CalendarRange, ChevronDown, CircleDot, HandCoins, PhoneCall, Scale, TimerReset, TriangleAlert, WalletCards, ChartSpline, Banknote, ClipboardList, FileCheck2, Fuel, Handshake, IdCard, Landmark, LayoutGrid, Menu, Plus, ReceiptIndianRupee, PiggyBank, Route, Search, Ticket, Settings, ShieldAlert, Table2, Truck, Wrench, X
} from 'lucide-react';
import { lazy, Suspense, useCallback, useEffect, useLayoutEffect, useMemo, useState } from 'react';
import { api, getToken, setToken, tokenSession, whenSetupNeeded, whenSignedOut } from './lib/api.js';
import { go, Session, useLoad, useRoute } from './lib/hooks.js';
import { shareSession } from './lib/phone.js';
import { anyTrust } from './lib/trust.js';
import { flushSync } from 'react-dom';
import { changeTheme, useMarker } from './motion.jsx';
import Find from './Find.jsx';
import { Button, FeedbackProvider, Notice } from './ui.jsx';
import { forgetForms } from './lib/drafts.js';
import { ChangePassword, MustSetUp, SignIn } from './pages/SignIn.jsx';

/** After the server is updated, an open tab asks for screen files that no longer exist. Load the new version once, then go on. */
const fresh = (load) => () => load().catch(async (error) => {
  let last = 0;
  try { last = Number(sessionStorage.getItem('tms_reloaded')); sessionStorage.setItem('tms_reloaded', String(Date.now())); } catch { last = Date.now(); }
  if (Date.now() - last > 60000 && (await fetch('/health').then((r) => r.ok, () => false))) { window.location.reload(); return new Promise(() => {}); }
  throw error;
});
const screen = (load) => lazy(fresh(load));
const page = (load, name) => lazy(() => fresh(load)().then((m) => ({ default: m[name] })));
const fleet = () => import('./pages/Fleet.jsx');
const money = () => import('./pages/Money.jsx');
const pages = {
  '': screen(() => import('./pages/Today.jsx')), trips: screen(() => import('./pages/Trips.jsx')), orders: screen(() => import('./pages/Orders.jsx')),
  trucks: page(fleet, 'Trucks'), papers: page(fleet, 'Papers'), challans: page(fleet, 'Challans'), workshop: page(fleet, 'Workshop'), drivers: screen(() => import('./pages/Drivers.jsx')),
  invoices: page(money, 'Invoices'), payments: page(money, 'Payments'), hired: page(money, 'Hired'), bank: screen(() => import('./pages/Bank.jsx')),
  plan: screen(() => import('./pages/Plan.jsx')), eway: screen(() => import('./pages/Eway.jsx')), tyres: screen(() => import('./pages/Tyres.jsx')), accidents: screen(() => import('./pages/Accidents.jsx')),
  collections: screen(() => import('./pages/Collections.jsx')), claims: screen(() => import('./pages/Claims.jsx')), salaries: screen(() => import('./pages/Salaries.jsx')), rates: screen(() => import('./pages/Rates.jsx')),
  quotes: screen(() => import('./pages/Quotes.jsx')), cashflow: screen(() => import('./pages/Cashflow.jsx')),
  shops: screen(() => import('./pages/Shops.jsx')), tolls: screen(() => import('./pages/Tolls.jsx')), save: screen(() => import('./pages/Leaks.jsx')),
  statistics: screen(() => import('./pages/Statistics.jsx')), reports: screen(() => import('./pages/Reports.jsx')), sheet: screen(() => import('./pages/Sheet.jsx')), settings: screen(() => import('./pages/Settings.jsx'))
};
const TripForm = page(() => import('./pages/Trips.jsx'), 'TripForm');
const DriverApp = screen(() => import('./driver/DriverApp.jsx'));

const menu = [
  ['Every day', [['', 'Today', LayoutGrid, 'ops.view'], ['plan', 'Tomorrow’s plan', CalendarCheck2, 'ops.view'], ['trips', 'Trips', Route, 'ops.view'], ['orders', 'Delivery orders', ClipboardList, 'ops.view'], ['eway', 'E-way bills', TimerReset, 'ops.view']]],
  ['Fleet', [['trucks', 'Trucks', Truck, 'ops.view'], ['drivers', 'Drivers', IdCard, 'ops.view'], ['papers', 'Papers', FileCheck2, 'ops.view'], ['challans', 'Challans', ShieldAlert, 'ops.view'], ['workshop', 'Workshop', Wrench, 'ops.view'], ['tyres', 'Tyres', CircleDot, 'ops.view'], ['accidents', 'Accidents', TriangleAlert, 'ops.view']]],
  ['Money in', [['invoices', 'Invoices', ReceiptIndianRupee, 'money.view'], ['payments', 'Payments', Banknote, 'money.view'], ['collections', 'Follow-up', PhoneCall, 'money.view'], ['rates', 'Freight rates', Scale, 'money.view'], ['quotes', 'Rate for a new route', Calculator, 'money.view']]],
  ['Money out', [['claims', 'Driver expenses', HandCoins, 'cash.view'], ['shops', 'Pumps and shops', Fuel, 'cash.view'], ['tolls', 'FASTag tolls', Ticket, 'cash.view'], ['hired', 'Hired trucks', Handshake, 'money.view'], ['salaries', 'Salaries', WalletCards, 'salary.view']]],
  ['Bank and reports', [['bank', 'Bank and loans', Landmark, 'bank.view'], ['cashflow', 'Next four weeks', CalendarRange, 'bank.view'], ['save', 'Money to save', PiggyBank, 'reports.view'], ['statistics', 'Statistics', ChartSpline, 'reports.view'], ['reports', 'Reports', BarChart3, 'reports.view']]],
  ['Tools', [['sheet', 'Spreadsheet', Table2, 'ops.view'], ['settings', 'Settings', Settings, 'ops.view']]]
];

const openKey = 'tms_menu';
/** The group of the screen on show is always open. Others stay as this person left them. */
function SideMenu({ user, current, urgent }) {
  const [kept, setKept] = useState(() => { try { return JSON.parse(localStorage.getItem(openKey)) || [menu[0][0]]; } catch { return [menu[0][0]]; } });
  const [shut, setShut] = useState('');
  const here = menu.find(([, items]) => items.some(([key]) => key === current))?.[0];
  useEffect(() => { setShut(''); }, [current]);
  useEffect(() => { ref.current?.querySelector('a[aria-current]')?.scrollIntoView({ block: 'nearest' }); }, [current]);
  const isOpen = (group) => kept.includes(group) || (group === here && shut !== group);
  const flip = (group) => {
    const next = isOpen(group) ? kept.filter((g) => g !== group) : [...kept, group];
    if (group === here) setShut(isOpen(group) ? group : '');
    setKept(next);
    try { localStorage.setItem(openKey, JSON.stringify(next)); } catch { /* private window */ }
  };
  const groups = menu.map(([group, items]) => [group, items.filter(([, , , permission]) => user.permissions.includes(permission))]).filter(([, items]) => items.length);
  const ref = useMarker('a[aria-current]', `${current} ${groups.map(([g]) => (isOpen(g) ? 1 : 0)).join('')}`);
  return (
    <nav aria-label="Main" ref={ref}>
      {groups.map(([group, items], i) => {
        const open = isOpen(group);
        return (
          <div key={group}>
            <h2><button type="button" aria-expanded={open} aria-controls={`menu-${i}`} data-here={group === here || undefined} onClick={() => flip(group)}><ChevronDown size={15} aria-hidden />{group}{!open && i === 0 && urgent > 0 && <em title={`${urgent} urgent`}>{urgent}</em>}</button></h2>
            <div id={`menu-${i}`} hidden={!open}>{items.map(([key, label, Icon]) => <a key={key} href={`#/${key}`} aria-current={current === key ? 'page' : undefined}><Icon size={18} aria-hidden />{label}{key === '' && urgent > 0 && <em key={urgent} title={`${urgent} urgent`}>{urgent}</em>}</a>)}</div>
          </div>
        );
      })}
    </nav>
  );
}

function Office({ user, signOut, codesLeft, onSeenCodes }) {
  const { parts } = useRoute();
  const [open, setOpen] = useState(false);
  const [theme, setTheme] = useState(document.documentElement.dataset.theme || 'light');
  const [finding, setFinding] = useState(false);
  const [adding, setAdding] = useState(false);
  const alerts = useLoad('/board/alerts', { every: 120000 });
  const settings = useLoad('/settings');
  const current = pages[parts[0] || ''] ? parts[0] || '' : '';
  const Screen = pages[current];
  const dock = useMarker('a[aria-current]', current);
  const urgent = alerts.data?.filter((a) => a.severity === 'high').length || 0;
  useEffect(() => { setOpen(false); window.scrollTo(0, 0); }, [parts.join('/')]);
  useLayoutEffect(() => { document.documentElement.dataset.theme = theme; try { localStorage.setItem('tms_theme', theme); } catch { /* private window */ } }, [theme]);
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
        <SideMenu user={user} current={current} urgent={urgent} />
        <div className="side-foot"><button type="button" onClick={(e) => changeTheme(e, () => flushSync(() => setTheme(theme === 'dark' ? 'light' : 'dark')))}>{theme === 'dark' ? 'Light' : 'Dark'} screen</button><br /><button type="button" onClick={signOut}>Sign out</button></div>
      </aside>
      <main className="main">{codesLeft !== null && <div className="codes-left"><Notice tone="amber"><span className="waiting"><span>{codesLeft === 0 ? 'That was your last printed code.' : `You have ${codesLeft} printed ${codesLeft === 1 ? 'code' : 'codes'} left.`} <a href="#/settings/security">Make new ones</a> under Settings, Sign in and devices.</span><Button onClick={onSeenCodes}>OK</Button></span></Notice></div>}<Suspense fallback={<div className="skeleton"><i /><i /><i /></div>}><Screen key={current} parts={parts.slice(1)} /></Suspense></main>
      <nav className="dock no-print" aria-label="Quick" ref={dock}>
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
const remember = (user) => { try { if (user?.role === 'driver' && !user.must_change_password) localStorage.setItem(driverKey, JSON.stringify(user)); else { localStorage.removeItem(driverKey); localStorage.removeItem('tms_driver_trips'); for (const key of Object.keys(localStorage)) if (key.startsWith('tms_driver_keep_')) localStorage.removeItem(key); } } catch { /* private window */ } };
const remembered = () => { try { return JSON.parse(localStorage.getItem(driverKey)); } catch { return null; } };

export default function App() {
  const [user, setUser] = useState(null);
  const [checking, setChecking] = useState(Boolean(getToken()));
  const [message, setMessage] = useState('');
  const [codesLeft, setCodesLeft] = useState(null);
  const accept = useCallback((result) => {
    if (result.token) setToken(result.token);
    remember(result.user);
    forgetForms(result.user?.id); // someone else's half-typed forms never show
    shareSession(getToken());
    setUser(result.user);
    setMessage('');
    if (result.codes_left !== undefined) setCodesLeft(result.codes_left <= 3 ? result.codes_left : null);
  }, []);
  const signOut = useCallback(() => {
    // Ends it on the server too, so the list of devices shows only the ones in use. A remembered device keeps its line, or it would be forgotten.
    const line = tokenSession();
    if (line && !anyTrust()) api.del(`/auth/devices/${line}`).catch(() => {});
    try { localStorage.removeItem('tms_trip_draft'); } catch { /* private window */ } forgetForms(); setToken(null); remember(null); shareSession(null); setUser(null); setCodesLeft(null); go('/');
  }, []);
  useEffect(() => whenSetupNeeded(() => setUser((u) => (u && !u.must_set_two_step ? { ...u, must_set_two_step: true } : u))), []);
  useEffect(() => whenSignedOut((why) => { setToken(null); remember(null); shareSession(null); setUser(null); setMessage(why); }), []);
  useEffect(() => {
    if (!getToken()) return;
    api.get('/auth/me').then(accept).catch((error) => {
      const known = remembered();
      if (error.offline && known) setUser(known); else if (error.status !== 401) setMessage(error.message);
    }).finally(() => setChecking(false));
  }, [accept]);
  // Signed out, or signed in as someone else, in another tab of this browser.
  useEffect(() => {
    const changed = (e) => { if (e.key !== 'tms_token' || !user) return; if (!e.newValue) setUser(null); else api.get('/auth/me').then((r) => { if (r.user.id !== user.id) window.location.reload(); }).catch(() => {}); };
    window.addEventListener('storage', changed);
    return () => window.removeEventListener('storage', changed);
  }, [user]);
  const session = useMemo(() => ({ user, signOut, accept }), [user, signOut, accept]);
  if (checking) return <div className="gate" />;
  if (!user) return <SignIn onDone={accept} message={message} />;
  if (user.must_change_password) return <ChangePassword onDone={accept} onCancel={signOut} forced />;
  if (user.must_set_two_step) return <MustSetUp user={user} onDone={accept} onCancel={signOut} />;
  return (
    <Session.Provider value={session}>
      <FeedbackProvider>{user.role === 'driver' ? <Suspense fallback={null}><DriverApp /></Suspense> : <Office user={user} signOut={signOut} codesLeft={codesLeft} onSeenCodes={() => setCodesLeft(null)} />}</FeedbackProvider>
    </Session.Provider>
  );
}
