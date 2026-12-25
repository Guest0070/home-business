import { date, money } from '../lib/format.js';
import { Screen, useKept } from './parts.jsx';

export function Salary({ t, lang, user }) {
  const load = useKept('/me/salary', 'salary', user.id);
  const month = (text) => new Date(`${String(text).slice(0, 10)}T00:00:00Z`).toLocaleDateString(lang === 'hi' ? 'hi-IN' : 'en-IN', { month: 'long', year: 'numeric', timeZone: 'UTC' });
  const lines = (s) => [[t.pay, s.salary, 1], [t.leaveCut(Number(s.leave_days)), s.leave_cut, -1], [s.extra_note ? `${t.extra}: ${s.extra_note}` : t.extra, s.extra, 1], [t.loanCut, s.loan_cut, -1], [t.cashCut, s.cash_cut, -1], [t.before, s.paid_before, -1]].filter(([, v], i) => i === 0 || Number(v) !== 0);
  const d = load.data;
  return (
    <Screen title={t.salary} t={t}>
      {!d && <section className="job"><p>{load.error ? (load.error.offline ? t.offline : load.error.message) : '…'}</p></section>}
      {d && <section className="job"><div className="cash"><span>{d.loan > 0 ? t.loanLeft : t.noLoan}</span>{d.loan > 0 && <strong>{money(d.loan)}</strong>}</div></section>}
      {d?.slips.length === 0 && <section className="job"><p>{t.slipsNone}</p></section>}
      {d?.slips.map((s, i) => (
        <details key={s.id} className="job slip" open={i === 0}>
          <summary><span><b>{month(s.month)}</b><small>{t.paidOn} {date(s.paid_on)}</small></span><strong>{money(s.net)}</strong></summary>
          <ul className="past">{lines(s).map(([label, value, sign]) => <li key={label}><span>{label}</span><b>{sign < 0 ? '− ' : ''}{money(value)}</b></li>)}<li className="total"><span>{t.net}</span><b>{money(s.net)}</b></li></ul>
        </details>
      ))}
    </Screen>
  );
}
