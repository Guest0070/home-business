import { ArrowLeft, Camera, Phone } from 'lucide-react';
import { useState } from 'react';
import { shrinkPhoto } from '../lib/api.js';
import { accident } from './words.js';
import './driver.css';

const key = 'tms_help';
/** The numbers stay on this phone, also after signing out, because this page is needed when nothing else works. */
export const keepNumbers = (office) => { try { localStorage.setItem(key, JSON.stringify(office)); } catch { /* storage full or private window */ } };
export const helpNumbers = () => { try { return JSON.parse(localStorage.getItem(key)); } catch { return null; } };

const Call = ({ no, hi, en, kind = 'plain' }) => <a className={`btn btn-${kind} big call`} href={`tel:${String(no).replace(/[^\d+]/g, '')}`}><Phone size={24} aria-hidden /><span>{hi}<small>{en}, {no}</small></span></a>;

/** Works with no signal and even signed out. `onPhoto` is there only when a trip can take the photo. */
export function Help({ onPhoto, onBack }) {
  const office = helpNumbers() || {};
  const [taken, setTaken] = useState(0);
  const photo = async (event) => { const file = event.target.files[0]; event.target.value = ''; if (file && await onPhoto(await shrinkPhoto(file))) setTaken((n) => n + 1); };
  const extra = [
    <div key="1" className="pair"><Call no="108" hi="एम्बुलेंस" en="Ambulance" kind="danger" /><Call no="112" hi="पुलिस, मदद" en="Police, help" kind="danger" /></div>,
    onPhoto ? <div key="2"><label className="btn btn-primary big call"><Camera size={24} aria-hidden /><span>फोटो लें<small>Take a photo</small></span><input type="file" className="hidden-file" accept="image/*" capture="environment" onChange={photo} /></label>{taken > 0 && <p className="quiet" role="status">{taken} फोटो ट्रिप में रखी गई. {taken} saved to the trip</p>}</div>
      : <p key="2" className="quiet">फोन के कैमरे से फोटो लें। Use the phone’s camera.</p>,
    <div key="3" className="stack">
      {office.phone ? <Call no={office.phone} hi="ऑफिस को फोन करें" en="Call the office" kind="primary" /> : <p>ऑफिस का नंबर इस फोन में नहीं है। <span lang="en">The office number is not on this phone yet.</span></p>}
      {office.insurance_phone && <Call no={office.insurance_phone} hi="बीमा कंपनी" en="Insurance" />}
    </div>,
    null
  ];
  return (
    <>
      <div className="drv-title">{onBack ? <button type="button" className="btn btn-plain" onClick={onBack}><ArrowLeft size={22} aria-hidden />वापस / Back</button> : <a className="btn btn-plain" href="#/"><ArrowLeft size={22} aria-hidden />वापस / Back</a>}<h1 lang="hi">दुर्घटना <span lang="en">Accident</span></h1></div>
      <ol className="accident">{accident.map((step, i) => (
        <li key={step.en} className="job"><h2><i aria-hidden="true">{i + 1}</i><span lang="hi">{step.hi}<small lang="en">{step.en}</small></span></h2>{step.points.map(([hi, en]) => <p key={en}>{hi}<small lang="en">{en}</small></p>)}{extra[i]}</li>
      ))}</ol>
    </>
  );
}
