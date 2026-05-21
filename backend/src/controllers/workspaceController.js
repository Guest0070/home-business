import { query, withTransaction } from '../config/db.js';
import { ApiError } from '../utils/apiError.js';

const uuidPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

const vehicleSource = `
  WITH dispatch_docs AS (
    SELECT
      vehicle_id,
      MIN(due_date) FILTER (WHERE document_type IN ('pollution_certificate', 'all_india_permit') AND status <> 'completed') AS next_dispatch_doc_due,
      COUNT(*) FILTER (
        WHERE document_type IN ('pollution_certificate', 'all_india_permit')
          AND status <> 'completed'
          AND due_date <= CURRENT_DATE + INTERVAL '2 days'
      )::INT AS hard_block_count,
      COUNT(*) FILTER (
        WHERE document_type IN ('pollution_certificate', 'all_india_permit')
          AND status <> 'completed'
          AND due_date > CURRENT_DATE + INTERVAL '2 days'
          AND due_date <= CURRENT_DATE + INTERVAL '7 days'
      )::INT AS warning_count
    FROM vehicle_compliance_items
    GROUP BY vehicle_id
  )
  SELECT
    v.*,
    d.next_dispatch_doc_due,
    CASE
      WHEN COALESCE(d.hard_block_count, 0) > 0 THEN 'blocked'
      WHEN COALESCE(d.warning_count, 0) > 0 THEN 'warning'
      ELSE 'clear'
    END AS dispatch_compliance_status
  FROM vehicles v
  LEFT JOIN dispatch_docs d ON d.vehicle_id = v.id
`;

