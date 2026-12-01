/**
 * Legal details of a house run as a household business (hộ kinh doanh). Entered by the Developer only.
 * No ID card number is kept here. Dates are YYYY-MM-DD. Every field is optional (empty = not entered yet).
 */
export const LEGAL_FIELDS = [
  'business_name', 'tax_code', 'reg_cert_no', 'reg_cert_date', 'reg_cert_place', 'business_line',
  'security_cert_no', 'security_cert_date', 'fire_doc_no', 'fire_doc_date', 'legal_note',
] as const;
export type LegalField = (typeof LEGAL_FIELDS)[number];

const MAX: Record<LegalField, number> = {
  business_name: 120, tax_code: 14, reg_cert_no: 40, reg_cert_date: 10, reg_cert_place: 120, business_line: 120,
  security_cert_no: 40, security_cert_date: 10, fire_doc_no: 40, fire_doc_date: 10, legal_note: 500,
};
const DATE_FIELDS = new Set<LegalField>(['reg_cert_date', 'security_cert_date', 'fire_doc_date']);

export type LegalResult = { ok: true; values: Partial<Record<LegalField, string>> } | { ok: false; errorCode: string; error: string };

/** Tax code: 10 digits, 10 digits + "-" + 3 (branch), or 12 digits (a personal ID number used as the household's code). */
export const isTaxCode = (v: string) => /^\d{10}(-\d{3})?$/.test(v) || /^\d{12}$/.test(v);

/** Reads the legal fields present in `body` (only those), trimmed and checked. */
export function cleanLegal(body: Record<string, unknown>): LegalResult {
  const values: Partial<Record<LegalField, string>> = {};
  for (const f of LEGAL_FIELDS) {
    if (!(f in body)) continue;
    const v = String(body[f] ?? '').trim().slice(0, MAX[f]);
    if (f === 'tax_code' && v && !isTaxCode(v)) return { ok: false, errorCode: 'TAX_CODE_INVALID', error: 'Mã số thuế gồm 10 số, 10 số kèm -XXX, hoặc 12 số.' };
    if (DATE_FIELDS.has(f) && v && (!/^\d{4}-\d{2}-\d{2}$/.test(v) || Number.isNaN(Date.parse(v)))) return { ok: false, errorCode: 'DATE_INVALID', error: 'Ngày không hợp lệ, hãy chọn lại.' };
    values[f] = v;
  }
  return { ok: true, values };
}
