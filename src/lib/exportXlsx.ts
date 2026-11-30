/**
 * Writes the report as an .xlsx workbook: one sheet per house (and per month when several months are chosen).
 * The Excel library is loaded on demand, so it is not part of the main bundle.
 */
import { REPORT_COLUMNS, reportTotals, type ReportRow } from './exportReport';

export interface ReportSection { sheet: string; title: string; rows: ReportRow[] }

const HEAD = { fontWeight: 'bold' as const, backgroundColor: '#E5E7EB', align: 'center' as const, alignVertical: 'center' as const, wrap: true, borderColor: '#9CA3AF' };
const BORDER = { borderColor: '#D1D5DB' };

/** The cell rows of one sheet (title, header, data, total), exposed so a test can check them without a file. */
export function sheetCells(section: ReportSection): any[][] {
  const cols = REPORT_COLUMNS;
  const data: any[][] = [];
  data.push([{ value: section.title, fontWeight: 'bold', fontSize: 14 }, ...cols.slice(1).map(() => null)]);
  data.push(cols.map((c) => ({ value: c.label, ...HEAD })));
  for (const r of section.rows) {
    data.push(cols.map((c) => {
      const v = r[c.key];
      if (c.kind === 'text') return { value: v === null || v === '' ? null : String(v), wrap: true, alignVertical: 'top' as const, ...BORDER };
      return v === null ? { value: null, ...BORDER } : { value: Number(v), type: Number, format: c.kind === 'money' ? '#,##0' : '#,##0.##', align: 'right' as const, ...BORDER };
    }));
  }
  const totals = reportTotals(section.rows);
  data.push(cols.map((c, i) => {
    if (i === 0) return { value: 'Tổng cộng', fontWeight: 'bold', backgroundColor: '#F3F4F6', ...BORDER };
    const v = totals[c.key];
    return v === undefined
      ? { value: null, backgroundColor: '#F3F4F6', ...BORDER }
      : { value: v, type: Number, format: c.kind === 'money' ? '#,##0' : '#,##0.##', fontWeight: 'bold', align: 'right' as const, backgroundColor: '#F3F4F6', ...BORDER };
  }));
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