export const workspaceTables = {
  trips: {
    key: 'trips',
    label: 'Trips / LR Sheet',
    group: 'Operations',
    description: 'Trip entry, LR tracking, return load, revenue, and trip-level profit.',
    sourceSql: 'SELECT * FROM trip_financials',
    baseTable: 'trips',
    defaultSort: 'trip_date DESC, created_at DESC',
    dateColumn: 'trip_date',
    searchColumns: ['lr_number', 'vehicle_no', 'driver_name', 'mine_name', 'factory_name', 'do_number', 'return_party_name'],
    quickFilters: {
      return_load: { label: 'Return Load', clause: 'COALESCE(return_freight, 0) > 0' },
      diesel_flags: { label: 'Diesel Flags', clause: 'abnormal_diesel = TRUE' }
    },
    columns: [
      { key: 'trip_date', label: 'Date', type: 'date', editable: true, pinned: true, width: 118 },
      { key: 'lr_number', label: 'LR No.', type: 'text', editable: true, pinned: true, width: 140 },
      { key: 'vehicle_no', label: 'Vehicle', type: 'text', pinned: true, width: 120 },
      { key: 'driver_name', label: 'Driver', type: 'text', editable: true, width: 150 },
      { key: 'do_number', label: 'D.O.', type: 'text', width: 130 },
      { key: 'mine_name', label: 'Mine', type: 'text', width: 150 },
      { key: 'factory_name', label: 'Party', type: 'text', width: 150 },
      { key: 'distance_km', label: 'KM', type: 'number', editable: true, width: 90 },
      { key: 'weight_tons', label: 'Weight', type: 'number', editable: true, width: 100 },
      { key: 'rate_per_ton', label: 'Rate', type: 'money', editable: true, width: 100 },
      { key: 'freight', label: 'Revenue', type: 'money', width: 118 },
      { key: 'total_expense', label: 'Expense', type: 'money', width: 118 },
      { key: 'profit', label: 'Profit', type: 'money', width: 118, conditional: 'profit' },
      { key: 'return_party_name', label: 'Return Party', type: 'text', editable: true, width: 150 },
      { key: 'return_from_name', label: 'Return From', type: 'text', editable: true, width: 150 },
      { key: 'return_to_name', label: 'Return To', type: 'text', editable: true, width: 150 },
      { key: 'return_weight_tons', label: 'Return Wt.', type: 'number', editable: true, width: 112 },
      { key: 'return_rate_per_ton', label: 'Return Rate', type: 'money', editable: true, width: 116 },
      { key: 'return_freight', label: 'Return Freight', type: 'money', width: 130 },
      { key: 'notes', label: 'Notes', type: 'text', editable: true, width: 220 }
    ],
    editable: {
      trip_date: { type: 'date', nullable: false },
      lr_number: { type: 'text', nullable: true, max: 80 },
      driver_name: { type: 'text', nullable: false, max: 120 },
      distance_km: { type: 'number', nullable: true, min: 0 },
      weight_tons: { type: 'number', nullable: true, min: 0 },
      rate_per_ton: { type: 'number', nullable: true, min: 0 },
      return_party_name: { type: 'text', nullable: true, max: 160 },
      return_from_name: { type: 'text', nullable: true, max: 160 },
      return_to_name: { type: 'text', nullable: true, max: 160 },
      return_weight_tons: { type: 'number', nullable: true, min: 0 },
      return_rate_per_ton: { type: 'number', nullable: true, min: 0 },
      return_notes: { type: 'text', nullable: true },
      notes: { type: 'text', nullable: true }
    }
  },
  trip_costs: {
    key: 'trip_costs',
    label: 'Diesel / Toll / Expenses',
    group: 'Operations',
    description: 'Fast cost sheet for diesel, driver allowance, toll, and hidden expenses.',
    sourceSql: 'SELECT * FROM trip_financials',
    baseTable: 'expenses',
    defaultSort: 'trip_date DESC, created_at DESC',
    dateColumn: 'trip_date',
    searchColumns: ['lr_number', 'vehicle_no', 'driver_name', 'mine_name', 'factory_name'],
    quickFilters: {
      diesel_flags: { label: 'Diesel Flags', clause: 'abnormal_diesel = TRUE' },
      high_cost: { label: 'High Cost', clause: 'total_expense > freight * 0.7 AND freight > 0' }
    },
    columns: [
      { key: 'trip_date', label: 'Date', type: 'date', pinned: true, width: 118 },
      { key: 'lr_number', label: 'LR No.', type: 'text', pinned: true, width: 140 },
      { key: 'vehicle_no', label: 'Vehicle', type: 'text', pinned: true, width: 120 },
      { key: 'driver_name', label: 'Driver', type: 'text', width: 150 },
      { key: 'distance_km', label: 'KM', type: 'number', width: 88 },
      { key: 'diesel_litres', label: 'Diesel L', type: 'number', editable: true, width: 104 },
      { key: 'diesel_cost', label: 'Diesel Cost', type: 'money', editable: true, width: 120 },
      { key: 'driver_allowance', label: 'Allowance', type: 'money', editable: true, width: 118 },
      { key: 'toll', label: 'Toll', type: 'money', editable: true, width: 100 },
      { key: 'other_expenses', label: 'Other', type: 'money', editable: true, width: 104 },
      { key: 'total_expense', label: 'Total Cost', type: 'money', width: 120 },
      { key: 'mileage', label: 'Mileage', type: 'number', width: 100 },
      { key: 'abnormal_diesel', label: 'Diesel Flag', type: 'boolean', width: 112, conditional: 'warning' },
      { key: 'profit', label: 'Profit', type: 'money', width: 116, conditional: 'profit' }
    ],
    editable: {
      diesel_litres: { type: 'number', nullable: false, min: 0 },
      diesel_cost: { type: 'number', nullable: false, min: 0 },
      driver_allowance: { type: 'number', nullable: false, min: 0 },
      toll: { type: 'number', nullable: false, min: 0 },
      other_expenses: { type: 'number', nullable: false, min: 0 }
    },
    updateMode: 'expenseByTrip'
  },
  delivery_orders: {
    key: 'delivery_orders',
    label: 'Delivery Orders',
    group: 'Operations',
    description: 'D.O. tracker with target dates, tonnage progress, priority, and status.',
    sourceSql: 'SELECT * FROM delivery_order_progress',
    baseTable: 'delivery_orders',
    defaultSort: 'issue_date DESC, created_at DESC',
    dateColumn: 'issue_date',
    searchColumns: ['do_number', 'mine_name', 'factory_name', 'broker_name', 'priority', 'tracking_status'],
    quickFilters: {
      open: { label: 'Open', clause: "status = 'open'" },
      behind: { label: 'Behind', clause: "tracking_status = 'behind'" },
      expired: { label: 'Expired', clause: "tracking_status = 'expired'" }
    },
    columns: [
      { key: 'do_number', label: 'D.O.', type: 'text', editable: true, pinned: true, width: 140 },
      { key: 'issue_date', label: 'Issue Date', type: 'date', editable: true, pinned: true, width: 118 },
      { key: 'mine_name', label: 'Mine', type: 'text', width: 150 },
      { key: 'factory_name', label: 'Party', type: 'text', width: 150 },
      { key: 'total_tons', label: 'Order Tons', type: 'number', editable: true, width: 116 },
      { key: 'delivered_tons', label: 'Delivered', type: 'number', width: 116 },
      { key: 'pending_tons', label: 'Pending', type: 'number', width: 116 },
      { key: 'completion_percent', label: 'Done %', type: 'number', width: 94 },
      { key: 'rate_per_ton', label: 'Rate', type: 'money', editable: true, width: 100 },
      { key: 'dispatch_target_date', label: 'Target', type: 'date', editable: true, width: 118 },
      { key: 'valid_until', label: 'Valid Until', type: 'date', editable: true, width: 118 },
      { key: 'priority', label: 'Priority', type: 'text', editable: true, width: 110 },
      { key: 'tracking_status', label: 'Tracker', type: 'text', conditional: 'status', width: 118 },
      { key: 'status', label: 'Status', type: 'enum', editable: true, options: ['open', 'completed', 'cancelled'], width: 118 },
      { key: 'broker_name', label: 'Broker', type: 'text', editable: true, width: 140 },
      { key: 'notes', label: 'Notes', type: 'text', editable: true, width: 220 }
    ],
    editable: {
      do_number: { type: 'text', nullable: false, max: 80 },
      issue_date: { type: 'date', nullable: false },
      total_tons: { type: 'number', nullable: false, min: 0.001 },
      rate_per_ton: { type: 'number', nullable: true, min: 0 },
      dispatch_target_date: { type: 'date', nullable: true },
      valid_until: { type: 'date', nullable: true },
      broker_name: { type: 'text', nullable: true, max: 140 },
      priority: { type: 'text', nullable: true, max: 40 },
      status: { type: 'enum', options: ['open', 'completed', 'cancelled'], nullable: false },
      notes: { type: 'text', nullable: true }
    }
  },
  vehicles: {
    key: 'vehicles',
    label: 'Vehicle Master',
    group: 'Masters',
    description: 'Fleet master with compliance traffic light and dispatch readiness.',
    sourceSql: vehicleSource,
    baseTable: 'vehicles',
    defaultSort: 'vehicle_no ASC',
    searchColumns: ['vehicle_no', 'owner_name', 'chassis_last5', 'status', 'dispatch_compliance_status'],
    quickFilters: {
      available: { label: 'Available', clause: "status = 'available' AND is_active = TRUE" },
      blocked: { label: 'Blocked', clause: "dispatch_compliance_status = 'blocked'" },
      repair: { label: 'Repair', clause: "status = 'repair'" }
    },
    columns: [
      { key: 'vehicle_no', label: 'Vehicle', type: 'text', editable: true, pinned: true, width: 130 },
      { key: 'ownership', label: 'Type', type: 'enum', editable: true, options: ['own', 'market'], pinned: true, width: 100 },
      { key: 'status', label: 'Status', type: 'enum', editable: true, options: ['available', 'standby', 'on_trip', 'repair'], width: 118 },
      { key: 'dispatch_compliance_status', label: 'Dispatch', type: 'text', conditional: 'dispatch', width: 112 },
      { key: 'next_dispatch_doc_due', label: 'Next Dispatch Doc', type: 'date', width: 144 },
      { key: 'owner_name', label: 'Owner', type: 'text', editable: true, width: 150 },
      { key: 'chassis_last5', label: 'Chassis Last 5', type: 'text', editable: true, width: 124 },
      { key: 'gps_provider', label: 'GPS Provider', type: 'text', editable: true, width: 132 },
      { key: 'gps_vehicle_ref', label: 'GPS Ref', type: 'text', editable: true, width: 140 },
      { key: 'is_active', label: 'Active', type: 'boolean', editable: true, width: 90 }
    ],
    editable: {
      vehicle_no: { type: 'text', nullable: false, max: 40 },
      ownership: { type: 'enum', options: ['own', 'market'], nullable: false },
      owner_name: { type: 'text', nullable: true, max: 140 },
      chassis_last5: { type: 'text', nullable: true, regex: /^\d{5}$/ },
      gps_provider: { type: 'text', nullable: true, max: 40 },
      gps_vehicle_ref: { type: 'text', nullable: true, max: 120 },
      status: { type: 'enum', options: ['available', 'standby', 'on_trip', 'repair'], nullable: false },
      is_active: { type: 'boolean', nullable: false }
    }
  },
  drivers: {
    key: 'drivers',
    label: 'Driver Master',
    group: 'Masters',
    description: 'Driver roster, salary setup, duty status, and contact details.',
    sourceSql: `SELECT d.*, v.vehicle_no AS current_vehicle_no FROM drivers d LEFT JOIN vehicles v ON v.id = d.current_vehicle_id`,
    baseTable: 'drivers',
    defaultSort: 'name ASC',
    searchColumns: ['name', 'phone', 'license_no', 'status', 'current_vehicle_no'],
    quickFilters: {
      available: { label: 'Available', clause: "status = 'available' AND is_active = TRUE" },
      on_duty: { label: 'On Duty', clause: "status = 'on_duty'" },
      vacation: { label: 'Vacation', clause: "status = 'vacation'" }
    },
    columns: [
      { key: 'name', label: 'Driver', type: 'text', editable: true, pinned: true, width: 160 },
      { key: 'phone', label: 'Phone', type: 'text', editable: true, width: 130 },
      { key: 'license_no', label: 'License', type: 'text', editable: true, width: 150 },
      { key: 'salary', label: 'Salary', type: 'money', editable: true, width: 110 },
      { key: 'per_trip_allowance', label: 'Trip Allowance', type: 'money', editable: true, width: 134 },
      { key: 'status', label: 'Status', type: 'enum', editable: true, options: ['available', 'on_duty', 'vacation', 'inactive'], width: 118 },
      { key: 'current_vehicle_no', label: 'Current Truck', type: 'text', width: 132 },
      { key: 'vacation_from', label: 'Vacation From', type: 'date', editable: true, width: 130 },
      { key: 'vacation_to', label: 'Vacation To', type: 'date', editable: true, width: 124 },
      { key: 'is_active', label: 'Active', type: 'boolean', editable: true, width: 90 },
      { key: 'notes', label: 'Notes', type: 'text', editable: true, width: 220 }
    ],
    editable: {
      name: { type: 'text', nullable: false, max: 120 },
      phone: { type: 'text', nullable: true, max: 40 },
      license_no: { type: 'text', nullable: true, max: 80 },
      salary: { type: 'number', nullable: false, min: 0 },
      per_trip_allowance: { type: 'number', nullable: false, min: 0 },
      status: { type: 'enum', options: ['available', 'on_duty', 'vacation', 'inactive'], nullable: false },
      vacation_from: { type: 'date', nullable: true },
      vacation_to: { type: 'date', nullable: true },
      notes: { type: 'text', nullable: true },
      is_active: { type: 'boolean', nullable: false }
    }
  },
  salary: {
    key: 'salary',
    label: 'Driver Salary Sheet',
    group: 'Finance',
    description: 'Driver salary payment ledger with narration and references.',
    sourceSql: `
      SELECT s.*, d.name AS driver_name, d.salary AS driver_salary, d.phone AS driver_phone
      FROM driver_salary_payments s
      JOIN drivers d ON d.id = s.driver_id
    `,
    baseTable: 'driver_salary_payments',
    defaultSort: 'payment_date DESC, created_at DESC',
    dateColumn: 'payment_date',
    searchColumns: ['driver_name', 'driver_phone', 'reference_no', 'narration', 'notes'],
    columns: [
      { key: 'payment_date', label: 'Date', type: 'date', editable: true, pinned: true, width: 118 },
      { key: 'driver_name', label: 'Driver', type: 'text', pinned: true, width: 160 },
      { key: 'driver_salary', label: 'Salary Set', type: 'money', width: 116 },
      { key: 'amount', label: 'Paid', type: 'money', editable: true, width: 112 },
      { key: 'reference_no', label: 'Reference', type: 'text', editable: true, width: 140 },
      { key: 'narration', label: 'Narration', type: 'text', editable: true, width: 260 },
      { key: 'notes', label: 'Notes', type: 'text', editable: true, width: 220 }
    ],
    editable: {
      payment_date: { type: 'date', nullable: false },
      amount: { type: 'number', nullable: false, min: 0.01 },
      reference_no: { type: 'text', nullable: true, max: 120 },
      narration: { type: 'text', nullable: false },
      notes: { type: 'text', nullable: true }
    },
    hasUpdatedAt: false
  },
  payments: {
    key: 'payments',
    label: 'Party Ledger / Payments',
    group: 'Finance',
    description: 'Receipts, shortage deductions, narration, and bank-linked party payment rows.',
    sourceSql: `
      SELECT p.*, f.name AS factory_name, d.do_number, a.account_name AS bank_account_name
      FROM payments p
      JOIN factories f ON f.id = p.factory_id
      LEFT JOIN delivery_orders d ON d.id = p.delivery_order_id
      LEFT JOIN bank_accounts a ON a.id = p.bank_account_id
    `,
    baseTable: 'payments',
    defaultSort: 'payment_date DESC, created_at DESC',
    dateColumn: 'payment_date',
    searchColumns: ['factory_name', 'do_number', 'bank_account_name', 'mode', 'reference_no', 'narration', 'notes', 'payment_type'],
    quickFilters: {
      receipts: { label: 'Receipts', clause: "payment_type = 'receipt'" },
      shortage: { label: 'Shortage', clause: "payment_type = 'shortage_deduction'" }
    },
    columns: [
      { key: 'payment_date', label: 'Date', type: 'date', editable: true, pinned: true, width: 118 },
      { key: 'factory_name', label: 'Party', type: 'text', pinned: true, width: 170 },
      { key: 'do_number', label: 'D.O.', type: 'text', width: 130 },
      { key: 'payment_type', label: 'Type', type: 'enum', editable: true, options: ['receipt', 'shortage_deduction'], width: 142 },
      { key: 'amount', label: 'Amount', type: 'money', editable: true, width: 116 },
      { key: 'mode', label: 'Mode', type: 'text', editable: true, width: 100 },
      { key: 'bank_account_name', label: 'Bank', type: 'text', width: 150 },
      { key: 'reference_no', label: 'Reference', type: 'text', editable: true, width: 140 },
      { key: 'narration', label: 'Narration', type: 'text', editable: true, width: 240 },
      { key: 'notes', label: 'Notes', type: 'text', editable: true, width: 220 }
    ],
    editable: {
      payment_date: { type: 'date', nullable: false },
      payment_type: { type: 'enum', options: ['receipt', 'shortage_deduction'], nullable: false },
      amount: { type: 'number', nullable: false, min: 0.01 },
      mode: { type: 'text', nullable: false, max: 40 },
      reference_no: { type: 'text', nullable: true, max: 120 },
      narration: { type: 'text', nullable: true, max: 240 },
      notes: { type: 'text', nullable: true }
    },
    hasUpdatedAt: false
  },
  banking: {
    key: 'banking',
    label: 'Bank Transactions',
    group: 'Finance',
    description: 'Manual entries, statement rows, labels, narration, and reconciliation checks.',
    sourceSql: `
      SELECT t.*, a.account_name, a.bank_name
      FROM bank_transactions t
      JOIN bank_accounts a ON a.id = t.bank_account_id
    `,
    baseTable: 'bank_transactions',
    defaultSort: 'entry_date DESC, created_at DESC',
    dateColumn: 'entry_date',
    searchColumns: ['account_name', 'bank_name', 'direction', 'narration', 'reference_no', 'source_type'],
    quickFilters: {
      manual: { label: 'Manual', clause: "source_type = 'manual'" },
      statement: { label: 'Statement', clause: "source_type = 'statement'" },
      debit: { label: 'Debit', clause: "direction = 'debit'" },
      credit: { label: 'Credit', clause: "direction = 'credit'" }
    },
    columns: [
      { key: 'entry_date', label: 'Entry Date', type: 'date', editable: true, pinned: true, width: 118 },
      { key: 'account_name', label: 'Account', type: 'text', pinned: true, width: 160 },
      { key: 'direction', label: 'Direction', type: 'enum', editable: true, options: ['credit', 'debit'], width: 110 },
      { key: 'amount', label: 'Amount', type: 'money', editable: true, width: 116 },
      { key: 'narration', label: 'Narration', type: 'text', editable: true, width: 280 },
      { key: 'reference_no', label: 'Reference', type: 'text', editable: true, width: 150 },
      { key: 'value_date', label: 'Value Date', type: 'date', editable: true, width: 118 },
      { key: 'balance_after', label: 'Balance After', type: 'money', editable: true, width: 136 },
      { key: 'source_type', label: 'Source', type: 'text', width: 110 }
    ],
    editable: {
      entry_date: { type: 'date', nullable: false },
      value_date: { type: 'date', nullable: true },
      direction: { type: 'enum', options: ['credit', 'debit'], nullable: false },
      amount: { type: 'number', nullable: false, min: 0.01 },
      narration: { type: 'text', nullable: false },
      reference_no: { type: 'text', nullable: true, max: 120 },
      balance_after: { type: 'number', nullable: true }
    },
    hasUpdatedAt: false
  },
  compliance: {
    key: 'compliance',
    label: 'Compliance Register',
    group: 'Compliance',
    description: 'Insurance, road tax, fitness, permit, pollution, and mining certificates.',
    sourceSql: 'SELECT * FROM compliance_reminders',
    baseTable: 'vehicle_compliance_items',
    defaultSort: 'due_date ASC, vehicle_no ASC',
    dateColumn: 'due_date',
    searchColumns: ['vehicle_no', 'document_type', 'reference_no', 'provider_name', 'reminder_state', 'chassis_last5'],
    quickFilters: {
      overdue: { label: 'Overdue', clause: "reminder_state = 'overdue'" },
      due_soon: { label: 'Due Soon', clause: "reminder_state = 'due_soon'" },
      ok: { label: 'OK', clause: "reminder_state = 'ok'" }
    },
    columns: [
      { key: 'vehicle_no', label: 'Vehicle', type: 'text', pinned: true, width: 130 },
      { key: 'document_type', label: 'Document', type: 'text', pinned: true, width: 170 },
      { key: 'chassis_last5', label: 'Chassis Last 5', type: 'text', width: 124 },
      { key: 'due_date', label: 'Due Date', type: 'date', editable: true, width: 118 },
      { key: 'days_left', label: 'Days Left', type: 'number', width: 100, conditional: 'days' },
      { key: 'reminder_state', label: 'State', type: 'text', conditional: 'status', width: 112 },
      { key: 'reference_no', label: 'Reference', type: 'text', editable: true, width: 150 },
      { key: 'provider_name', label: 'Provider', type: 'text', editable: true, width: 150 },
      { key: 'issue_date', label: 'Issue Date', type: 'date', editable: true, width: 118 },
      { key: 'reminder_days', label: 'Reminder Days', type: 'number', editable: true, width: 130 },
      { key: 'status', label: 'Status', type: 'enum', editable: true, options: ['active', 'completed', 'expired'], width: 118 },
      { key: 'notes', label: 'Notes', type: 'text', editable: true, width: 220 }
    ],
    editable: {
      reference_no: { type: 'text', nullable: true, max: 120 },
      provider_name: { type: 'text', nullable: true, max: 140 },
      issue_date: { type: 'date', nullable: true },
      due_date: { type: 'date', nullable: false },
      reminder_days: { type: 'number', nullable: false, min: 0 },
      status: { type: 'enum', options: ['active', 'completed', 'expired'], nullable: false },
      notes: { type: 'text', nullable: true }
    }
  }
};

