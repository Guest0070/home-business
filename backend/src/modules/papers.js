import { Router } from 'express';
import { z } from 'zod';
import { query } from '../config/db.js';
import { today } from '../config/env.js';
import { can } from '../config/permissions.js';
import { validate } from '../middleware/validate.js';
import { companyRow, hireStatement, invoiceData, lrData, partyStatement } from '../services/paperData.js';
import { addHire, addInvoice, addLr, addMissing, addNote, addPhoto, addStatement, addTrouble, Book, lookAtPhoto, lrCopies, makePdf, openPdf, salarySlipPdf, wholePng } from '../services/pdf.js';
import { ApiError } from '../utils/apiError.js';
import { body, f, idParam } from '../utils/fields.js';
import { allow, handle } from '../utils/handler.js';

// Papers as PDF files, ready to send, and a record of who sent what to whom.
const router = Router();
const nameFor = (...parts) => `${parts.filter(Boolean).join(' ').replace(/[^\w.\- ()]+/g, '-').replace(/^[-. ]+|[-. ]+$/g, '').slice(0, 120) || 'paper'}.pdf`;
const heads = (res, name) => { res.setHeader('Content-Type', 'application/pdf'); res.setHeader('Content-Disposition', `attachment; filename="${name}"`); };
const send = (res, name, bytes) => { heads(res, name); res.send(bytes); };

router.get('/lr/:id', allow('ops.view'), validate(idParam), handle(async (req, res) => {
  const copies = req.query.copies ? [...new Set(String(req.query.copies).split(','))] : ['consignee'];
  if (copies.some((c) => !Object.hasOwn(lrCopies, c))) throw new ApiError(400, 'Choose the consignee, driver or office copy');
  const data = await lrData(req.params.id);
  send(res, nameFor(data.trip.lr_number || 'Lorry receipt'), await makePdf(`Lorry receipt ${data.trip.lr_number || ''}`, (book) => addLr(book, data, copies)));
}));
router.get('/invoice/:id', allow('money.view'), validate(idParam), handle(async (req, res) => {
  const invoice = await invoiceData(req.params.id);
  send(res, nameFor(invoice.invoice_no), await makePdf(`Invoice ${invoice.invoice_no}`, (book) => addInvoice(book, invoice)));
}));
router.get('/note/:id', allow('money.view'), validate(idParam), handle(async (req, res) => {
  const note = (await query('SELECT * FROM credit_notes WHERE id = $1', [req.params.id])).rows[0];
  if (!note) throw new ApiError(404, 'Note not found');
  const invoice = await invoiceData(note.invoice_id);
  send(res, nameFor(note.note_no), await makePdf(`${note.kind === 'credit' ? 'Credit' : 'Debit'} note ${note.note_no}`, (book) => addNote(book, note, invoice)));
}));
router.get('/statement/:id', allow('money.view'), validate(idParam), handle(async (req, res) => {
  const [data, company] = await Promise.all([partyStatement(req.params.id, req.query), companyRow()]);
  send(res, nameFor('Statement', data.party.name, data.to), await makePdf(`Account statement, ${data.party.name}`, (book) => addStatement(book, data, company)));
}));
router.get('/hire', allow('money.view'), handle(async (req, res) => {
  const [data, company] = await Promise.all([hireStatement(req.query.owner, 5000), companyRow()]);
  send(res, nameFor('Hire', data.owner_name, today()), await makePdf(`Truck hire account, ${data.owner_name}`, (book) => addHire(book, data, company, today())));
}));
router.get('/salary/:id', allow('salary.view'), validate(idParam), handle(async (req, res) => {
  const row = (await query('SELECT s.*, d.name, d.phone FROM salary_sheets s JOIN drivers d ON d.id = s.driver_id WHERE s.id = $1', [req.params.id])).rows[0];
  if (!row) throw new ApiError(404, 'Salary slip not found');
  send(res, nameFor('Salary', row.name, row.month.slice(0, 7)), await salarySlipPdf(row, await companyRow()));
}));

