import { isProduction } from '../config/env.js';
import { ApiError } from '../utils/apiError.js';

export function notFound(req, _res, next) {
  next(new ApiError(404, `Route not found: ${req.method} ${req.path}`));
}

const duplicateMessages = {
  trips_lr_number_key: 'That LR number is already used by another trip',
  vehicles_vehicle_no_key: 'That truck number is already in the list',
  drivers_license_no_key: 'Another driver already has that licence number',
  factories_name_key: 'A party with that name already exists',
  mines_name_key: 'A mine with that name already exists',
  routes_mine_id_factory_id_key: 'That route already exists',
  delivery_orders_do_number_key: 'That D.O. number already exists',
  users_email_key: 'That email already has a login',
  users_phone_key: 'That phone number already has a login',
  users_driver_id_key: 'That driver already has a login',
  traffic_challans_challan_no_key: 'That challan number is already recorded',
  bank_accounts_account_name_key: 'A bank account with that name already exists',
  suppliers_name_key: 'An account with that name already exists',
  supplier_entries_bill_key: 'That bill number is already recorded for this shop',
  salary_sheets_driver_id_month_key: 'One of these drivers is already paid for that month',
  tyres_serial_key: 'A tyre with that serial number is already in the list',
  tyres_wheel_key: 'There is already a tyre on that wheel. Take it off first.',
  freight_rates_mine_id_factory_id_from_date_key: 'There is already a rate for this route from that date',
  service_items_name_key: 'That service is already in the plan',
  idx_invoice_lines_leg: 'One of these trips is already on another invoice'
};

export function errorHandler(error, _req, res, _next) {
  if (res.headersSent) { // a download that failed half way: break it off so nobody keeps a cut file
    console.error(error);
    res.destroy();
    return;
  }
  let statusCode = error.statusCode || 500;
  let message = error.message;
  if (error.code === 'TMS01') statusCode = 409;
  else if (['40P01', '40001'].includes(error.code)) {
    statusCode = 409;
    message = 'Someone else was saving the same thing at that moment. Nothing was saved, please try again.';
  } else if (['22021', '22P05'].includes(error.code)) {
    statusCode = 400;
    message = 'The text holds a character that cannot be saved';
  } else if (error.code === '22001') {
    statusCode = 400;
    message = 'One of the texts is too long';
  }
  else if (error.code === '23505') {
    statusCode = 409;
    message = duplicateMessages[error.constraint] || 'That record already exists';
  } else if (error.code === '23503') {
    statusCode = 409;
    message = 'This record is used elsewhere, so it cannot be removed';
  } else if (['23514', '22P02', '22003', '22007', '22008', '23502'].includes(error.code)) {
    statusCode = 400;
    message = 'One of the values is not allowed. Check the numbers and dates.';
  } else if (error.name === 'MulterError') {
    statusCode = 400;
    message = error.code === 'LIMIT_FILE_SIZE' ? 'That file is too large' : 'The upload could not be read';
  } else if (error.type === 'entity.parse.failed') {
    statusCode = 400;
    message = 'The request could not be read';
  } else if (error.type === 'entity.too.large') statusCode = 413;

  if (statusCode >= 500 && !(error instanceof ApiError)) {
    console.error(error);
    message = 'Something went wrong on the server. Nothing was saved.';
  }
  const body = { message };
  if (error.details && statusCode < 500) body.details = error.details;
  if (!isProduction && statusCode >= 500) body.stack = error.stack;
  res.status(statusCode).json(body);
}
