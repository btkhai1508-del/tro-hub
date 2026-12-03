/**
 * Writes the report as an .xlsx workbook: one sheet per month; when several houses are chosen they share the
 * month's sheet, each under its own heading with its own total, then a grand total.
 * The Excel library is loaded on demand, so it is not part of the main bundle.
 */
import { REPORT_COLUMNS, reportTotals, type ReportRow } from './exportReport';

export interface ReportGroup { name: string; rows: ReportRow[] }
/** `groups` (several houses on one sheet) takes precedence over `rows` in the workbook. */
export interface ReportSection { sheet: string; title: string; rows: ReportRow[]; groups?: ReportGroup[] }

const HEAD = { fontWeight: 'bold' as const, backgroundColor: '#E5E7EB', align: 'center' as const, alignVertical: 'center' as const, wrap: true, borderColor: '#9CA3AF' };
const BORDER = { borderColor: '#D1D5DB' };

const fmtOf = (kind: string) => (kind === 'money' ? '#,##0' : '#,##0.##');

function dataRow(r: ReportRow): any[] {
  return REPORT_COLUMNS.map((c) => {
    const v = r[c.key];
    if (c.kind === 'text') return { value: v === null || v === '' ? null : String(v), wrap: true, alignVertical: 'top' as const, ...BORDER };
    return v === null ? { value: null, ...BORDER } : { value: Number(v), type: Number, format: fmtOf(c.kind), align: 'right' as const, ...BORDER };
  });
}

function totalRow(label: string, rows: ReportRow[], fill: string): any[] {
  const totals = reportTotals(rows);
  return REPORT_COLUMNS.map((c, i) => {
    if (i === 0) return { value: label, fontWeight: 'bold', backgroundColor: fill, ...BORDER };
    const v = totals[c.key];
    return v === undefined
      ? { value: null, backgroundColor: fill, ...BORDER }
      : { value: v, type: Number, format: fmtOf(c.kind), fontWeight: 'bold', align: 'right' as const, backgroundColor: fill, ...BORDER };
  });
}

/** The cell rows of one sheet (title, header, data, totals), exposed so a test can check them without a file. */
export function sheetCells(section: ReportSection): any[][] {
  const cols = REPORT_COLUMNS;
  const data: any[][] = [];
  data.push([{ value: section.title, fontWeight: 'bold', fontSize: 14 }, ...cols.slice(1).map(() => null)]);
  data.push(cols.map((c) => ({ value: c.label, ...HEAD })));
  if (section.groups && section.groups.length) {
    for (const g of section.groups) {
      data.push([{ value: g.name, fontWeight: 'bold', backgroundColor: '#DBEAFE', ...BORDER }, ...cols.slice(1).map(() => ({ value: null, backgroundColor: '#DBEAFE', ...BORDER }))]);
      for (const r of g.rows) data.push(dataRow(r));
      data.push(totalRow(`Tổng ${g.name}`, g.rows, '#F3F4F6'));
    }
    data.push(totalRow('Tổng cộng', section.groups.flatMap((g) => g.rows), '#E5E7EB'));
    return data;
  }
  for (const r of section.rows) data.push(dataRow(r));
  data.push(totalRow('Tổng cộng', section.rows, '#F3F4F6'));
  return data;
}

export async function buildWorkbookBlob(sections: ReportSection[]): Promise<Blob> {
  const { default: writeExcelFile } = await import('write-excel-file/universal');
  const sheets = sections.map((s) => ({
    data: sheetCells(s),
    sheet: s.sheet,
    columns: REPORT_COLUMNS.map((c) => ({ width: c.width })),
    stickyRowsCount: 2,
    orientation: 'landscape' as const,
  }));
  return writeExcelFile(sheets as any).toBlob();
}