// ---------------------------------------------------------------- the invoice with every LR and slip behind it
const fileBytes = async (id) => (await query('SELECT data FROM attachments WHERE id = $1', [id])).rows[0]?.data;
/** Why a file cannot go into the PDF, or for a photo its size and turn. Reads one file at a time. */
async function inspect(file) {
  if (file.mime_type === 'image/webp') return { reason: 'a WebP picture, send it as JPG or take the photo again' };
  if (file.mime_type === 'application/pdf') {
    const bytes = await fileBytes(file.id);
    const pages = bytes ? await openPdf(bytes) : 'the file was removed';
    return Array.isArray(pages) ? {} : { reason: pages };
  }
  // the size of a photo stands near its start, unless the camera put a large preview before it
  const start = (await query('SELECT SUBSTRING(data FROM 1 FOR 131072) AS data FROM attachments WHERE id = $1', [file.id])).rows[0]?.data;
  if (!start) return { reason: 'the file was removed' };
  const look = lookAtPhoto(start) || (file.size_bytes > start.length && lookAtPhoto(await fileBytes(file.id) || start));
  if (look?.type === 'png' && !wholePng(await fileBytes(file.id) || start)) return { reason: 'the photo is damaged' };
  return look ? look.tooBig ? { reason: 'the picture has too many dots, take the photo again' } : { look } : { reason: 'the photo is damaged' };
}
async function bundleParts(invoiceId) {
  const invoice = await invoiceData(invoiceId);
  const trips = [...new Map([...invoice.lines].sort((a, b) => a.trip_date.localeCompare(b.trip_date) || a.line_no - b.line_no).map((l) => [l.trip_id, l])).values()]
    .map((l) => ({ trip_id: l.trip_id, lr_number: l.lr_number, vehicle_no: l.vehicle_no, trip_date: l.trip_date, files: [] }));
  const byId = new Map(trips.map((t) => [t.trip_id, t]));
  const files = (await query(
    `SELECT id, entity_id, label, file_name, mime_type, size_bytes FROM attachments
     WHERE entity_type = 'trip' AND entity_id = ANY($1::uuid[]) AND LOWER(TRIM(COALESCE(label, ''))) <> 'loading slip' ORDER BY created_at, id`, [[...byId.keys()]])).rows;
  for (const file of files) byId.get(file.entity_id).files.push({ ...file, ...(await inspect(file)) });
  const plain = ({ files: _files, ...t }) => t;
  return { invoice, trips, check: {
    invoice_no: invoice.invoice_no, trips: trips.length, slips: files.length,
    size_bytes: files.reduce((sum, x) => sum + x.size_bytes, 0),
    missing: trips.filter((t) => !t.files.length).map(plain),
    cannot: trips.flatMap((t) => t.files.filter((x) => x.reason).map((x) => ({ ...plain(t), file_id: x.id, label: x.label, file_name: x.file_name, reason: x.reason })))
  } };
}
router.get('/bundle/:id/check', allow('money.view'), validate(idParam), handle(async (req) => (await bundleParts(req.params.id)).check));
router.get('/bundle/:id', allow('money.view'), validate(idParam), handle(async (req, res) => {
  const { invoice, trips, check } = await bundleParts(req.params.id);
  heads(res, nameFor(invoice.invoice_no, 'with slips'));
  const book = await Book.open(`Invoice ${invoice.invoice_no} with slips`, async (bytes) => {
    if (res.destroyed) throw Object.assign(new Error('The download was stopped'), { gone: true });
    // wait for a slow phone to take what it has before reading the next photo
    if (!res.write(bytes)) await new Promise((next) => { const go = () => { res.off('drain', go); res.off('close', go); next(); }; res.on('drain', go); res.on('close', go); });
  });
  try {
    await addInvoice(book, invoice);
    if (check.missing.length || check.cannot.length) await addMissing(book, check);
    for (const trip of trips) {
      await addLr(book, await lrData(trip.trip_id));
      for (const file of trip.files) {
        let { reason } = file;
        if (!reason) {
          const bytes = await fileBytes(file.id);
          if (!bytes) reason = 'the file was removed';
          else if (file.look) reason = await addPhoto(book, trip, file, bytes, file.look) ? null : 'the photo is damaged';
          else reason = await book.join(bytes);
        }
        if (reason) await addTrouble(book, trip, file, reason);
      }
    }
    await book.close();
    res.end();
  } catch (error) { if (!error.gone) throw error; }
}));

// ---------------------------------------------------------------- when a paper went out
const kinds = {
  lr: ['ops.view', 'SELECT 1 FROM trips WHERE id = $1::uuid'], invoice: ['money.view', 'SELECT 1 FROM invoices WHERE id = $1::uuid'], bundle: ['money.view', 'SELECT 1 FROM invoices WHERE id = $1::uuid'],
  statement: ['money.view', 'SELECT 1 FROM factories WHERE id = $1::uuid'], reminder: ['money.view', 'SELECT 1 FROM factories WHERE id = $1::uuid'], credit_note: ['money.view', 'SELECT 1 FROM credit_notes WHERE id = $1::uuid'],
  hire: ['money.view', 'SELECT 1 FROM hire_ledger WHERE id = $1']
};
router.post('/sent', allow('ops.view'), validate(body({ kind: z.enum(Object.keys(kinds)), id: f.text(200), to: f.optText(160) })), handle(async (req) => {
  const { kind, to } = req.body;
  const [permission, exists] = kinds[kind];
  if (!can(req.user, permission)) throw new ApiError(403, 'Your login is not allowed to do this. Ask the owner to change your role.');
  // a truck owner has no record of his own, only a name
  const id = kind === 'hire' ? req.body.id.toLowerCase() : req.body.id;
  if ((kind !== 'hire' && !z.guid().safeParse(id).success) || !(await query(exists, [id])).rows[0]) throw new ApiError(404, 'That paper was not found');
  return (await query('INSERT INTO paper_sends (kind, entity_id, sent_to, sent_by) VALUES ($1, $2, $3, $4) RETURNING id, sent_to, sent_at',
    [kind === 'hire' ? 'statement' : kind, kind === 'hire' ? `hire:${id}` : id, to || null, req.user.id])).rows[0];
}, 201));
router.get('/sent/:id', allow('ops.view'), handle(async (req) => (await query(
  `SELECT s.id, s.kind, s.sent_to, s.sent_at, u.name AS sent_by FROM paper_sends s LEFT JOIN users u ON u.id = s.sent_by
   WHERE s.entity_id = $1 AND (s.kind = 'lr' OR $2) ORDER BY s.sent_at DESC LIMIT 20`, [req.params.id.startsWith('hire:') ? req.params.id.toLowerCase() : req.params.id, can(req.user, 'money.view')])).rows));

export default router;
