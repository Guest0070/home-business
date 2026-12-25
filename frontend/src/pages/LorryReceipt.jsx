import { useState } from 'react';
import { dateTime, fullDate, number } from '../lib/format.js';
import { useLoad } from '../lib/hooks.js';
import { printPage } from '../lib/phone.js';
import { Button, Loaded, Notice, Page } from '../ui.jsx';
import { SendDialog, SentLine } from './SendPaper.jsx';

const copies = [['consignee', 'Consignee copy'], ['driver', 'Driver copy'], ['office', 'Office copy']];
const payer = { rcm: 'The party who pays the freight (reverse charge)', forward: 'Transporter', none: 'No GST' };
function Paper({ trip: t, company: c, copy }) {
  return (
    <article className="paper lr">
      <div className="two"><div><h1>{c.company_name}</h1><p>{c.address}</p><p>{[c.phone, c.email].filter(Boolean).join(', ')}</p><p>{[c.gstin && `GSTIN ${c.gstin}`, c.pan && `PAN ${c.pan}`].filter(Boolean).join(', ')}</p></div><div style={{ textAlign: 'right' }}><h1>Lorry receipt</h1><p>Consignment note, {copy.toLowerCase()}</p><p><strong className="lr-no">{t.lr_number}</strong></p><p>Date {fullDate(t.trip_date)}</p>{t.status === 'cancelled' && <p className="void">Cancelled</p>}</div></div>
      <table><tbody>
        <tr><th>Truck</th><td><strong>{t.vehicle_no}</strong></td><th>Driver</th><td>{[t.driver_name, t.driver_phone].filter(Boolean).join(', ')}{t.license_no && <><br />Licence {t.license_no}</>}</td></tr>
        <tr><th>From</th><td>{[t.mine_name, t.mine_location].filter(Boolean).join(', ')}</td><th>To</th><td>{t.factory_name}</td></tr>
        <tr><th>Consignor</th><td>{t.mine_name}</td><th>Consignee</th><td>{t.factory_name}{t.party_address && <><br />{t.party_address}</>}{t.party_gstin && <><br />GSTIN {t.party_gstin}</>}</td></tr>
        <tr><th>D.O. number</th><td>{t.do_number}</td><th>E-way bill</th><td>{t.eway_bill_no}{t.eway_valid_until && <><br />Valid until {fullDate(t.eway_valid_until)}</>}</td></tr>
      </tbody></table>
      <table><thead><tr><th>Goods</th><th className="num">Loaded weight, tons</th><th className="num">Distance, km</th><th>Left the mine</th></tr></thead><tbody><tr><td>{t.goods}, loose</td><td className="num">{t.weight_tons ? number(t.weight_tons, 3) : ''}</td><td className="num">{t.distance_km ? number(t.distance_km) : ''}</td><td>{t.loaded_at ? dateTime(t.loaded_at) : ''}</td></tr></tbody></table>
      <p>Freight: to be billed. GST on freight is payable by: {payer[c.gst_mode]}.</p>
      {c.lr_terms && <p style={{ whiteSpace: 'pre-line', marginTop: 6 }}>{c.lr_terms}</p>}
      <table className="lr-sign"><tbody><tr><td>Received weight, tons<br /><br /><br />Date and time</td><td>Receiver’s name, signature and stamp</td><td>Driver’s signature</td><td>For {c.company_name}</td></tr></tbody></table>
    </article>
  );
}
export default function LorryReceipt({ id }) {
  const load = useLoad(`/trips/${id}/lr`);
  const sends = useLoad(`/papers/sent/${id}`);
  const [off, setOff] = useState([]);
  const [sending, setSending] = useState(false);
  const d = load.data;
  const missing = d && [!d.company.gstin && d.company.gst_mode !== 'none' && 'your GSTIN (Settings)', !d.company.address && 'your address (Settings)', !d.trip.mine_name && 'the mine', !d.trip.factory_name && 'the party', d.trip.factory_name && !d.trip.party_address && 'the party’s address (Settings, Parties)', !d.trip.weight_tons && 'the loaded weight', !d.trip.eway_bill_no && 'the e-way bill number'].filter(Boolean);
  return (
    <div className="printing-paper"><Page back={['the trip', `#/trips/${id}`]} title={d ? d.trip.lr_number.replace(/^(?!LR)/i, 'LR ') : 'Lorry receipt'} actions={d && <><Button disabled={off.length === copies.length} onClick={() => printPage()}>Print or save PDF</Button><Button kind="primary" onClick={() => setSending(true)}>Send</Button></>}>
      <Loaded load={load}>{() => <div className="stack">
        <SentLine sends={sends.data} />
        <div className="toolbar" style={{ margin: 0 }}>{copies.map(([key, label]) => <label key={key} className="check"><input type="checkbox" checked={!off.includes(key)} onChange={() => setOff((o) => (o.includes(key) ? o.filter((x) => x !== key) : [...o, key]))} />{label}</label>)}</div>
        {missing.length > 0 && <div className="no-print"><Notice tone="amber">Still blank on this LR: {missing.join(', ')}.</Notice></div>}
        <div className="copies">{copies.filter(([key]) => !off.includes(key)).map(([key, label]) => <Paper key={key} {...d} copy={label} />)}</div>
      </div>}</Loaded>
      {sending && <SendDialog title="Send the lorry receipt" path={`/papers/lr/${id}`} name={d.trip.lr_number || 'Lorry receipt'} kind="lr" id={id} to={d.trip.factory_name} phone={d.trip.party_phone}
        message={`Namaste, here is lorry receipt ${d.trip.lr_number} of ${fullDate(d.trip.trip_date)}. Truck ${d.trip.vehicle_no}${d.trip.weight_tons ? `, ${number(d.trip.weight_tons, 3)} tons` : ''}${d.trip.mine_name ? ` from ${d.trip.mine_name}` : ''}.\n${d.company.company_name}`}
        onClose={() => setSending(false)} onSent={() => { setSending(false); sends.reload(); }} />}
    </Page></div>
  );
}