export function getTableConfig(key) {
  const config = workspaceTables[key];
  if (!config) throw new ApiError(404, 'Workspace table not found');
  return config;
}

export function editableColumnKeys(config) {
  return new Set(Object.keys(config.editable || {}));
}

export function publicConfig(config) {
  return {
    key: config.key,
    label: config.label,
    group: config.group,
    description: config.description,
    columns: config.columns,
    quickFilters: Object.fromEntries(
      Object.entries(config.quickFilters || {}).map(([key, value]) => [key, { label: value.label }])
    ),
    editableColumns: [...editableColumnKeys(config)]
  };
}

function addCondition(parts, values, clause, value = undefined) {
  if (value !== undefined) values.push(value);
  parts.push(value === undefined ? clause : clause.replaceAll('?', `$${values.length}`));
}

function cleanPage(input, fallback, max) {
  const parsed = Number.parseInt(input, 10);
  if (!Number.isFinite(parsed) || parsed < 1) return fallback;
  return Math.min(parsed, max);
}

export function buildListQuery(config, reqQuery, { exportMode = false } = {}) {
  const where = [];
  const values = [];
  const search = String(reqQuery.search || '').trim();
  const sortAllowed = new Set(config.columns.map((column) => column.key));
  const sortBy = sortAllowed.has(reqQuery.sortBy) ? reqQuery.sortBy : null;
  const sortDir = String(reqQuery.sortDir || 'asc').toLowerCase() === 'desc' ? 'DESC' : 'ASC';
  const pageSize = exportMode ? 5000 : cleanPage(reqQuery.pageSize, 100, 500);
  const page = exportMode ? 1 : cleanPage(reqQuery.page, 1, 100000);

  if (search && config.searchColumns?.length) {
    values.push(`%${search}%`);
    const token = `$${values.length}`;
    where.push(`(${config.searchColumns.map((column) => `LOWER(COALESCE(${column}::text, '')) LIKE LOWER(${token})`).join(' OR ')})`);
  }

  if (config.dateColumn && reqQuery.from) addCondition(where, values, `${config.dateColumn} >= ?`, reqQuery.from);
  if (config.dateColumn && reqQuery.to) addCondition(where, values, `${config.dateColumn} <= ?`, reqQuery.to);

  const quickFilter = String(reqQuery.quickFilter || '');
  if (quickFilter && config.quickFilters?.[quickFilter]) {
    addCondition(where, values, config.quickFilters[quickFilter].clause);
  }

  const whereSql = where.length ? `WHERE ${where.join(' AND ')}` : '';
  const orderSql = sortBy ? `${sortBy} ${sortDir} NULLS LAST` : config.defaultSort;
  const offset = (page - 1) * pageSize;
  values.push(pageSize, offset);

  return {
    sql: `
      WITH source AS (${config.sourceSql}),
      filtered AS (
        SELECT *
        FROM source
        ${whereSql}
      )
      SELECT *, COUNT(*) OVER()::INT AS __total_count
      FROM filtered
      ORDER BY ${orderSql}
      LIMIT $${values.length - 1} OFFSET $${values.length}
    `,
    values,
    page,
    pageSize
  };
}

