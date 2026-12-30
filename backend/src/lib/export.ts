import type { Response } from 'express';
import ExcelJS from 'exceljs';
import PDFDocument from 'pdfkit';
import { DateTime } from 'luxon';
import { TIMEZONE } from '../env.js';
import { bad } from './errors.js';
import { formatDateTime, formatIsoDate, formatMinutes, formatTime, now } from './clock.js';

export interface Column { key: string; label: string; type?: 'date' | 'time' | 'datetime' | 'minutes' | 'number' | 'enum'; width?: number }
export interface Table { title: string; subtitle: string; generatedBy: string; columns: Column[]; rows: Record<string, any>[]; register?: Register }
/** A second sheet in Excel: one row for each person and one narrow column for each day. */
export interface Register { days: string[]; people: { employeeCode: string; fullName: string; department: string; marks: string[] }[]; key: [string, string, string][] }

export const label = (s: string) => s.toLowerCase().replace(/_/g, ' ').replace(/^./, (c) => c.toUpperCase());
export function cell(v: any, type?: Column['type']): string {
  if (v === null || v === undefined || v === '') return '';
  switch (type) {
    case 'date': return formatIsoDate(String(v));
    case 'time': return formatTime(new Date(v));
    case 'datetime': return formatDateTime(new Date(v));
    case 'minutes': return v ? formatMinutes(Number(v)) : '';
    case 'enum': return label(String(v));
    default: return String(v);
  }
}
/** Text starting with these characters could run as a formula when the file is opened. */
const inert = (s: string) => (/^[=+\-@\t\r]/.test(s) && !/^\+?[\d\s-]+$/.test(s) ? `'${s}` : s);

