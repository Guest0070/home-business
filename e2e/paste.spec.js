import { expect, test } from '@playwright/test';
import { readChallans, readSlips } from '../frontend/src/lib/paste.js';

const slip = (text) => readSlips(text).map((r) => [r.entry_date, r.vehicle_no, r.litres, r.amount, r.bill_no]);
test('pump bills: columns in any order, litres never mistaken for the rate', () => {
  expect(slip('Date\tTruck\tSlip\tLitres\tRate\tAmount\n12/12/2026\tCG04AB1234\t7112\t120\t94.5\t11340\n13/12/2026\tCG04AB1234\t7113\t80\t94.5\t7560')).toEqual([['2026-12-12', 'CG04AB1234', '120', '11340', '7112'], ['2026-12-13', 'CG04AB1234', '80', '7560', '7113']]);
  expect(slip('1.12.26\tCG04AB1234\t94.5\t80\t7560\n2.12.26\tCG04AB1234\t94.5\t100\t9450')).toEqual([['2026-12-01', 'CG04AB1234', '80', '7560', ''], ['2026-12-02', 'CG04AB1234', '100', '9450', '']]);
  expect(slip('12-12-26, CG 04 AB 1234, 80 ltr, 94.50, ₹7,560')).toEqual([['2026-12-12', 'CG 04 AB 1234', '80', '7560', '']]);
  expect(slip('2026-12-12\tCG04AB1234\t11340\t120\tS-44')).toEqual([['2026-12-12', 'CG04AB1234', '120', '11340', 'S-44']]);
});
test('challans from the website', () => {
  expect(readChallans('CG1234567890\tCG04AB1234\t12/12/2026\t2,000\tOverloading')).toEqual([{ challan_no: 'CG1234567890', vehicle_no: 'CG04AB1234', offence_date: '2026-12-12', amount: '2000', offence: 'Overloading' }]);
});