export function normalizeWorkspaceValue(rule, value) {
  if (value === '' || value === undefined) {
    if (rule.nullable) return null;
    throw new ApiError(400, 'This cell cannot be blank');
  }

  if (value === null) {
    if (rule.nullable) return null;
    throw new ApiError(400, 'This cell cannot be blank');
  }

  if (rule.type === 'number') {
    const number = Number(value);
    if (!Number.isFinite(number)) throw new ApiError(400, 'Enter a valid number');
    if (rule.min !== undefined && number < rule.min) throw new ApiError(400, `Number cannot be less than ${rule.min}`);
    return number;
  }

  if (rule.type === 'boolean') {
    if (typeof value === 'boolean') return value;
    const text = String(value).trim().toLowerCase();
    if (['true', 'yes', '1', 'active'].includes(text)) return true;
    if (['false', 'no', '0', 'inactive'].includes(text)) return false;
    throw new ApiError(400, 'Enter true or false');
  }

  if (rule.type === 'enum') {
    const text = String(value).trim();
    if (!rule.options.includes(text)) throw new ApiError(400, `Allowed values: ${rule.options.join(', ')}`);
    return text;
  }

  if (rule.type === 'date') {
    const text = String(value).trim();
    if (!/^\d{4}-\d{2}-\d{2}$/.test(text)) throw new ApiError(400, 'Use YYYY-MM-DD date format');
    return text;
  }

  const text = String(value).trim();
  if (!text && rule.nullable) return null;
  if (!text && !rule.nullable) throw new ApiError(400, 'This cell cannot be blank');
  if (rule.max && text.length > rule.max) throw new ApiError(400, `Maximum ${rule.max} characters allowed`);
  if (rule.regex && !rule.regex.test(text)) throw new ApiError(400, 'Value format is not valid');
  return text;
}

