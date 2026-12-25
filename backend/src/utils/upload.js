import ExcelJS from 'exceljs';
import multer from 'multer';
import { requestContext } from '../config/context.js';
import { ApiError } from './apiError.js';

/** Accepts one in-memory file. Reading the upload loses the request context, so it is set again here. */
export function uploadFile(extensions, maxMb = 8) {
  const single = multer({
    storage: multer.memoryStorage(),
    limits: { fileSize: maxMb * 1024 * 1024, files: 1, fields: 20 },
    fileFilter: (_req, file, done) => {
      const name = file.originalname.toLowerCase();
      if (extensions.some((e) => name.endsWith(e))) done(null, true);
      else done(new ApiError(400, `Choose a ${extensions.join(' or ')} file`));
    }
  }).single('file');
  return (req, res, next) => single(req, res, (error) => {
    if (error) return next(error);
    if (!req.file) return next(new ApiError(400, 'Choose a file first'));
    return requestContext.run({ userId: req.user?.id }, next);
  });
}

/** Reads an Excel file, and says so plainly when it is locked, damaged or not Excel at all. */
export async function openWorkbook(buffer) {
  const workbook = new ExcelJS.Workbook();
  try { await workbook.xlsx.load(buffer); } catch { throw new ApiError(400, 'This file could not be opened. Save it again in Excel as .xlsx, without a password.'); }
  return workbook;
}

export async function sendWorkbook(res, workbook, filename) {
  res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
  res.setHeader('Content-Disposition', `attachment; filename="${filename}"`);
  await workbook.xlsx.write(res);
  res.end();
}

/** Database amounts arrive as text. Excel can only add them up if they are written as numbers. */
export function excelRows(result) {
  const amounts = result.fields.filter((field) => field.dataTypeID === 1700).map((field) => field.name);
  for (const row of result.rows) for (const name of amounts) if (row[name] !== null) row[name] = Number(row[name]);
  return result.rows;
}

/**
 * Writes a long list to Excel row by row while it downloads. Building the whole file first took
 * hundreds of MB and made everyone else wait; this lets other requests in between every few rows.
 */
export async function streamSheet(res, filename, name, prepare, rows) {
  res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
  res.setHeader('Content-Disposition', `attachment; filename="${filename}"`);
  const workbook = new ExcelJS.stream.xlsx.WorkbookWriter({ stream: res, useStyles: true });
  workbook.creator = 'Coal TMS';
  const sheet = workbook.addWorksheet(name, { views: [{ state: 'frozen', ySplit: 1 }] });
  prepare(sheet);
  for (const [i, row] of rows.entries()) {
    sheet.addRow(row).commit();
    if (i % 50 === 49) {
      await new Promise(setImmediate);
      if (res.destroyed) return; // the person cancelled the download
    }
  }
  sheet.commit();
  await workbook.commit();
}
