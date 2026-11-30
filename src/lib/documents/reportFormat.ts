/** Báo cáo tháng (Xuất file, PDF): a landscape A4 table per house and month, same columns as the Excel file. */
import { A4, BuiltDocument, Measurer, PageWriter } from './engine';
import { REPORT_COLUMNS, reportTotals, type ReportRow } from '../exportReport';

export interface ReportDocSection { title: string; rows: ReportRow[] }

const MARGIN = 28;
const SIZE = 6.5;
const ROW_H = 15;
const fmt = (n: number) => Number(n || 0).toLocaleString('vi-VN');

export function buildReportDocument(m: Measurer, sections: ReportDocSection[], fileName: string): BuiltDocument {
  const w = new PageWriter(m);
  const pageW = A4.height; // landscape: the long side is the width
  const pageH = A4.width;
  const inner = pageW - MARGIN * 2;
  const total = REPORT_COLUMNS.reduce((s, c) => s + c.width, 0);
  const xs = [MARGIN];
  REPORT_COLUMNS.forEach((c) => xs.push(xs[xs.length - 1] + (c.width / total) * inner));

  const cell = (i: number, y: number, text: string, bold = false) => {
    const c = REPORT_COLUMNS[i];
    const left = xs[i] + 2;
    const right = xs[i + 1] - 2;
    let s = text;
    while (s.length > 1 && m.width(s, bold ? 'bold' : 'normal', SIZE) > right - left) s = s.slice(0, -1);
    if (s !== text) s = s.slice(0, -1) + '…';
    if (c.kind === 'text') w.text(left, y, s, SIZE, bold ? 'bold' : 'normal');
    else w.rightText(right, y, s, SIZE, bold ? 'bold' : 'normal');
  };

  const header = (y: number) => {
    w.fill(MARGIN, y, inner, ROW_H * 2, 230);
    w.line(MARGIN, y, MARGIN + inner, y, 0.6);
    REPORT_COLUMNS.forEach((c, i) => {
      const cx = (xs[i] + xs[i + 1]) / 2;
      const words = c.label.split(' ');
      const lines = words.length > 1 && m.width(c.label, 'bold', SIZE) > xs[i + 1] - xs[i] - 4
        ? [words[0], words.slice(1).join(' ')] : [c.label];
      lines.forEach((l, k) => w.center(cx, y + (lines.length === 1 ? 19 : 13 + k * 10), l, SIZE, 'bold'));
    });
    w.line(MARGIN, y + ROW_H * 2, MARGIN + inner, y + ROW_H * 2, 0.6);
    return y + ROW_H * 2;
  };
  const closeColumns = (top: number, bottom: number) => xs.forEach((x) => w.line(x, top, x, bottom, 0.4));

  sections.forEach((section, index) => {
    if (index > 0) w.addPage();
    let y = MARGIN + 12;
    w.text(MARGIN, y, section.title, 12, 'bold');
    y += 10;
    let tableTop = y;
    y = header(y);
    const rows = section.rows;
    const bottom = pageH - MARGIN - ROW_H;
    rows.forEach((r) => {
      // Each resident of a room on its own line inside the cell.
      const names = r.tenant ? r.tenant.split('\n') : [''];
      const h = ROW_H + (names.length - 1) * 8;
      if (y + h > bottom) {
        closeColumns(tableTop, y);
        w.addPage();
        y = MARGIN;
        tableTop = y;
        y = header(y);
      }
      REPORT_COLUMNS.forEach((c, i) => {
        const v = r[c.key];
        if (v === null || v === '') return;
        if (c.key === 'tenant') names.forEach((n, k) => cell(i, y + 10.5 + k * 8, n));
        else cell(i, y + 10.5, c.kind === 'text' ? String(v) : fmt(Number(v)));
      });
      y += h;
      w.line(MARGIN, y, MARGIN + inner, y, 0.3);
    });
    const totals = reportTotals(rows);
    if (y + ROW_H > bottom + ROW_H) { closeColumns(tableTop, y); w.addPage(); y = MARGIN; tableTop = y; }
    w.fill(MARGIN, y, inner, ROW_H, 242);
    w.text(xs[0] + 2, y + 10.5, 'Tổng cộng', SIZE, 'bold');
    REPORT_COLUMNS.forEach((c, i) => { const v = totals[c.key]; if (v !== undefined) cell(i, y + 10.5, fmt(v), true); });
    y += ROW_H;
    w.line(MARGIN, y, MARGIN + inner, y, 0.6);
    closeColumns(tableTop, y);
  });

  return { title: 'Báo cáo tháng', fileName, pages: w.pages, landscape: true };
}
