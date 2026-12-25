import { useState } from 'react';
import { go } from '../lib/hooks.js';
import { Button, Notice, Plate } from '../ui.jsx';
import { newRef, PhotoField, Screen } from './parts.jsx';
import { checkPictures } from './pictures.jsx';

export function Check({ t, other, trip, office, run, busy }) {
  const [faults, setFaults] = useState([]);
  const [km, setKm] = useState('');
  const [notes, setNotes] = useState('');
  const [photo, setPhoto] = useState(null);
  const [ref] = useState(newRef);
  if (!trip) return <Screen title={t.check} t={t}><section className="job"><p>{t.none}</p></section></Screen>;
  const flip = (point) => setFaults((list) => (list.includes(point) ? list.filter((x) => x !== point) : [...list, point]));
  const badKm = km !== '' && !/^\d{1,7}$/.test(km);
  const send = async (event) => {
    event.preventDefault();
    const some = faults.length > 0;
    if (await run(trip.id)('check', { faults: Object.keys(checkPictures).filter((x) => faults.includes(x)).join(','), ref, ...(km && { odometer_km: Number(km) }), ...(some && notes.trim() && { notes: notes.trim() }) }, some ? photo : null)) go('/');
  };
  return (
    <Screen title={t.check} t={t}>
      <form className="job" onSubmit={send}>
        <Plate no={trip.vehicle_no} />
        <fieldset className="pics checks"><legend>{t.tapBad}</legend>{Object.entries(checkPictures).map(([point, Picture]) => <button key={point} type="button" className="pic-btn" aria-pressed={faults.includes(point)} onClick={() => flip(point)}><Picture /><b>{t.points[point]}</b><small>{faults.includes(point) ? t.isBad : other.points[point]}</small></button>)}</fieldset>
        {faults.length > 0 && <>
          {faults.some((x) => ['brakes', 'tyres'].includes(x)) && <><Notice>{t.noStart}</Notice>{office?.phone && <a className="btn btn-plain big" href={`tel:${office.phone}`}>{t.call}</a>}</>}
          <PhotoField label={t.badPicture} again={t.newPhoto} remove={t.dropPhoto} bad={t.badPhoto} value={photo} onChange={setPhoto} />
          <label className="field"><span>{t.whatBad} <small>({t.optional})</small></span><input value={notes} maxLength={500} onChange={(e) => setNotes(e.target.value)} /></label>
        </>}
        <label className="field"><span>{t.meter} <small>({t.optional})</small></span><input inputMode="numeric" value={km} maxLength={7} aria-invalid={badKm || undefined} onChange={(e) => setKm(e.target.value.replace(/[^\d]/g, ''))} /></label>
        <Button kind={faults.length ? 'danger' : 'primary'} className="big" type="submit" disabled={busy || badKm}>{faults.length ? t.sendBad(faults.length) : t.allFine}</Button>
      </form>
    </Screen>
  );
}
