import { Buffer } from 'buffer';
import ExcelJS from 'exceljs-browser';
class Workbook extends ExcelJS.Workbook {
  constructor() {
    super();
    const toItself = this.xlsx.write.bind(this.xlsx);
    // The library also calls write() for its own buffer; only a server answer (it has headers) is handled here.
    this.xlsx.write = async (out, options) => { if (out.headers) out.write(Buffer.from(await this.xlsx.writeBuffer())); else await toItself(out, options); };
  }
}
/** The browser build cannot stream, and a demo-sized file does not need it. */
class WorkbookWriter {
  constructor({ stream }) { this.book = new Workbook(); this.out = stream; }
  addWorksheet(name, options) { const sheet = this.book.addWorksheet(name, options); sheet.commit = () => {}; return sheet; }
  async commit() { await this.book.xlsx.write(this.out); this.out.end(); }
}
export default { ...ExcelJS, Workbook, stream: { xlsx: { WorkbookWriter } } };