export function toCsv(t: Table) {
  const q = (s: string) => (/[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s);
  return '\uFEFF' + [t.columns.map((c) => q(c.label)), ...t.rows.map((r) => t.columns.map((c) => q(inert(cell(r[c.key], c.type)))))].map((l) => l.join(',')).join('\r\n') + '\r\n';
}

/** Real Excel dates, times and numbers, so that sorting, filtering and sums work. Times are shown in Karachi time, like everywhere else. */
function excelValue(v: any, type?: Column['type']) {
  if (v === null || v === undefined || v === '') return null;
  const wall = (x: any) => { const d = new Date(x); return new Date(d.getTime() + DateTime.fromJSDate(d, { zone: TIMEZONE }).offset * 60_000); };
  switch (type) {
    case 'number': return Number(v);
    case 'minutes': return v ? Number(v) / 1440 : null;
    case 'date': return new Date(`${v}T00:00:00.000Z`);
    case 'time': { const d = wall(v); return (d.getUTCHours() * 60 + d.getUTCMinutes()) / 1440; }
    case 'datetime': return wall(v);
    default: return inert(cell(v, type));
  }
}

/** An empty sheet for new staff, with the school's own departments and designations to choose from. */
export async function employeeTemplate(o: { next: string; departments: string[]; designations: string[]; categories: string[]; employment: string[] }) {
  const wb = new ExcelJS.Workbook(), ws = wb.addWorksheet('Employees', { views: [{ state: 'frozen', ySplit: 1 }] }), lists = wb.addWorksheet('Lists', { state: 'hidden' }), help = wb.addWorksheet('Help');
  ws.columns = [['Employee ID', 14], ['Full Name', 28], ['Phone', 16], ['Email', 28], ['Category', 18], ['Employment Type', 18], ['Joining Date', 14], ['Department', 24], ['Designation', 24]].map(([header, width]) => ({ header: String(header), width: Number(width) }));
  ws.getRow(1).eachCell((c) => { c.font = { bold: true, color: { argb: 'FFFFFFFF' } }; c.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF101949' } }; });
  [o.categories, o.employment, o.departments, o.designations].forEach((l, i) => l.forEach((v, n) => { lists.getCell(n + 1, i + 1).value = v; }));
  const pick = (col: number, list: string, n: number) => { if (n) for (let r = 2; r <= 301; r++) ws.getCell(r, col).dataValidation = { type: 'list', allowBlank: true, formulae: [`Lists!$${list}$1:$${list}$${n}`], showErrorMessage: true, errorTitle: 'Not in the list', error: 'Choose a value from the list.' }; };
  pick(5, 'A', o.categories.length); pick(6, 'B', o.employment.length); pick(8, 'C', o.departments.length); pick(9, 'D', o.designations.length);
  for (let r = 2; r <= 301; r++) { ws.getCell(r, 3).numFmt = '@'; ws.getCell(r, 7).numFmt = 'dd/mm/yyyy'; }
  help.getColumn(1).width = 100;
  [`Fill one row per employee on the first sheet. The next free Employee ID is ${o.next}.`, 'Required: Employee ID, Full Name, Joining Date (day/month/year).', 'Department and Designation must already exist in the portal.', 'Do not put passwords in this file. The portal makes a temporary password for each person after the import.'].forEach((t) => help.addRow([t]));
  return Buffer.from(await wb.xlsx.writeBuffer());
}
/** Reads the first sheet as rows keyed by simplified headings, the same way as a CSV file. */
export async function readXlsx(data: Buffer) {
  const wb = new ExcelJS.Workbook();
  try { await wb.xlsx.load(data as never); } catch { throw bad('This Excel file could not be read. Save it again as .xlsx and try once more.'); }
  const ws = wb.worksheets.find((w) => w.state === 'visible') ?? wb.worksheets[0];
  if (!ws) throw bad('The Excel file has no sheet.');
  if (ws.rowCount > 5000) throw bad('Import at most 1,000 employees at a time.');
  const text = (v: any): string => v === null || v === undefined ? '' : v instanceof Date ? formatIsoDate(v.toISOString().slice(0, 10)) : typeof v === 'object' ? ('richText' in v ? v.richText.map((x: any) => x.text).join('') : 'result' in v ? text(v.result) : 'text' in v ? text(v.text) : '') : String(v).trim();
  const heads: string[] = []; ws.getRow(1).eachCell((c, i) => { heads[i] = text(c.value).toLowerCase().replace(/[^a-z]/g, ''); });
  if (!heads.includes('fullname')) throw bad('The first row must hold the headings of the template, for example Employee ID and Full Name.');
  const rows: Record<string, string>[] = [];
  for (let r = 2; r <= ws.rowCount; r++) { const row: Record<string, string> = {}; heads.forEach((h, i) => { if (h) row[h] = text(ws.getRow(r).getCell(i).value).trim(); }); if (Object.values(row).some(Boolean)) rows.push(row); }
  return rows;
}

function addRegister(wb: ExcelJS.Workbook, t: Table, g: Register) {
  const ws = wb.addWorksheet('Day by day', { views: [{ state: 'frozen', ySplit: 5, xSplit: 2 }], pageSetup: { orientation: 'landscape', fitToPage: true, fitToWidth: 1, fitToHeight: 0 } }), fill = new Map(g.key.map(([m, , c]) => [m, c]));
  const paint = (c: ExcelJS.Cell) => { const x = fill.get(String(c.value ?? '')); c.alignment = { horizontal: 'center' }; if (x) c.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: x } }; };
  ws.addRow([`Minaret Education System - ${t.title}`]).font = { bold: true, size: 14 };
  ws.addRow([t.subtitle]).font = { color: { argb: 'FF666666' } };
  ws.addRow([g.key.map(([m, text]) => `${m} = ${text}`).join('   ')]);
  const week = ws.addRow(['', '', '', ...g.days.map((d) => ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'][new Date(`${d}T00:00:00Z`).getUTCDay()])]), head = ws.addRow(['Employee ID', 'Name', 'Department', ...g.days.map((d) => `${d.slice(8)}/${d.slice(5, 7)}`)]);
  for (const r of [week, head]) { r.font = { bold: true, size: 9 }; r.eachCell({ includeEmpty: true }, (c, i) => { c.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFE8ECEF' } }; if (i > 3) c.alignment = { horizontal: 'center' }; }); }
  for (const p of g.people) ws.addRow([p.employeeCode, inert(p.fullName), inert(p.department), ...p.marks]).eachCell((c, i) => { if (i > 3) paint(c); });
  [14, 26, 18].forEach((w, i) => { ws.getColumn(i + 1).width = w; }); g.days.forEach((_, i) => { ws.getColumn(i + 4).width = 6.5; });
}
async function toXlsx(t: Table) {
  const wb = new ExcelJS.Workbook(), ws = wb.addWorksheet('Report', { views: [{ state: 'frozen', ySplit: 4 }], pageSetup: { orientation: 'landscape', fitToPage: true, fitToWidth: 1, fitToHeight: 0 } });
  ws.addRow([`Minaret Education System - ${t.title}`]).font = { bold: true, size: 14 };
  ws.addRow([`${t.subtitle}. Generated ${formatDateTime(now())} by ${t.generatedBy}`]).font = { color: { argb: 'FF666666' } };
  ws.addRow([]);
  const h = ws.addRow(t.columns.map((c) => c.label));
  h.font = { bold: true };
  h.eachCell((c) => { c.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFE8ECEF' } }; });
  for (const r of t.rows) ws.addRow(t.columns.map((c) => excelValue(r[c.key], c.type)));
  t.columns.forEach((c, i) => {
    const col = ws.getColumn(i + 1);
    col.width = Math.min(44, Math.max(c.label.length + 4, ...t.rows.slice(0, 500).map((r) => cell(r[c.key], c.type).length + 2)));
    const f = ({ minutes: '[h]:mm', date: 'dd/mm/yyyy', time: 'hh:mm AM/PM', datetime: 'dd/mm/yyyy hh:mm AM/PM' } as Record<string, string>)[c.type ?? ''];
    if (f) for (let n = 5; n < 5 + t.rows.length; n++) ws.getCell(n, i + 1).numFmt = f;
  });
  ws.autoFilter = { from: { row: 4, column: 1 }, to: { row: 4, column: t.columns.length } };
  if (t.register) addRegister(wb, t, t.register);
  return Buffer.from(await wb.xlsx.writeBuffer());
}

function toPdf(t: Table): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const doc = new PDFDocument({ size: 'A4', layout: 'landscape', margin: 32, bufferPages: true, info: { Title: t.title } }), parts: Buffer[] = [];
    doc.on('data', (b) => parts.push(b)).on('end', () => resolve(Buffer.concat(parts))).on('error', reject);
    const W = doc.page.width - 64, bottom = doc.page.height - 48, total = t.columns.reduce((s, c) => s + (c.width ?? 1), 0), widths = t.columns.map((c) => ((c.width ?? 1) / total) * W);
    doc.font('Helvetica-Bold').fontSize(14).fillColor('#111').text(`Minaret Education System - ${t.title}`);
    doc.font('Helvetica').fontSize(8.5).fillColor('#555').text(`${t.subtitle}. Generated ${formatDateTime(now())} by ${t.generatedBy}`).moveDown(0.8);
    const draw = (cells: string[], head: boolean) => {
      doc.font(head ? 'Helvetica-Bold' : 'Helvetica').fontSize(8);
      const h = Math.max(...cells.map((s, i) => doc.heightOfString(s || ' ', { width: widths[i] - 8 }))) + 7;
      if (doc.y + h > bottom) { doc.addPage(); if (!head) draw(t.columns.map((c) => c.label), true); doc.font(head ? 'Helvetica-Bold' : 'Helvetica').fontSize(8); }
      const y = doc.y; let x = 32;
      if (head) doc.rect(32, y, W, h).fill('#e8ecef');
      cells.forEach((s, i) => { doc.fillColor('#111').text(s, x + 4, y + 4, { width: widths[i] - 8 }); x += widths[i]; });
      doc.moveTo(32, y + h).lineTo(32 + W, y + h).lineWidth(0.4).strokeColor('#ccd2d6').stroke();
      doc.x = 32; doc.y = y + h;
    };
    draw(t.columns.map((c) => c.label), true);
    for (const r of t.rows) draw(t.columns.map((c) => cell(r[c.key], c.type)), false);
    if (!t.rows.length) doc.moveDown().fontSize(10).fillColor('#555').text('No records match these filters.');
    const { count } = doc.bufferedPageRange();
    for (let i = 0; i < count; i++) { doc.switchToPage(i); doc.page.margins.bottom = 0; doc.fontSize(8).fillColor('#777').text(`Page ${i + 1} of ${count}`, 32, doc.page.height - 30, { width: W, align: 'right', lineBreak: false }); }
    doc.end();
  });
}

const MIME = { csv: 'text/csv; charset=utf-8', xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', pdf: 'application/pdf' };
export async function sendTable(res: Response, format: 'csv' | 'xlsx' | 'pdf', t: Table) {
  const data = format === 'csv' ? Buffer.from(toCsv(t)) : format === 'xlsx' ? await toXlsx(t) : await toPdf(t);
  res.setHeader('Content-Type', MIME[format]).setHeader('Content-Disposition', `attachment; filename="${t.title.replace(/[^a-z0-9]+/gi, '-').toLowerCase()}.${format}"`).setHeader('Cache-Control', 'no-store');
  res.send(data);
}
export function sendXlsx(res: Response, name: string, data: Buffer) { res.setHeader('Content-Type', MIME.xlsx).setHeader('Content-Disposition', `attachment; filename="${name}.xlsx"`).send(data); }
