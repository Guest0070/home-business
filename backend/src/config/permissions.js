// One place that says who may do what. Routes check these, and the screens hide what a role lacks.
const everything = [
  'ops.view', 'trips.write', 'trips.approve', 'orders.write', 'fleet.write', 'drivers.write',
  'money.view', 'billing.write', 'bank.view', 'bank.write', 'salary.view', 'salary.write',
  'cash.view', 'cash.write', 'reports.view', 'sheet.edit', 'google.sync', 'settings.write', 'users.manage', 'audit.view'
];

export const rolePermissions = {
  admin: everything,
  manager: everything.filter((p) => !['users.manage', 'settings.write'].includes(p)),
  accountant: ['ops.view', 'trips.write', 'money.view', 'billing.write', 'bank.view', 'bank.write', 'salary.view', 'salary.write', 'cash.view', 'cash.write', 'reports.view', 'sheet.edit'],
  dispatcher: ['ops.view', 'trips.write', 'orders.write', 'fleet.write', 'drivers.write', 'cash.view', 'cash.write', 'sheet.edit'],
  viewer: ['ops.view'],
  driver: ['driver.self']
};

export const roleLabels = {
  admin: 'Owner', manager: 'Manager', accountant: 'Accounts', dispatcher: 'Dispatch', viewer: 'View only', driver: 'Driver'
};

export const permissionsFor = (role) => rolePermissions[role] || [];
export const can = (user, permission) => permissionsFor(user?.role).includes(permission);

// Figures that show what the business earns. Removed from responses for roles without money.view.
export const moneyFields = [
  'rate_per_ton', 'freight', 'outward_freight', 'return_freight', 'return_rate_per_ton', 'profit', 'hire_charges',
  'total_profit', 'average_profit', 'total_expense'
];
export const salaryFields = ['salary', 'total_salary_paid', 'current_month_salary_paid', 'current_month_salary_pending', 'last_salary_payment_date'];

export function redact(user, rows) {
  const hidden = [...(can(user, 'money.view') ? [] : moneyFields), ...(can(user, 'salary.view') ? [] : salaryFields)];
  if (!hidden.length) return rows;
  const strip = (row) => {
    if (!row) return row;
    const copy = { ...row };
    for (const key of hidden) delete copy[key];
    return copy;
  };
  return Array.isArray(rows) ? rows.map(strip) : strip(rows);
}
