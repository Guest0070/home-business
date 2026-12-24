import { useEffect, useState } from 'react';
import { api } from './api.js';
import { date, stages, tons } from './format.js';

/** Loads the lists a form needs. Names: vehicles, drivers, mines, factories, orders, routes, banks, shops. */
const paths = { vehicles: '/vehicles', drivers: '/drivers', mines: '/mines', factories: '/factories', orders: '/delivery-orders', routes: '/routes', banks: '/banking/accounts', shops: '/suppliers' };
export function useMasters(...names) {
  const [lists, setLists] = useState(null);
  const key = names.filter(Boolean).join();
  useEffect(() => {
    let live = true;
    Promise.all(key.split(',').map((n) => api.get(paths[n]).catch(() => []))).then((all) => { if (live) setLists(Object.fromEntries(key.split(',').map((n, i) => [n, all[i]]))); });
    return () => { live = false; };
  }, [key]);
  return lists;
}
export const truckOptions = (list = [], { moving } = {}) => list.map((v) => {
  const blocked = v.dispatch_compliance_status === 'blocked';
  const hint = v.current_trip_id ? `${stages[v.current_trip_status]}, ${v.current_lr || v.current_driver}` : v.status === 'repair' ? 'In workshop' : blocked ? v.dispatch_compliance_reason : v.ownership === 'market' ? `Hired, ${v.owner_name || 'owner not set'}` : 'Free';
  return { id: v.id, label: v.vehicle_no, hint, tone: blocked || v.status === 'repair' ? 'red' : undefined, disabled: moving && (Boolean(v.current_trip_id) || blocked || v.status === 'repair'), row: v };
});
export const driverOptions = (list = []) => list.map((d) => ({ id: d.id, label: d.name, hint: [d.status === 'vacation' ? `On leave until ${date(d.vacation_to)}` : d.status === 'available' && d.vacation_from ? `Leave from ${date(d.vacation_from)}` : d.status === 'on_duty' ? `On ${d.current_vehicle_no || 'a trip'}` : null, d.phone].filter(Boolean).join(', '), row: d }));
export const nameOptions = (list = []) => list.map((x) => ({ id: x.id, label: x.name, hint: x.location || x.gstin || '', row: x }));
export const orderOptions = (list = []) => list.filter((o) => o.status === 'open').map((o) => ({ id: o.id, label: o.do_number, hint: `${[o.mine_name, o.factory_name].filter(Boolean).join(' to ')}, ${tons(o.pending_tons)} left`, row: o }));
export const bankOptions = (list = []) => list.map((b) => [b.id, `${b.account_name}${b.account_number_last4 ? ` (${b.account_number_last4})` : ''}`]);