async function fetchWorkspaceRow(client, config, rowId) {
  const result = await client.query(
    `SELECT *
     FROM (${config.sourceSql}) source
     WHERE id = $1`,
    [rowId]
  );
  return result.rows[0] || null;
}

async function auditCellEdit(client, req, config, rowId, field, oldValue, newValue) {
  await client.query(
    `INSERT INTO workspace_edit_audit (table_key, row_id, field_name, old_value, new_value, edited_by)
     VALUES ($1,$2,$3,$4,$5,$6)`,
    [
      config.key,
      rowId,
      field,
      oldValue === null || oldValue === undefined ? null : String(oldValue),
      newValue === null || newValue === undefined ? null : String(newValue),
      req.user.id
    ]
  );
}

async function updateStandardRow(client, config, rowId, field, value) {
  const updatedAtSql = config.hasUpdatedAt === false ? '' : ', updated_at = NOW()';
  await client.query(
    `UPDATE ${config.baseTable}
     SET ${field} = $1${updatedAtSql}
     WHERE id = $2`,
    [value, rowId]
  );
}

async function updateExpenseByTrip(client, rowId, field, value) {
  const defaults = {
    diesel_litres: 0,
    diesel_cost: 0,
    driver_allowance: 0,
    toll: 0,
    other_expenses: 0
  };
  defaults[field] = value;
  await client.query(
    `INSERT INTO expenses (trip_id, diesel_litres, diesel_cost, driver_allowance, toll, other_expenses)
     VALUES ($1,$2,$3,$4,$5,$6)
     ON CONFLICT (trip_id) DO UPDATE
     SET ${field} = EXCLUDED.${field},
      updated_at = NOW()`,
    [
      rowId,
      defaults.diesel_litres,
      defaults.diesel_cost,
      defaults.driver_allowance,
      defaults.toll,
      defaults.other_expenses
    ]
  );
}

