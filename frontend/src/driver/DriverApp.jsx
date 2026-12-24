import { useCallback, useEffect, useRef, useState } from 'react';
import { shrinkPhoto } from '../lib/api.js';
import { Lorry, still, Tick } from '../motion.jsx';
import { date, money, today, tons } from '../lib/format.js';
import { useLoad, useSession } from '../lib/hooks.js';
import { useOutbox, withWaiting } from '../lib/outbox.js';
import { Button, Notice, Plate, useFeedback } from '../ui.jsx';

const text = {
  hi: {
    eway: 'ई-वे बिल', until: (d) => `${d} की रात तक चलेगा`, ewayEnds: 'आगे बढ़ने से पहले ऑफिस को फोन करें',
    hello: 'नमस्ते', out: 'बाहर निकलें', other: 'English', none: 'अभी कोई ट्रिप नहीं है। ऑफिस ट्रिप देगा तो यहाँ दिखेगी।', to: 'तक', planned: 'अगली ट्रिप', loading: 'लोडिंग चल रही है', in_transit: 'रास्ते में', startLoading: 'मैं खदान पहुँच गया', loadedQ: 'कितने टन लोड हुआ?', left: 'गाड़ी लोड हो गई, निकल रहा हूँ', receivedQ: 'पार्टी के यहाँ कितने टन उतरा?', delivered: 'माल उतर गया', slip: 'पर्ची देखकर भरें', photo: 'पर्ची की फोटो भेजें', sent: 'फोटो चली गई', photos: 'फोटो भेजी', stopped: 'गाड़ी रुक गई है', moving: 'गाड़ी फिर चल पड़ी', why: 'क्यों रुकी?', where: 'कहाँ? (गाँव, ढाबा, चौक)', send: 'ऑफिस को बताएँ', back: 'वापस', cash: 'मेरे पास ऑफिस का पैसा', owed: 'ऑफिस को मुझे देना है', past: 'पुरानी ट्रिप', call: 'ऑफिस को फोन करें', saved: 'ऑफिस को खबर हो गई', sure: 'पक्का?', yes: 'हाँ', details: 'हिसाब देखें', given: 'मिला', spent: 'खर्च', returned: 'वापस दिया', fine: 'चालान', refresh: 'दोबारा देखें', kept: 'सिग्नल नहीं है। फोन में सेव हो गया, सिग्नल आते ही अपने-आप चला जाएगा।', offline: 'सिग्नल नहीं है। यह पहले की जानकारी है।', waiting: (n) => `${n} जानकारी भेजना बाकी है`, tryNow: 'अभी भेजें', unsent: 'अभी कुछ जानकारी नहीं भेजी गई है। बाहर निकलने पर वह दोबारा इसी नंबर से आने पर ही जाएगी। फिर भी निकलें?',
    tooMuch: 'वज़न 0.1 से 200 टन के बीच होना चाहिए। पर्ची दोबारा देखें।', refused: 'ऑफिस ने यह नहीं माना', ok: 'ठीक है', did: { status: 'ट्रिप की जानकारी', halt: 'गाड़ी रुकने की जानकारी', photo: 'फोटो' },
    halts: { breakdown: 'गाड़ी खराब', rto_stop: 'RTO ने रोका', loading_delay: 'लोडिंग में देरी', unloading_delay: 'उतारने में देरी', other: 'और कोई वजह' }
  },
  en: {
    eway: 'E-way bill', until: (d) => `Valid until midnight, ${d}`, ewayEnds: 'Call the office before you drive on',
    hello: 'Hello', out: 'Sign out', other: 'हिन्दी', none: 'No trip right now. It shows here when the office gives you one.', to: 'to', planned: 'Next trip', loading: 'Loading', in_transit: 'On the road', startLoading: 'I have reached the mine', loadedQ: 'How many tons were loaded?', left: 'Loaded, I am leaving', receivedQ: 'How many tons were unloaded?', delivered: 'Unloaded at the party', slip: 'Copy it from the slip', photo: 'Send photo of the slip', sent: 'Photo sent', photos: 'photos sent', stopped: 'My truck has stopped', moving: 'Moving again', why: 'Why did it stop?', where: 'Where? (village, dhaba, crossing)', send: 'Tell the office', back: 'Go back', cash: 'Office cash with me', owed: 'The office owes me', past: 'Past trips', call: 'Call the office', saved: 'The office has been told', sure: 'Are you sure?', yes: 'Yes', details: 'See details', given: 'Given', spent: 'Spent', returned: 'Given back', fine: 'Challan', refresh: 'Check again', kept: 'No signal. Saved on the phone, it goes by itself when the signal is back.', offline: 'No signal. This is what the phone knew last.', waiting: (n) => `${n} ${n === 1 ? 'update' : 'updates'} waiting to go`, tryNow: 'Send now', unsent: 'Some updates have not reached the office. If you sign out they go only after you sign in with this number again. Sign out anyway?',
    tooMuch: 'The weight must be between 0.1 and 200 tons. Look at the slip again.', refused: 'The office did not accept this', ok: 'OK', did: { status: 'Trip update', halt: 'Truck stopped', photo: 'Photo' },
    halts: { breakdown: 'Breakdown', rto_stop: 'Stopped by RTO', loading_delay: 'Waiting to load', unloading_delay: 'Waiting to unload', other: 'Another reason' }
  }
};

