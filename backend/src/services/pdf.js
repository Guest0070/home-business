// A4 papers as PDF: the same content as the printed screens, so every phone and computer sends the same page.
import { readFile } from 'node:fs/promises';
import fontkit from '@pdf-lib/fontkit';
import { PDFArray, PDFDocument, PDFHexString, PDFName, PDFObjectCopier, PDFRef } from 'pdf-lib';

// fontkit's Hindi shaping was compiled for a helper it does not bring along. This is the little it uses: one generator, no try or catch.
globalThis.regeneratorRuntime ??= {
  mark: (fn) => fn,
  *wrap(step, _outer, self) {
    const at = { prev: 0, next: 0, over: false, stop() { this.over = true; } };
    for (;;) { const value = step.call(self, at); if (at.over) return; yield value; }
  }
};

const W = 595.28; const H = 841.89; const EDGE = 36; const INNER = W - EDGE * 2;
const ink = '0.07 0.07 0.07'; const soft = '0.33 0.33 0.33'; const red = '0.66 0.13 0.1';

// ---------------------------------------------------------------- words and numbers, the same as frontend/src/lib/format.js
const num = (v) => Number(v || 0);
export const rupees = (v) => `${num(v) < 0 ? '−' : ''}₹${Math.abs(num(v)).toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
const number = (v, digits = 0) => (v === null || v === undefined || v === '' ? '' : num(v).toLocaleString('en-IN', { maximumFractionDigits: digits }));
export const fullDate = (text) => { if (!text) return ''; const [y, m, d] = String(text).slice(0, 10).split('-').map(Number); return new Date(Date.UTC(y, m - 1, d)).toLocaleDateString('en-IN', { day: '2-digit', month: 'short', year: 'numeric', timeZone: 'UTC' }); };
const dateTime = (value) => (value ? new Date(value).toLocaleString('en-IN', { day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit', timeZone: 'Asia/Kolkata' }) : '');
const route = (from, to) => [from, to].filter(Boolean).join(' to ') || 'Route not set';
const list = (...parts) => parts.filter(Boolean).join(', ');
const ones = ['', 'One', 'Two', 'Three', 'Four', 'Five', 'Six', 'Seven', 'Eight', 'Nine', 'Ten', 'Eleven', 'Twelve', 'Thirteen', 'Fourteen', 'Fifteen', 'Sixteen', 'Seventeen', 'Eighteen', 'Nineteen'];
const tens = ['', '', 'Twenty', 'Thirty', 'Forty', 'Fifty', 'Sixty', 'Seventy', 'Eighty', 'Ninety'];
const below1000 = (n) => [n >= 100 ? `${ones[Math.floor(n / 100)]} Hundred` : '', n % 100 < 20 ? ones[n % 100] : `${tens[Math.floor((n % 100) / 10)]} ${ones[n % 10]}`].filter(Boolean).join(' ').trim();
export function amountInWords(value) {
  const paise = Math.round(num(value) * 100);
  let n = Math.floor(paise / 100);
  const parts = [];
  const crore = Math.floor(n / 1e7);
  if (crore) parts.push(`${crore >= 1000 ? amountInWords(crore).replace(/^Rupees | Only$/g, '') : below1000(crore)} Crore`);
  n %= 1e7;
  if (n >= 1e5) parts.push(`${below1000(Math.floor(n / 1e5))} Lakh`);
  n %= 1e5;
  if (n >= 1000) parts.push(`${below1000(Math.floor(n / 1000))} Thousand`);
  if (n % 1000) parts.push(below1000(n % 1000));
  return `Rupees ${parts.join(' ') || 'Zero'}${paise % 100 ? ` and ${below1000(paise % 100)} Paise` : ''} Only`;
}

// ---------------------------------------------------------------- the file
const n2 = (v) => String(Math.round(v * 100) / 100);
const latin = (text) => Uint8Array.from(text, (c) => c.charCodeAt(0) & 255);
const pieces = new Intl.Segmenter('hi', { granularity: 'grapheme' });
let fontFiles;
const readFonts = () => { fontFiles ??= Promise.all(['400', '600'].map((w) => readFile(new URL(`../../assets/fonts/mukta-${w}.ttf`, import.meta.url)))).catch((error) => { fontFiles = null; throw error; }); return fontFiles; };

/**
 * One PDF, written out page by page. A bill with a hundred slip photos would not fit in memory,
 * so each finished page and photo goes to `write` at once and only its place in the file is kept.
 */
export class Book {
  static async open(title, write) {
    const book = new Book();
    const doc = await PDFDocument.create({ updateMetadata: false });
    doc.registerFontkit(fontkit);
    const files = await readFonts();
    book.doc = doc; book.ctx = doc.context; book.title = title; book.sink = write; book.at = 0; book.places = new Map(); book.kids = []; book.waiting = [];
    book.fonts = [];
    for (const file of files) { const font = await doc.embedFont(file, { subset: true }); book.fonts.push({ font, known: new Set(font.getCharacterSet()), wide: new Map() }); }
    book.root = book.ctx.nextRef();
    book.keep = new Set(book.ctx.enumerateIndirectObjects().map(([ref]) => ref));
    await book.put(new Uint8Array([...latin('%PDF-1.7\n%'), 200, 201, 202, 203, 10]));
    return book;
  }
  async put(bytes) { this.at += bytes.length; await this.sink(bytes); }

  // ---- text
  /** Leaves out signs the font does not have. Letters it lacks lose their accent or become “?”, never an error. */
  clean(text) {
    const has = (s) => [...s].every((c) => this.fonts[0].known.has(c.codePointAt(0)));
    const all = String(text ?? '').normalize('NFC').replace(/\r\n?/g, '\n').replace(/[\t\u00a0]/g, ' ').replace(/[\u0000-\u0009\u000b-\u001f\u007f-\u009f\u200b\u200e\u200f\u2028-\u202e\u2060-\u2069\ufeff]/g, '');
    if (has(all.replaceAll('\n', ''))) return all;
    let out = '';
    for (const { segment: s } of pieces.segment(all)) {
      if (s === '\n' || has(s)) { out += s; continue; }
      const plain = s.normalize('NFKD').replace(/\p{M}/gu, '');
      if (plain && has(plain)) out += plain;
      else if (/\p{Script=Devanagari}/u.test(s)) out += [...s].filter(has).join('');
      else if (!/\p{Extended_Pictographic}|\p{Regional_Indicator}|\p{Cf}/u.test(s)) out += '?';
    }
    return out;
  }
  /** Hindi letters join by other rules than English ones, so each script is shaped by itself. */
  runs(text) { return text.match(/[\p{Script=Devanagari}\u200c\u200d]+(?:[ ।॥]+[\p{Script=Devanagari}\u200c\u200d]+)*|[^\p{Script=Devanagari}\u200c\u200d]+/gu) || []; }
  shape(text, bold) {
    const { font } = this.fonts[bold ? 1 : 0];
    return this.runs(text).map((run) => {
      try { return font.encodeText(run).toString(); } catch { return [...run].map((c) => { try { return font.encodeText(c).toString(); } catch { return ''; } }).join(''); }
    }).filter(Boolean).join(' Tj ') || '<>';
  }
  width(text, size, bold) {
    const f = this.fonts[bold ? 1 : 0];
    let w = f.wide.get(text);
    if (w === undefined) {
      w = this.runs(text).reduce((sum, run) => { try { return sum + f.font.widthOfTextAtSize(run, 1000); } catch { return sum + run.length * 600; } }, 0) / 1000;
      if (f.wide.size > 20000) f.wide.clear();
      f.wide.set(text, w);
    }
    return w * size;
  }
  wrap(text, room, size, bold) {
    const lines = [];
    for (const para of this.clean(text).split('\n')) {
      let line = '';
      for (const word of para.split(/ +/)) {
        const longer = line ? `${line} ${word}` : word;
        if (this.width(longer, size, bold) <= room) { line = longer; continue; }
        if (line) lines.push(line);
        line = word;
        if (this.width(word, size, bold) > room) { // a word wider than its box is cut between letters
          line = '';
          for (const { segment } of pieces.segment(word)) {
            if (line && this.width(line + segment, size, bold) > room) { lines.push(line); line = ''; }
            line += segment;
          }
        }
      }
      lines.push(line);
    }
    return lines;
  }

  // ---- pages
  page() { const page = { ops: [], images: [] }; this.waiting.push(page); return page; }
  /** Finishes the pages drawn so far, so nothing of them stays in memory. */
  async turn() {
    for (const p of this.waiting.splice(0)) {
      const contents = this.ctx.register(this.ctx.flateStream(latin(p.ops.join('\n'))));
      this.kids.push(this.ctx.register(this.ctx.obj({
        Type: 'Page', Parent: this.root, MediaBox: [0, 0, W, H], Contents: contents,
        Resources: { Font: { F0: this.fonts[0].font.ref, F1: this.fonts[1].font.ref }, XObject: Object.fromEntries(p.images.map((ref, i) => [`I${i}`, ref])) }
      })));
    }
    await this.emit();
  }
  async emit() {
    for (const [ref, object] of this.ctx.enumerateIndirectObjects()) {
      if (this.keep.has(ref)) continue;
      this.places.set(ref.objectNumber, this.at);
      const head = latin(`${ref.objectNumber} 0 obj\n`);
      const size = object.sizeInBytes();
      const bytes = new Uint8Array(head.length + size + 8);
      bytes.set(head);
      object.copyBytesInto(bytes, head.length);
      bytes.set(latin('\nendobj\n'), head.length + size);
      this.ctx.delete(ref);
      await this.put(bytes);
    }
  }
  /** Joins every page of another PDF. Returns why not when it is locked or damaged, and then leaves no trace of it. */
  async join(bytes) {
    await this.turn();
    const pages = await openPdf(bytes);
    if (!Array.isArray(pages)) return pages;
    try {
      const copier = PDFObjectCopier.for(pages[0].doc.context, this.ctx);
      const refs = pages.map((page) => {
        const leaf = copier.copy(page.node);
        leaf.set(PDFName.of('Parent'), this.root);
        leaf.delete(PDFName.of('AA'));
        return this.ctx.register(leaf);
      });
      this.ctx.enumerateIndirectObjects().forEach(([, object]) => object.sizeInBytes()); // an object that cannot be written shows itself here, before half a page is out
      this.kids.push(...refs);
      await this.emit();
      return null;
    } catch (error) {
      if (error?.gone) throw error;
      for (const [ref] of this.ctx.enumerateIndirectObjects()) if (!this.keep.has(ref)) this.ctx.delete(ref);
      return 'the PDF is damaged';
    }
  }
  /** Puts a photo in the file and gives back its number, or null when it cannot be read. */
  async photo(bytes, look) {
    const dict = { Type: 'XObject', Subtype: 'Image', Width: look.width, Height: look.height };
    let ref;
    if (look.type === 'jpg') {
      ref = this.ctx.register(this.ctx.stream(bytes, { ...dict, BitsPerComponent: 8, ColorSpace: ['', 'DeviceGray', '', 'DeviceRGB', 'DeviceCMYK'][look.colours], Filter: 'DCTDecode', ...(look.colours === 4 && { Decode: [1, 0, 1, 0, 1, 0, 1, 0] }) }));
    } else {
      try { const image = await this.doc.embedPng(bytes); await image.embed(); ref = image.ref; } catch { return null; } finally { this.doc.images.length = 0; }
    }
    await this.emit();
    return ref;
  }
  async close() {
    await this.turn();
    await this.doc.flush();
    await this.emit();
    const info = this.ctx.register(this.ctx.obj({}));
    const dict = this.ctx.lookup(info);
    dict.set(PDFName.of('Title'), PDFHexString.fromText(String(this.title))); dict.set(PDFName.of('Producer'), PDFHexString.fromText('Coal TMS'));
    this.ctx.assign(this.root, this.ctx.obj({ Type: 'Pages', Kids: this.kids, Count: this.kids.length }));
    const catalog = this.ctx.register(this.ctx.obj({ Type: 'Catalog', Pages: this.root, ViewerPreferences: { DisplayDocTitle: true } }));
    await this.emit();
    const start = this.at;
    const size = this.ctx.largestObjectNumber + 1;
    const rows = ['0000000000 65535 f '];
    for (let i = 1; i < size; i += 1) rows.push(this.places.has(i) ? `${String(this.places.get(i)).padStart(10, '0')} 00000 n ` : '0000000000 65535 f ');
    await this.put(latin(`xref\n0 ${size}\n${rows.join('\n')}\ntrailer\n<< /Size ${size} /Root ${catalog.objectNumber} 0 R /Info ${info.objectNumber} 0 R >>\nstartxref\n${start}\n%%EOF\n`));
  }
}

/** Counts pages without going round in circles: a small broken file can list the same page a million times. */
function countPages(doc) {
  const seen = new Set(); let pages = 0;
  const waiting = [doc.catalog.get(PDFName.of('Pages'))];
  while (waiting.length && pages <= 300) {
    const ref = waiting.pop();
    if (ref instanceof PDFRef) { if (seen.has(ref.tag)) throw new Error('A page is listed twice'); seen.add(ref.tag); }
    const node = doc.context.lookup(ref);
    const kids = node?.lookup?.(PDFName.of('Kids'));
    if (kids instanceof PDFArray) waiting.push(...kids.asArray()); else pages += 1;
  }
  return pages;
}

/** The pages of a PDF somebody attached, or a few words on why it cannot be used. */
export async function openPdf(bytes) {
  try {
    const doc = await PDFDocument.load(bytes, { updateMetadata: false });
    const count = countPages(doc);
    if (count > 300) return 'the PDF has more than 300 pages';
    const pages = doc.getPages();
    if (!pages.length) return 'the PDF is empty';
    pages.forEach((p) => p.getSize()); // a page that lost its size cannot be shown
    return pages;
  } catch (error) { return /encrypted/i.test(error?.message) ? 'the PDF is locked with a password' : 'the PDF is damaged'; }
}

/** True when a PNG reaches its own end mark, so it was not cut short on the way. */
export function wholePng(b) {
  for (let at = 8; at + 12 <= b.length; at += 12 + b.readUInt32BE(at)) if (b.toString('latin1', at + 4, at + 8) === 'IEND') return true;
  return false;
}

/** Size, colours and turn of a photo from its first bytes. A phone saves an upright photo lying down with a note to turn it. */
export function lookAtPhoto(b) {
  if (b[0] === 0x89) {
    if (b.length < 33 || b.toString('latin1', 12, 16) !== 'IHDR') return null;
    const width = b.readUInt32BE(16); const height = b.readUInt32BE(20);
    return width && height && b[24] <= 16 ? { type: 'png', width, height, turn: 1, tooBig: width * height > 1.6e7 } : null;
  }
  if (b[0] !== 0xff || b[1] !== 0xd8) return null;
  let turn = 1;
  for (let at = 2; at + 9 < b.length;) {
    if (b[at] !== 0xff) return null;
    const mark = b[at + 1];
    if (mark === 0xff) { at += 1; continue; }
    if (mark === 0x01 || (mark >= 0xd0 && mark <= 0xd7)) { at += 2; continue; }
    if (mark === 0xd9 || mark === 0xda) return null;
    const size = b.readUInt16BE(at + 2);
    if (mark === 0xe1 && b.toString('latin1', at + 4, at + 10) === 'Exif\0\0') turn = exifTurn(b.subarray(at + 10, at + 2 + size)) || turn;
    if (mark >= 0xc0 && mark <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(mark)) {
      const height = b.readUInt16BE(at + 5); const width = b.readUInt16BE(at + 7); const colours = b[at + 9];
      return mark <= 0xc2 && b[at + 4] === 8 && width && height && [1, 3, 4].includes(colours) ? { type: 'jpg', width, height, colours, turn } : null;
    }
    at += 2 + size;
  }
  return null;
}
function exifTurn(t) {
  try {
    const little = t.toString('latin1', 0, 2) === 'II';
    const u16 = (o) => (little ? t.readUInt16LE(o) : t.readUInt16BE(o)); const u32 = (o) => (little ? t.readUInt32LE(o) : t.readUInt32BE(o));
    const dir = u32(4);
    for (let i = 0; i < u16(dir); i += 1) if (u16(dir + 2 + i * 12) === 0x0112) { const v = u16(dir + 10 + i * 12); return v >= 1 && v <= 8 ? v : 1; }
  } catch { /* a cut note is no note */ }
  return 1;
}

// ---------------------------------------------------------------- drawing on pages
const LINE = 1.36;
/** Pages of one paper: writes from the top down and starts a new page, with the table heading again, when one is full. */
class Sheet {
  constructor(book, label) { this.book = book; this.label = label; this.pages = []; this.next(); }
  next() { this.page = this.book.page(); this.pages.push(this.page); this.y = H - EDGE; }
  get room() { return this.y - EDGE - 20; } // the last 20 points are for the page number
  need(height) { if (this.room < height) this.next(); }
  line(text, x, y, { size = 9.5, bold = false, color = ink, room = 0, align } = {}) {
    if (!text) return;
    const left = align === 'right' ? x + room - this.book.width(text, size, bold) : align === 'center' ? x + (room - this.book.width(text, size, bold)) / 2 : x;
    this.page.ops.push(`BT ${color} rg /F${bold ? 1 : 0} ${size} Tf 1 0 0 1 ${n2(left)} ${n2(y)} Tm ${this.book.shape(text, bold)} Tj ET`);
  }
  /** Writes wrapped lines and gives back how high they are. With `y` it leaves the place on the page alone. */
  text(text, { x = EDGE, room = INNER, size = 9.5, gap = 0, y, ...style } = {}) {
    if (text === null || text === undefined || text === '') return 0;
    const lines = this.book.wrap(text, room, size, style.bold);
    const step = size * LINE;
    if (y !== undefined) { lines.forEach((l, i) => this.line(l, x, y - size - i * step, { size, room, ...style })); return lines.length * step; }
    for (const l of lines) { this.need(step); this.line(l, x, this.y - size, { size, room, ...style }); this.y -= step; }
    this.y -= gap;
    return lines.length * step + gap;
  }
  box(x, y, w, h, fill) { this.page.ops.push(`${fill ? `0.945 g ${n2(x)} ${n2(y)} ${n2(w)} ${n2(h)} re f ` : ''}0.53 G 0.6 w ${n2(x)} ${n2(y)} ${n2(w)} ${n2(h)} re S`); }
  /** Two blocks side by side, each a list of [text, style]. */
  sides(left, right, share = 0.56) {
    const tall = (rows, room) => rows.filter(([t]) => t).reduce((sum, [t, s = {}]) => sum + this.book.wrap(t, room, s.size || 9.5, s.bold).length * (s.size || 9.5) * LINE, 0);
    const a = INNER * share - 12; const b = INNER * (1 - share);
    const height = Math.max(tall(left, a), tall(right, b));
    if (height > H - EDGE * 2 - 20) { [...left, ...right].forEach(([t, s]) => this.text(t, s)); return; }
    this.need(height);
    for (const [rows, x, room, align] of [[left, EDGE, a, 'left'], [right, W - EDGE - b, b, 'right']]) {
      let { y } = this;
      for (const [t, s = {}] of rows.filter((r) => r[0])) y -= this.text(t, { x, room, y, align, ...s });
    }
    this.y -= height;
  }
  /** cols: [{ w, label, num }], widths in shares. A cell is a text, or { t, bold, head, span, small }. */
  table(cols, rows, { x = EDGE, room = INNER, head = cols.some((c) => c.label), size = 9, foot = [], gap = 10, minHeight = 0 } = {}) {
    const total = cols.reduce((s, c) => s + c.w, 0);
    const wide = cols.map((c) => c.w / total * room);
    const step = size * LINE; const pad = 4;
    const measure = (cells, style) => {
      let at = 0;
      return cells.map((raw) => {
        const c = raw !== null && typeof raw === 'object' ? { ...style, ...raw } : { ...style, t: raw };
        const span = c.span || 1;
        const w = wide.slice(at, at + span).reduce((s, v) => s + v, 0);
        const left = x + wide.slice(0, at).reduce((s, v) => s + v, 0);
        const align = c.align || (cols[at + span - 1].num && span === 1 ? 'right' : 'left');
        at += span;
        const lines = c.t === null || c.t === undefined || c.t === '' ? [] : this.book.wrap(c.t, w - pad * 2, size, c.bold || c.head).map((l) => [l, size]);
        if (c.small) lines.push(...this.book.wrap(c.small, w - pad * 2, size - 1.2).map((l) => [l, size - 1.2]));
        return { ...c, w, left, align, lines };
      });
    };
    const draw = (cells, height) => {
      for (const c of cells) this.box(c.left, this.y - height, c.w, height, c.head);
      for (const c of cells) c.lines.forEach(([l, s], i) => this.line(l, c.left + pad, this.y - pad - s * 0.98 - i * step, { size: s, bold: (c.bold || c.head) && s === size, room: c.w - pad * 2, align: c.align, color: s === size ? ink : soft }));
      this.y -= height;
    };
    const tall = (cells) => Math.max(1, ...cells.map((c) => c.lines.length)) * step + pad * 2 - 1;
    const heading = head && measure(cols.map((c) => ({ t: c.label })), { head: true });
    const put = (cells) => {
      let rest = cells; let height = Math.max(tall(rest), minHeight);
      if (height > this.room) { this.next(); if (heading) draw(heading, tall(heading)); }
      while (height > this.room) { // one row longer than a whole page goes on over the next one
        const fit = Math.floor((this.room - pad * 2) / step);
        draw(rest.map((c) => ({ ...c, lines: c.lines.slice(0, fit) })), fit * step + pad * 2);
        rest = rest.map((c) => ({ ...c, lines: c.lines.slice(fit) }));
        height = tall(rest);
        this.next(); if (heading) draw(heading, tall(heading));
      }
      draw(rest, height);
    };
    if (heading) { this.need(tall(heading) + step + pad * 2); draw(heading, tall(heading)); }
    rows.forEach((r) => put(measure(r, {})));
    foot.forEach((r) => put(measure(r, { head: true })));
    this.y -= gap;
  }
  stamp(text) {
    const size = 17; const w = this.book.width(text, size, true) + 22;
    this.need(34);
    this.page.ops.push(`${red} RG 2 w ${n2(W - EDGE - w)} ${n2(this.y - 28)} ${n2(w)} 25 re S`);
    this.line(text, W - EDGE - w + 11, this.y - 21.5, { size, bold: true, color: red });
    this.y -= 34;
  }
  /** Page numbers are known only once the paper is whole. */
  async end() {
    this.pages.forEach((page, i) => {
      this.page = page;
      const text = this.pages.length > 1 ? `${this.label}, page ${i + 1} of ${this.pages.length}` : this.label;
      this.line(this.book.wrap(text, INNER, 8)[0], EDGE, EDGE - 12, { size: 8, color: soft, room: INNER, align: 'right' });
    });
    await this.book.turn();
  }
}
const big = { size: 17, bold: true }; const strong = { bold: true, size: 11 };
const sender = (c) => [[c.name || c.company_name, big], [c.address], [list(c.phone, c.email)], [list(c.gstin && `GSTIN ${c.gstin}`, c.pan && `PAN ${c.pan}`)]];
const signature = (s, footer, name) => {
  s.y -= 14;
  s.need(74);
  const top = s.y;
  s.text(`For ${name}`, { x: W / 2, room: W / 2 - EDGE, align: 'right', y: top });
  s.text('Authorised signatory', { x: W / 2, room: W / 2 - EDGE, align: 'right', y: top - 50 });
  if (footer) s.text(footer, { room: INNER * 0.55 });
  s.y = Math.min(s.y, top - 66);
};

// ---------------------------------------------------------------- the papers
const payer = { rcm: 'The party who pays the freight (reverse charge)', forward: 'Transporter', none: 'No GST' };
export const lrCopies = { consignee: 'consignee copy', driver: 'driver copy', office: 'office copy' };
const half = [{ w: 13 }, { w: 37 }, { w: 13 }, { w: 37 }];

/** Never give this one a rate or an amount: the LR travels with the truck, and drivers and gate staff read it. */
export async function addLr(book, { trip: t, company: c }, copies = ['consignee']) {
  for (const copy of copies) {
    const s = new Sheet(book, t.lr_number || 'Lorry receipt');
    s.sides(sender(c), [['Lorry receipt', big], [`Consignment note, ${lrCopies[copy]}`], [t.lr_number, { size: 15, bold: true }], [`Date ${fullDate(t.trip_date)}`]]);
    if (t.status === 'cancelled') s.stamp('Cancelled');
    s.y -= 10;
    const h = (text) => ({ t: text, head: true });
    const lines = (...rows) => rows.filter(Boolean).join('\n');
    s.table(half, [
      [h('Truck'), { t: t.vehicle_no, bold: true }, h('Driver'), lines(list(t.driver_name, t.driver_phone), t.license_no && `Licence ${t.license_no}`)],
      [h('From'), list(t.mine_name, t.mine_location), h('To'), t.factory_name],
      [h('Consignor'), t.mine_name, h('Consignee'), lines(t.factory_name, t.party_address, t.party_gstin && `GSTIN ${t.party_gstin}`)],
      [h('D.O. number'), t.do_number, h('E-way bill'), lines(t.eway_bill_no, t.eway_valid_until && `Valid until ${fullDate(t.eway_valid_until)}`)]
    ]);
    s.table([{ w: 34, label: 'Goods' }, { w: 24, label: 'Loaded weight, tons', num: true }, { w: 18, label: 'Distance, km', num: true }, { w: 24, label: 'Left the mine' }],
      [[`${t.goods}, loose`, Number(t.weight_tons) ? number(t.weight_tons, 3) : '', Number(t.distance_km) ? number(t.distance_km) : '', dateTime(t.loaded_at)]]);
    s.text(`Freight: to be billed. GST on freight is payable by: ${payer[c.gst_mode] || payer.none}.`, { gap: 5 });
    s.text(c.lr_terms, { gap: 10 });
    s.table([{ w: 1 }, { w: 1 }, { w: 1 }, { w: 1 }], [['Received weight, tons\n\n\n\nDate and time', 'Receiver’s name, signature and stamp', 'Driver’s signature', `For ${c.company_name}`]], { minHeight: 84 });
    await s.end();
  }
}

const buyerLines = (s, b) => {
  s.y -= 10;
  s.text(`Bill to: ${b.name}`, strong);
  s.text(b.address);
  s.text(b.gstin && `GSTIN ${b.gstin}`);
  s.text(b.state_code && `Place of supply: state code ${b.state_code}`);
  s.y -= 8;
};
const totals = (s, label, x) => {
  const rate = Number(x.gst_rate);
  s.need(90);
  s.table([{ w: 3 }, { w: 2, num: true }], [[label, rupees(x.taxable_amount)],
    ...(Number(x.cgst) > 0 ? [[`CGST ${rate / 2}%`, rupees(x.cgst)], [`SGST ${rate / 2}%`, rupees(x.sgst)]] : []), ...(Number(x.igst) > 0 ? [[`IGST ${rate}%`, rupees(x.igst)]] : [])],
  { x: W - EDGE - 230, room: 230, foot: [['Total', { t: rupees(x.total_amount), align: 'right' }]] });
  s.text(amountInWords(x.total_amount), { gap: 6 });
};

export async function addInvoice(book, i) {
  const s = new Sheet(book, i.invoice_no);
  s.sides(sender(i.seller), [[i.gst_mode === 'none' ? 'Bill' : 'Tax invoice', big], [i.invoice_no, strong], [`Date ${fullDate(i.invoice_date)}`], [`Due ${fullDate(i.due_date)}`]]);
  if (i.status === 'cancelled') s.stamp('Cancelled');
  buyerLines(s, i.buyer);
  s.table([{ w: 5, label: 'No.' }, { w: 11, label: 'Date' }, { w: 16, label: 'LR' }, { w: 13, label: 'Truck' }, { w: 24, label: 'From, to' }, { w: 8.5, label: 'Tons', num: true }, { w: 10.5, label: 'Rate', num: true }, { w: 14, label: 'Amount', num: true }],
    i.lines.map((l) => [l.line_no, fullDate(l.trip_date), l.lr_number, l.vehicle_no, route(l.from_name, l.to_name), number(l.tons, 3), rupees(l.rate_per_ton), rupees(l.amount)]),
    { size: 8.4, foot: [[{ t: `Transport of goods by road, SAC ${i.seller.sac_code}`, span: 5 }, { t: number(i.lines.reduce((sum, l) => sum + Number(l.tons), 0), 3), align: 'right' }, '', { t: rupees(i.taxable_amount), align: 'right' }]] });
  totals(s, 'Freight', i);
  s.text(i.gst_mode === 'rcm' ? `Tax is payable on reverse charge: Yes. GST at ${Number(i.gst_rate)}% is to be paid by the recipient.` : 'Tax is payable on reverse charge: No.', { gap: 3 });
  s.text(i.notes);
  signature(s, i.seller.footer, i.seller.name);
  await s.end();
}

export async function addNote(book, n, i) {
  const s = new Sheet(book, n.note_no);
  s.sides(sender(i.seller), [[n.kind === 'credit' ? 'Credit note' : 'Debit note', big], [n.note_no, strong], [`Date ${fullDate(n.note_date)}`]]);
  buyerLines(s, i.buyer);
  s.table([{ w: 26 }, { w: 74 }], [[{ t: 'For invoice', head: true }, `${i.invoice_no} of ${fullDate(i.invoice_date)}`], [{ t: 'Reason', head: true }, n.reason], [{ t: 'Service', head: true }, `Transport of goods by road, SAC ${i.seller.sac_code}`]]);
  totals(s, n.kind === 'credit' ? 'Taken off the freight' : 'Added to the freight', { ...n, gst_rate: i.gst_rate });
  if (i.gst_mode === 'rcm') s.text(`Tax is payable on reverse charge: Yes. GST at ${Number(i.gst_rate)}% is to be paid by the recipient.`, { gap: 3 });
  s.text(n.kind === 'credit' ? 'This amount is taken off what you owe on the invoice above.' : 'This amount is added to what you owe on the invoice above.');
  signature(s, '', i.seller.name);
  await s.end();
}

export async function addStatement(book, d, company) {
  const s = new Sheet(book, `Account statement, ${d.party.name}`);
  s.sides(sender(company), [['Account statement', big], [d.party.name, strong], [d.party.gstin && `GSTIN ${d.party.gstin}`], [d.from ? `${fullDate(d.from)} to ${fullDate(d.to)}` : `Until ${fullDate(d.to)}`]]);
  s.y -= 10;
  s.table([{ w: 13, label: 'Date' }, { w: 42, label: 'Details' }, { w: 15, label: 'Billed', num: true }, { w: 15, label: 'Paid or cut', num: true }, { w: 15, label: 'Balance', num: true }],
    [['', 'Opening balance', '', '', rupees(d.opening)], ...d.entries.map((e) => [fullDate(e.date), { t: e.detail, small: e.note }, Number(e.debit) ? rupees(e.debit) : '', Number(e.credit) ? rupees(e.credit) : '', rupees(e.balance)])],
    { foot: [[{ t: Number(d.closing) >= 0 ? 'To be paid' : 'Paid in advance', span: 4 }, { t: rupees(Math.abs(d.closing)), align: 'right' }]] });
  await s.end();
}

const hireKinds = { payment: 'Payment', tds: 'TDS held back', deduction: 'Cut' };
export async function addHire(book, h, company, on) {
  const s = new Sheet(book, `Hire account, ${h.owner_name}`);
  s.sides(sender(company), [['Truck hire account', big], [h.owner_name, strong], [h.owner_phone], [`Until ${fullDate(on)}`]]);
  s.y -= 10;
  s.table([{ w: 13, label: 'Date' }, { w: 20, label: 'LR' }, { w: 15, label: 'Truck' }, { w: 28, label: 'From, to' }, { w: 9, label: 'Tons', num: true }, { w: 15, label: 'Hire', num: true }],
    [...h.trips].reverse().map((t) => [fullDate(t.trip_date), t.lr_number, t.vehicle_no, route(t.mine_name, t.factory_name), number(t.weight_tons, 3), rupees(t.hire_charges)]),
    { size: 8.6, foot: [[{ t: 'Hire for trips', span: 5 }, { t: rupees(h.hire_total), align: 'right' }]] });
  if (h.payments.length) {
    // The note on a cut tells the owner why. Notes on payments and the bank account are the office's own.
    s.table([{ w: 13, label: 'Date' }, { w: 72, label: 'Paid or cut' }, { w: 15, label: 'Amount', num: true }],
      [...h.payments].reverse().map((p) => [fullDate(p.payment_date), { t: list(hireKinds[p.kind], p.lr_number, p.reference_no), small: p.kind === 'deduction' ? p.notes : '' }, rupees(p.amount)]),
      { size: 8.6, foot: [[{ t: 'Paid and cut', span: 2 }, { t: rupees(Number(h.paid) + Number(h.tds) + Number(h.deducted)), align: 'right' }]] });
  }
  s.need(40);
  s.table([{ w: 3 }, { w: 2, num: true }], [], { x: W - EDGE - 230, room: 230, size: 10, foot: [[Number(h.balance) < 0 ? 'Paid ahead' : 'To be paid', { t: rupees(Math.abs(h.balance)), align: 'right' }]] });
  await s.end();
}

async function addSalarySlip(book, r, c) {
  const month = (lang) => { const [y, m] = String(r.month).split('-').map(Number); return new Date(Date.UTC(y, m - 1, 1)).toLocaleDateString(lang, { month: 'long', year: 'numeric', timeZone: 'UTC' }); };
  const s = new Sheet(book, 'Salary slip');
  s.sides(sender(c), [['वेतन पर्ची', big], ['Salary slip', strong], [`${month('hi-IN-u-nu-latn')}, ${month('en-IN')}`]]);
  s.y -= 10;
  if (r.name) s.text(r.name, strong);
  s.text(r.phone);
  s.y -= 8;
  const cut = (v) => (Number(v) ? rupees(-Number(v)) : rupees(0));
  s.table([{ w: 70, label: 'विवरण / Details' }, { w: 30, label: 'रकम / Amount', num: true }], [
    ['महीने का वेतन / Salary for the month', rupees(r.salary)],
    [`छुट्टी की कटौती / Cut for leave${Number(r.leave_days) ? ` (${r.leave_days} दिन / days)` : ''}`, cut(r.leave_cut)],
    ...(Number(r.extra) ? [[{ t: 'अतिरिक्त / Extra', small: r.extra_note }, rupees(r.extra)]] : []),
    ...(Number(r.loan_cut) ? [['उधार की किस्त / Cut for loan', cut(r.loan_cut)]] : []),
    ...(Number(r.cash_cut) ? [['आपके पास का कैश / Cut for cash you hold', cut(r.cash_cut)]] : []),
    ...(Number(r.paid_before) ? [['पहले दिया हुआ / Paid earlier in the month', cut(r.paid_before)]] : [])
  ], { size: 10, foot: [['कुल दिया / Paid to you', { t: rupees(r.net), align: 'right' }]] });
  s.text(amountInWords(r.net), { gap: 4 });
  s.text(`दिनांक / Paid on ${fullDate(r.paid_on)}`);
  signature(s, '', c.company_name || c.name);
  await s.end();
}

// ---------------------------------------------------------------- slips behind an invoice
export async function addMissing(book, check) {
  const s = new Sheet(book, `${check.invoice_no}, slips not in this file`);
  s.text('Slips not in this file', { ...big, gap: 4 });
  s.text(`Invoice ${check.invoice_no}, ${check.trips} trip${check.trips === 1 ? '' : 's'}.`, { gap: 10 });
  const cols = [{ w: 16, label: 'Date' }, { w: 26, label: 'LR' }, { w: 20, label: 'Truck' }];
  if (check.missing.length) {
    s.text('Trips with no unloading slip', { ...strong, gap: 4 });
    s.table(cols, check.missing.map((t) => [fullDate(t.trip_date), t.lr_number, t.vehicle_no]));
  }
  if (check.cannot.length) {
    s.text('Files that could not be joined', { ...strong, gap: 4 });
    s.table([{ w: 24, label: 'LR' }, { w: 36, label: 'File' }, { w: 40, label: 'Why' }], check.cannot.map((x) => [x.lr_number, list(x.label, x.file_name), x.reason]));
  }
  await s.end();
}
export async function addTrouble(book, trip, file, reason) {
  const s = new Sheet(book, trip.lr_number || 'Slip');
  s.text(`${trip.lr_number || ''}, ${trip.vehicle_no}`, { ...strong, gap: 6 });
  s.text(`This file could not be joined: ${list(file.label, file.file_name)}.`);
  s.text(`Why: ${reason}. It can still be opened on the trip.`);
  await s.end();
}
export async function addPhoto(book, trip, file, bytes, look) {
  await book.turn();
  const ref = await book.photo(bytes, look);
  if (!ref) return false;
  const s = new Sheet(book, trip.lr_number || 'Slip');
  s.line(book.wrap(list(trip.lr_number, trip.vehicle_no, fullDate(trip.trip_date), file.label || 'Slip'), INNER, 9)[0], EDGE, H - EDGE - 9, { size: 9, bold: true });
  const lying = look.turn >= 5;
  const [pw, ph] = lying ? [look.height, look.width] : [look.width, look.height];
  const top = H - EDGE - 18; const roomH = top - EDGE - 4;
  const scale = Math.min(INNER / pw, roomH / ph, 1.5);
  const w = pw * scale; const h = ph * scale; const x = (W - w) / 2; const y = top - h;
  // where the photo's own corner and sides end up for each of the eight ways a camera can be held
  const [a, b, c, d, e, f] = { 1: [w, 0, 0, h, 0, 0], 2: [-w, 0, 0, h, w, 0], 3: [-w, 0, 0, -h, w, h], 4: [w, 0, 0, -h, 0, h], 5: [0, -h, -w, 0, w, h], 6: [0, -h, w, 0, 0, h], 7: [0, h, w, 0, 0, 0], 8: [0, h, -w, 0, w, 0] }[look.turn];
  s.page.images.push(ref);
  s.page.ops.push(`q ${[a, b, c, d, e + x, f + y].map(n2).join(' ')} cm /I0 Do Q`);
  await s.end();
  return true;
}

/** Runs `draw(book)` and gives the whole PDF back at once. For papers without photos. */
export async function makePdf(title, draw) {
  const parts = [];
  const book = await Book.open(title, (bytes) => { parts.push(bytes); });
  await draw(book);
  await book.close();
  return Buffer.concat(parts);
}
/** The slip of one paid month. `row` is a salary_sheets row with the driver's name and phone, `company` the company_settings row. */
export const salarySlipPdf = (row, company) => makePdf(`Salary slip ${String(row.month).slice(0, 7)}`, (book) => addSalarySlip(book, row, company));