function toCsvValue(value) {
  if (value === null || value === undefined) return '';
  const text = String(value);
  if (/[",\n\r]/.test(text)) return `"${text.replaceAll('"', '""')}"`;
  return text;
}

export async function listWorkspaceTables(_req, res, next) {
  try {
    res.json({
      tables: Object.values(workspaceTables).map(publicConfig),
      modes: [
        { key: 'dashboard', label: 'Modern Dashboard', description: 'Executive command center and live exceptions.' },
        { key: 'spreadsheet', label: 'Spreadsheet Mode', description: 'Excel-like power-user operations on PostgreSQL data.' }
      ]
    });
  } catch (error) {
    next(error);
  }
}

export async function listWorkspaceRows(req, res, next) {
  try {
    const config = getTableConfig(req.params.tableKey);
    const built = buildListQuery(config, req.query);
    const result = await query(built.sql, built.values);
    const rows = result.rows.map(({ __total_count, ...row }) => row);
    const total = Number(result.rows[0]?.__total_count || 0);
    res.json({
      table: publicConfig(config),
      rows,
      page: built.page,
      pageSize: built.pageSize,
      total,
      totalPages: Math.max(1, Math.ceil(total / built.pageSize))
    });
  } catch (error) {
    next(error);
  }
}

export async function exportWorkspaceRows(req, res, next) {
  try {
    const config = getTableConfig(req.params.tableKey);
    const built = buildListQuery(config, req.query, { exportMode: true });
    const result = await query(built.sql, built.values);
    const requestedColumns = String(req.query.columns || '')
      .split(',')
      .map((item) => item.trim())
      .filter(Boolean);
    const allowedColumns = config.columns.map((column) => column.key);
    const exportColumns = requestedColumns.length
      ? requestedColumns.filter((key) => allowedColumns.includes(key))
      : allowedColumns;
    const header = exportColumns.map((key) => config.columns.find((column) => column.key === key)?.label || key);
    const lines = [
      header.map(toCsvValue).join(','),
      ...result.rows.map((row) => exportColumns.map((key) => toCsvValue(row[key])).join(','))
    ];
    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('Content-Disposition', `attachment; filename="${config.key}-workspace.csv"`);
    res.send(lines.join('\n'));
  } catch (error) {
    next(error);
  }
}

export async function updateWorkspaceCell(req, res, next) {
  try {
    const config = getTableConfig(req.params.tableKey);
    const { id } = req.params;
    const { field, value } = req.body;
    if (!uuidPattern.test(id)) throw new ApiError(400, 'Invalid row id');
    if (!field || !config.editable?.[field]) throw new ApiError(400, 'This column is not editable');

    const rule = config.editable[field];
    const normalized = normalizeWorkspaceValue(rule, value);
    const result = await withTransaction(async (client) => {
      const before = await fetchWorkspaceRow(client, config, id);
      if (!before) throw new ApiError(404, 'Workspace row not found');

      if (config.updateMode === 'expenseByTrip') {
        await updateExpenseByTrip(client, id, field, normalized);
      } else {
        await updateStandardRow(client, config, id, field, normalized);
      }

      await auditCellEdit(client, req, config, id, field, before[field], normalized);
      const after = await fetchWorkspaceRow(client, config, id);
      return after;
    });
    res.json({ row: result });
  } catch (error) {
    next(error);
  }
}

export async function getWorkspaceHistory(req, res, next) {
  try {
    const config = getTableConfig(req.params.tableKey);
    if (!uuidPattern.test(req.params.id)) throw new ApiError(400, 'Invalid row id');
    const result = await query(
      `SELECT a.*, u.name AS edited_by_name
       FROM workspace_edit_audit a
       LEFT JOIN users u ON u.id = a.edited_by
       WHERE a.table_key = $1 AND a.row_id = $2
       ORDER BY a.created_at DESC
       LIMIT 80`,
      [config.key, req.params.id]
    );
    res.json(result.rows);
  } catch (error) {
    next(error);
  }
}

export async function listWorkspaceViews(req, res, next) {
  try {
    const config = getTableConfig(req.params.tableKey);
    const result = await query(
      `SELECT *
       FROM workspace_saved_views
       WHERE user_id = $1 AND table_key = $2
       ORDER BY is_default DESC, name ASC`,
      [req.user.id, config.key]
    );
    res.json(result.rows);
  } catch (error) {
    next(error);
  }
}

export async function saveWorkspaceView(req, res, next) {
  try {
    const config = getTableConfig(req.params.tableKey);
    const name = String(req.body.name || '').trim();
    if (name.length < 2) throw new ApiError(400, 'View name is required');
    const viewConfig = req.body.view_config && typeof req.body.view_config === 'object'
      ? req.body.view_config
      : {};
    const isDefault = Boolean(req.body.is_default);

    const result = await withTransaction(async (client) => {
      if (isDefault) {
        await client.query(
          'UPDATE workspace_saved_views SET is_default = FALSE WHERE user_id = $1 AND table_key = $2',
          [req.user.id, config.key]
        );
      }
      const saved = await client.query(
        `INSERT INTO workspace_saved_views (user_id, table_key, name, view_config, is_default)
         VALUES ($1,$2,$3,$4,$5)
         ON CONFLICT (user_id, table_key, name) DO UPDATE
         SET view_config = EXCLUDED.view_config,
          is_default = EXCLUDED.is_default,
          updated_at = NOW()
         RETURNING *`,
        [req.user.id, config.key, name, viewConfig, isDefault]
      );
      return saved.rows[0];
    });
    res.status(201).json(result);
  } catch (error) {
    next(error);
  }
}

export async function deleteWorkspaceView(req, res, next) {
  try {
    const result = await query(
      'DELETE FROM workspace_saved_views WHERE id = $1 AND user_id = $2 RETURNING *',
      [req.params.viewId, req.user.id]
    );
    if (!result.rows[0]) throw new ApiError(404, 'Saved view not found');
    res.json({ message: 'View removed', view: result.rows[0] });
  } catch (error) {
    next(error);
  }
}

export async function getWorkspaceInsights(_req, res, next) {
  try {
    const result = await query(`
      SELECT
        (SELECT COUNT(*)::INT FROM delivery_order_progress WHERE tracking_status IN ('behind', 'expired')) AS delivery_pressure,
        (SELECT COUNT(*)::INT FROM compliance_reminders WHERE reminder_state IN ('overdue', 'due_soon')) AS document_pressure,
        (SELECT COUNT(*)::INT FROM trip_financials WHERE abnormal_diesel = TRUE) AS diesel_flags,
        (SELECT COUNT(*)::INT FROM trip_halt_logs WHERE ended_at IS NULL) AS active_halts,
        (SELECT ROUND(AVG(total_expense / NULLIF(weight_tons, 0)), 2) FROM trip_financials WHERE weight_tons > 0) AS avg_cost_per_ton,
        (SELECT ROUND(AVG(freight / NULLIF(distance_km, 0)), 2) FROM trip_financials WHERE distance_km > 0) AS avg_earning_per_km
    `);
    res.json(result.rows[0]);
  } catch (error) {
    next(error);
  }
}

export async function getSheetsStatus(_req, res, next) {
  try {
    const jobs = await query(
      `SELECT id, name, table_key, sheet_name_pattern, folder_name, sync_mode, is_active, last_status, last_run_at, next_run_at
       FROM google_sheet_sync_jobs
       ORDER BY created_at DESC
       LIMIT 50`
    );
    res.json({
      connected: Boolean(process.env.GOOGLE_CLIENT_ID && process.env.GOOGLE_CLIENT_SECRET && process.env.GOOGLE_REDIRECT_URI),
      mode: 'postgres_source_of_truth',
      note: 'Google Sheets sync is configured as an export/collaboration layer. It never replaces PostgreSQL.',
      requiredEnv: ['GOOGLE_CLIENT_ID', 'GOOGLE_CLIENT_SECRET', 'GOOGLE_REDIRECT_URI'],
      jobs: jobs.rows
    });
  } catch (error) {
    next(error);
  }
}

export async function createSheetSyncJob(req, res, next) {
  try {
    const config = getTableConfig(req.body.table_key);
    const name = String(req.body.name || '').trim();
    if (name.length < 2) throw new ApiError(400, 'Job name is required');
    const sheetNamePattern = String(req.body.sheet_name_pattern || `${config.label} - {{date}}`).trim();
    const result = await query(
      `INSERT INTO google_sheet_sync_jobs (
        name, table_key, sheet_name_pattern, folder_name, schedule_label, sync_mode, view_config, is_active, created_by
       )
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)
       RETURNING *`,
      [
        name,
        config.key,
        sheetNamePattern,
        req.body.folder_name || null,
        req.body.schedule_label || null,
        req.body.sync_mode || 'export_only',
        req.body.view_config || {},
        Boolean(req.body.is_active) && Boolean(process.env.GOOGLE_CLIENT_ID),
        req.user.id
      ]
    );
    res.status(201).json(result.rows[0]);
  } catch (error) {
    next(error);
  }
}

export async function getAutomationBlueprint(_req, res, next) {
  try {
    const rules = await query(
      `SELECT id, name, trigger_key, conditions, actions, is_active, created_at, updated_at
       FROM automation_rules
       ORDER BY created_at DESC
       LIMIT 50`
    );
    res.json({
      triggers: [
        'trip.created',
        'trip.delayed',
        'vehicle.dispatch_blocked',
        'payment.overdue',
        'diesel.abnormal',
        'document.expiring',
        'driver.absent',
        'gps.offline'
      ],
      actions: [
        'notify.manager',
        'create.task',
        'export.google_sheet',
        'send.email',
        'send.webhook',
        'generate.report'
      ],
      externalActionsRequireCredentials: ['send.whatsapp', 'send.sms', 'export.google_sheet'],
      rules: rules.rows
    });
  } catch (error) {
    next(error);
  }
}