function Job({ trip, t, run, busy }) {
  const [weight, setWeight] = useState('');
  const [halt, setHalt] = useState(null);
  const bad = weight !== '' && !(Number(weight) >= 0.1 && Number(weight) <= 200); // checked here, because with no signal the office can only refuse it hours later
  const go = (status, extra) => run('status', { status, ...extra });
  const photo = async (event) => { const file = event.target.files[0]; event.target.value = ''; if (file) await run('photo', { label: trip.status === 'in_transit' ? 'Unloading slip' : 'Loading slip' }, await shrinkPhoto(file)); };
  return (
    <section className="job">
      <span className="quiet">{t[trip.status]}, {date(trip.trip_date)}</span><Plate no={trip.vehicle_no} />
      <p className="way">{trip.mine_name || '–'} <small style={{ display: 'inline' }}>{t.to}</small> {trip.factory_name || '–'}<small>{[trip.lr_number, trip.distance_km && `${Number(trip.distance_km)} km`, trip.weight_tons && tons(trip.weight_tons)].filter(Boolean).join(', ')}</small></p>
      {trip.eway_bill_no && ['loading', 'in_transit'].includes(trip.status) && <div className={`eway${trip.eway_valid_until && trip.eway_valid_until <= today() ? ' ends' : ''}`}><span>{t.eway}</span><b>{trip.eway_bill_no.replace(/(\d{4})(?=\d)/g, '$1 ')}</b>{trip.eway_valid_until && <small>{t.until(date(trip.eway_valid_until))}{trip.eway_valid_until <= today() ? `. ${t.ewayEnds}` : ''}</small>}</div>}
      {trip.notes && <Notice tone="blue">{trip.notes}</Notice>}
      {trip.halt ? <><Notice>{t.halts[trip.halt.halt_type]}</Notice><Button kind="primary" className="big" disabled={busy} onClick={() => run('halt/end')}>{t.moving}</Button></> : halt ? (
        <form className="stack" onSubmit={(e) => { e.preventDefault(); run('halt', halt); }}><label className="field"><span>{t.why}</span><select value={halt.halt_type} onChange={(e) => setHalt({ ...halt, halt_type: e.target.value })}>{Object.entries(t.halts).map(([k, l]) => <option key={k} value={k}>{l}</option>)}</select></label><label className="field"><span>{t.where}</span><input value={halt.location} maxLength={200} onChange={(e) => setHalt({ ...halt, location: e.target.value })} /></label><Button kind="danger" className="big" type="submit" disabled={busy}>{t.send}</Button><Button onClick={() => setHalt(null)}>{t.back}</Button></form>
      ) : <>
        {trip.status === 'planned' && <Button kind="primary" className="big" disabled={busy} onClick={() => go('loading')}>{t.startLoading}</Button>}
        {trip.status !== 'planned' && <label className="field"><span>{trip.status === 'loading' ? t.loadedQ : t.receivedQ}</span><input type="number" inputMode="decimal" step="any" min="0" value={weight} aria-invalid={bad || undefined} onChange={(e) => setWeight(e.target.value)} /><small className={bad ? 'text-red' : ''}>{bad ? t.tooMuch : t.slip}</small></label>}
        {trip.status === 'loading' && <Button kind="primary" className="big" disabled={busy || !weight || bad} onClick={() => go('in_transit', { weight_tons: weight })}>{t.left}</Button>}
        {trip.status === 'in_transit' && <Button kind="primary" className="big" disabled={busy || !weight || bad} onClick={() => go('delivered', { received_tons: weight })}>{t.delivered}</Button>}
        {trip.status !== 'planned' && <div className="pair"><label className="btn btn-plain">{t.photo}<input type="file" accept="image/*" capture="environment" hidden disabled={busy} onChange={photo} /></label><Button onClick={() => setHalt({ halt_type: 'breakdown', location: '' })}>{t.stopped}</Button></div>}
      </>}
      {trip.photos > 0 && <small className="quiet">{trip.photos} {t.photos}</small>}
    </section>
  );
}
const tripsKey = 'tms_driver_trips';
const refusedKey = 'tms_driver_refused_';
export default function DriverApp() {
  const { user, signOut } = useSession();
  const [lang, setLang] = useState(() => { try { return localStorage.getItem('tms_driver_lang') || 'hi'; } catch { return 'hi'; } });
  const load = useLoad('/me', { every: 60000 });
  const [showCash, setShowCash] = useState(false);
  const cash = useLoad(showCash ? '/me/cash' : null);
  const { toast, confirm } = useFeedback();
  const [busy, setBusy] = useState(false);
  const [arrived, setArrived] = useState(0);
  useEffect(() => { if (!arrived) return undefined; const end = setTimeout(() => setArrived(0), 1900); return () => clearTimeout(end); }, [arrived]);
  const t = text[lang];
  const { reload } = load;
  const refusedNow = useRef(false);
  // What the office refused stays on screen until the driver has read it.
  const [refusals, setRefusals] = useState(() => { try { return JSON.parse(localStorage.getItem(refusedKey + user.id)) || []; } catch { return []; } });
  useEffect(() => { try { if (refusals.length) localStorage.setItem(refusedKey + user.id, JSON.stringify(refusals)); else localStorage.removeItem(refusedKey + user.id); } catch { /* private window */ } }, [refusals, user.id]);
  const refused = useCallback((message, job) => { refusedNow.current = true; setRefusals((list) => [...list.slice(-9), { id: `${job.id}-${job.at}`, what: job.path.split('/')[4], message }]); reload(); }, [reload]);
  const outbox = useOutbox(user.id, { onSent: reload, onRefused: refused });
  const run = (tripId) => async (what, body, file) => {
    setBusy(true);
    refusedNow.current = false;
    try { const sent = await outbox.add(`/me/trips/${tripId}/${what}`, body, file); if (sent) { if (!refusedNow.current) { toast(file ? t.sent : t.saved); if (body?.status === 'delivered') setArrived((n) => n + 1); } } else toast(t.kept); } catch (error) { toast(error.message, 'red'); }
    setBusy(false);
  };
  const leave = async () => { if (!outbox.jobs.length || await confirm({ title: t.waiting(outbox.jobs.length), body: t.unsent, action: t.out })) signOut(); };
  const swap = () => { const next = lang === 'hi' ? 'en' : 'hi'; setLang(next); try { localStorage.setItem('tms_driver_lang', next); } catch { /* private window */ } };
  // The last answer stays on the phone, so the trip is there even when the app opens with no signal.
  const [known] = useState(() => { try { const k = JSON.parse(localStorage.getItem(tripsKey)); return k?.user === user.id ? k.data : null; } catch { return null; } });
  useEffect(() => { if (load.data) try { localStorage.setItem(tripsKey, JSON.stringify({ user: user.id, data: load.data })); } catch { /* storage full or private window */ } }, [load.data, user.id]);
  const d = withWaiting(load.data || known, outbox.jobs);
  const balance = Number(d?.cash_balance || 0);
  const kinds = { advance: t.given, returned: t.returned, spent: t.spent, challan: t.fine };
  return (
    <div className="drv" lang={lang}>
      {arrived > 0 && !still() && <div key={arrived} className="arrived" aria-hidden="true"><Tick /><Lorry rolling /></div>}
      <header><strong>{t.hello}, {user.name}</strong><button type="button" onClick={swap}>{t.other}</button></header>
      <main>
        {load.error && <Notice tone={load.error.offline ? 'amber' : 'red'}>{load.error.offline ? t.offline : load.error.message}</Notice>}
        {refusals.map((r) => <Notice key={r.id}><span className="waiting"><span><strong>{t.refused}: {t.did[r.what] || r.what}</strong><br />{r.message}</span><Button onClick={() => setRefusals((list) => list.filter((x) => x.id !== r.id))}>{t.ok}</Button></span></Notice>)}
        {outbox.jobs.length > 0 && <Notice tone="blue"><span className="waiting">{t.waiting(outbox.jobs.length)}<Button onClick={async () => { if (await outbox.flush() === 0) toast(t.saved); }}>{t.tryNow}</Button></span></Notice>}
        {d && <>
          {d.current.length === 0 && <section className="job"><p>{t.none}</p><Button className="big" onClick={load.reload}>{t.refresh}</Button></section>}
          {d.current.map((trip) => <Job key={trip.id + trip.status + Boolean(trip.halt)} trip={trip} t={t} run={run(trip.id)} busy={busy} />)}
          {d.office?.phone && <a className="btn btn-plain big" href={`tel:${d.office.phone}`}>{t.call}</a>}
          <section className="job"><div className="cash"><span>{balance < 0 ? t.owed : t.cash}</span><strong>{money(Math.abs(balance))}</strong></div>{showCash && cash.data ? <ul className="past">{cash.data.entries.slice(0, 20).map((e) => <li key={e.kind + e.id}><span>{date(e.date)}, {kinds[e.kind]}</span><b>{money(e.amount)}</b></li>)}</ul> : <Button onClick={() => setShowCash(true)}>{t.details}</Button>}</section>
          {d.recent.length > 0 && <section className="job"><strong>{t.past}</strong><ul className="past">{d.recent.map((x) => <li key={x.id}><span>{date(x.trip_date)}, {x.factory_name || x.lr_number}</span><b>{tons(x.received_tons ?? x.weight_tons)}</b></li>)}</ul></section>}
        </>}
        <Button kind="quiet" onClick={leave}>{t.out}</Button>
      </main>
    </div>
  );
}
