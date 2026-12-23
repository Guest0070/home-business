import { today } from '../config/env.js';

function pdfEscape(value) {
  return String(value ?? '').replace(/[^\x20-\x7e]/g, '?')
    .replaceAll('\\', '\\\\')
    .replaceAll('(', '\\(')
    .replaceAll(')', '\\)');
}

function buildSimplePdf(title, lines) {
  const pageWidth = 842;
  const pageHeight = 595;
  const marginX = 36;
  const lineHeight = 13;
  const maxLinesPerPage = 38;
  const pages = [];
  for (let index = 0; index < lines.length; index += maxLinesPerPage) {
    pages.push(lines.slice(index, index + maxLinesPerPage));
  }
  if (!pages.length) pages.push(['No records found.']);

  const objects = [];
  function addObject(content) {
    objects.push(content);
    return objects.length;
  }

  const fontObjectId = addObject('<< /Type /Font /Subtype /Type1 /BaseFont /Courier >>');
  const pageObjectIds = [];
  const contentObjectIds = [];

  pages.forEach((pageLines, pageIndex) => {
    const textOps = [
      'BT',
      '/F1 14 Tf',
      `${marginX} ${pageHeight - 36} Td`,
      `(${pdfEscape(title)}) Tj`,
      '/F1 9 Tf',
      `0 -${lineHeight * 2} Td`,
      ...pageLines.flatMap((line) => [`(${pdfEscape(line)}) Tj`, `0 -${lineHeight} Td`]),
      '/F1 8 Tf',
      `0 -${lineHeight} Td`,
      `(Page ${pageIndex + 1} of ${pages.length}) Tj`,
      'ET'
    ].join('\n');
    const contentObjectId = addObject(`<< /Length ${Buffer.byteLength(textOps, 'latin1')} >>\nstream\n${textOps}\nendstream`);
    contentObjectIds.push(contentObjectId);
    pageObjectIds.push(null);
  });

  const pagesObjectId = objects.length + pages.length + 1;
  pages.forEach((_pageLines, index) => {
    const pageObjectId = addObject(`<< /Type /Page /Parent ${pagesObjectId} 0 R /MediaBox [0 0 ${pageWidth} ${pageHeight}] /Resources << /Font << /F1 ${fontObjectId} 0 R >> >> /Contents ${contentObjectIds[index]} 0 R >>`);
    pageObjectIds[index] = pageObjectId;
  });

  const kids = pageObjectIds.map((id) => `${id} 0 R`).join(' ');
  const realPagesObjectId = addObject(`<< /Type /Pages /Kids [${kids}] /Count ${pageObjectIds.length} >>`);
  const catalogObjectId = addObject(`<< /Type /Catalog /Pages ${realPagesObjectId} 0 R >>`);

  let pdf = '%PDF-1.4\n';
  const offsets = [0];
  objects.forEach((content, index) => {
    offsets.push(Buffer.byteLength(pdf, 'utf8'));
    pdf += `${index + 1} 0 obj\n${content}\nendobj\n`;
  });
  const xrefOffset = Buffer.byteLength(pdf, 'utf8');
  pdf += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
  offsets.slice(1).forEach((offset) => {
    pdf += `${String(offset).padStart(10, '0')} 00000 n \n`;
  });
  pdf += `trailer\n<< /Size ${objects.length + 1} /Root ${catalogObjectId} 0 R >>\nstartxref\n${xrefOffset}\n%%EOF`;
  return Buffer.from(pdf, 'utf8');
}

export function buildExpiryPdf(month, rows) {
  const lines = [
    `Printed: ${today()}    Month: ${month}`,
    ''.padEnd(120, '-'),
    'Due Date   Days Truck         Chassis Document                 Reference        State',
    ''.padEnd(120, '-'),
    ...rows.map((row) => [
      String(row.due_date || '').padEnd(10), String(row.days_left ?? '').padStart(4),
      String(row.vehicle_no || '').padEnd(13).slice(0, 13), String(row.chassis_last5 || '-').padEnd(7).slice(0, 7),
      String(row.document_type || '').replaceAll('_', ' ').padEnd(24).slice(0, 24),
      String(row.reference_no || '-').padEnd(16).slice(0, 16), String(row.reminder_state || '-').replace('_', ' ')
    ].join(' ')),
    ...(rows.length ? [] : ['Nothing expires this month.'])
  ];
  return buildSimplePdf('Coal TMS - Papers expiring', lines);
}
