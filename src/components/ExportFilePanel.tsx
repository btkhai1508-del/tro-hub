import React, { useMemo, useState } from 'react';
import { ArrowLeft } from './LineIcons';
import { IconExport3D } from './Icons3D';
import { useAdminHouses, workerCall } from './admin/workerAdmin';
import { buildReportRows, monthsBetween, reportFileName, sheetName, type ReportRow } from '../lib/exportReport';
import { getVnMonthStr } from '../lib/utils';

const fieldClass =
  'w-full bg-white dark:bg-neutral-900 border border-neutral-200 dark:border-neutral-700 text-neutral-900 dark:text-white rounded-xl px-3 py-2.5 text-sm font-semibold outline-none focus:ring-2 focus:ring-neutral-500';
const labelClass = 'text-[11px] font-bold text-neutral-600 uppercase block mb-1.5 dark:text-neutral-300';

/** Month picker as two lists (Tháng / Năm), value 'MM/YYYY'; later than the current month cannot be picked. */
function MonthPick({ label, value, max, onChange }: { label: string; value: string; max: string; onChange: (v: string) => void }) {
  const [mm, yyyy] = value.split('/');
  const maxM = Number(max.slice(0, 2));
  const maxY = Number(max.slice(3, 7));
  const years = Array.from({ length: 5 }, (_, i) => maxY - 4 + i);
  const months = Array.from({ length: Number(yyyy) === maxY ? maxM : 12 }, (_, i) => String(i + 1).padStart(2, '0'));
  const set = (m: string, y: string) => onChange(`${Number(y) === maxY && Number(m) > maxM ? String(maxM).padStart(2, '0') : m}/${y}`);
  return (
    <div>
      <span className={labelClass}>{label}</span>
      <div className="grid grid-cols-2 gap-2">
        <select aria-label={`${label}: tháng`} className={fieldClass} value={mm} onChange={(e) => set(e.target.value, yyyy)}>
          {months.map((m) => <option key={m} value={m}>Tháng {m}</option>)}
        </select>
        <select aria-label={`${label}: năm`} className={fieldClass} value={yyyy} onChange={(e) => set(mm, e.target.value)}>
          {years.map((y) => <option key={y} value={y}>{y}</option>)}
        </select>
      </div>
    </div>
  );
}

function save(blob: Blob, name: string) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = name;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 2000);
}

/** Tiện ích "Xuất file": báo cáo điện nước + hoá đơn của một hoặc nhiều tháng, Excel hoặc PDF, dựng ngay trên trình duyệt. */
export function ExportFilePanel({ onBack }: { onBack: () => void }) {
  const { houses, error: houseError } = useAdminHouses();
  const current = getVnMonthStr();
  const [houseSel, setHouseSel] = useState('all');
  const [from, setFrom] = useState(current);
  const [to, setTo] = useState(current);
  const [format, setFormat] = useState<'xlsx' | 'pdf'>('xlsx');
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<{ ok: boolean; text: string } | null>(null);

  const months = useMemo(() => monthsBetween(from, to), [from, to]);
  const chosen = houseSel === 'all' ? houses : houses.filter((h) => h.id === houseSel);

  const run = async () => {
    if (busy || !chosen.length || !months.length) return;
    setBusy(true);
    setMessage(null);
    try {
      // Rows of every chosen house for every month.
      const data = new Map<string, ReportRow[]>();
      for (const house of chosen) {
        for (const month of months) {
          const r = await workerCall<{ rooms: any[] }>(`/api/admin/rooms?month=${encodeURIComponent(month)}&houseId=${encodeURIComponent(house.id)}`);
          if (!r.ok) throw new Error(r.error || 'Chưa tải được dữ liệu.');
          data.set(`${house.id}|${month}`, buildReportRows(r.data?.rooms ?? []));
        }
      }
      const used = new Set<string>();
      const sections: { sheet: string; title: string; rows: ReportRow[]; groups?: { name: string; rows: ReportRow[] }[] }[] = [];
      if (format === 'xlsx' && chosen.length > 1) {
        // Excel: the houses share one sheet per month, each under its own heading.
        for (const month of months) {
          const groups = chosen.map((h) => ({ name: h.name, rows: data.get(`${h.id}|${month}`) ?? [] }));
          sections.push({ sheet: sheetName(`Tháng ${month.replace('/', '-')}`, used), title: `Tất cả căn - Tháng ${month}`, rows: groups.flatMap((g) => g.rows), groups });
        }
      } else {
        for (const house of chosen) {
          for (const month of months) {
            sections.push({ sheet: sheetName(months.length > 1 ? `${house.name} ${month.replace('/', '-')}` : house.name, used), title: `${house.name} - Tháng ${month}`, rows: data.get(`${house.id}|${month}`) ?? [] });
          }
        }
      }
      const base = chosen.length === 1 ? chosen[0].name : 'tat-ca-can';
      const name = reportFileName(base, months, format);
      if (format === 'xlsx') {
        const { buildWorkbookBlob } = await import('../lib/exportXlsx');
        save(await buildWorkbookBlob(sections), name);
      } else {
        const [{ getMeasurer, renderPdfBlob }, { buildReportDocument }] = await Promise.all([import('../lib/documents/engine'), import('../lib/documents/reportFormat')]);
        const doc = buildReportDocument(await getMeasurer(), sections, name);
        save(await renderPdfBlob(doc), name);
      }
      setMessage({ ok: true, text: `Đã tạo file ${name}.` });
    } catch (e: any) {
      setMessage({ ok: false, text: e?.message || 'Chưa tạo được file. Vui lòng thử lại.' });
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="space-y-6">
      <div className="admin-section-toolbar soft-card p-4 flex flex-wrap items-center justify-between gap-3">
        <button type="button" onClick={onBack} className="soft-button py-2 px-4 text-xs flex items-center gap-2 cursor-pointer font-bold text-neutral-700 dark:text-neutral-200">
          <ArrowLeft size={16} />
          <span>Quay lại</span>
        </button>
        <div className="flex items-center gap-2 text-xs font-semibold text-neutral-700 dark:text-neutral-200">
          <IconExport3D size={22} />
          <span>Xuất file</span>
        </div>
      </div>

      <div className="soft-surface p-5 sm:p-8 space-y-6">
        <div className="border-b border-neutral-200 dark:border-neutral-800 pb-4">
          <h2 className="type-h2 font-bold text-neutral-900 dark:text-white flex items-center gap-3">
            <IconExport3D size={44} />
            <span>Xuất file</span>
          </h2>
        </div>

        {houseError && <p role="alert" className="text-xs font-bold text-rose-700">{houseError}</p>}

        <div className="grid gap-4 sm:grid-cols-2">
          {houses.length > 1 && (
            <label className="sm:col-span-2">
              <span className={labelClass}>Căn trọ</span>
              <select className={fieldClass} value={houseSel} onChange={(e) => setHouseSel(e.target.value)}>
                <option value="all">Tất cả các căn</option>
                {houses.map((h) => <option key={h.id} value={h.id}>{h.name}</option>)}
              </select>
            </label>
          )}
          <MonthPick label="Từ tháng" value={from} max={current} onChange={setFrom} />
          <MonthPick label="Đến tháng" value={to} max={current} onChange={setTo} />
        </div>

        <fieldset>
          <legend className={labelClass}>Định dạng</legend>
          <div className="flex flex-wrap gap-3">
            {([['xlsx', 'Excel (.xlsx)'], ['pdf', 'PDF (A4 ngang)']] as const).map(([value, label]) => (
              <label key={value} className="flex items-center gap-2 text-sm font-semibold text-neutral-800 dark:text-neutral-100 cursor-pointer">
                <input type="radio" name="export-format" checked={format === value} onChange={() => setFormat(value)} />
                {label}
              </label>
            ))}
          </div>
        </fieldset>

        <p className="text-xs text-neutral-600 dark:text-neutral-300">
          {chosen.length} căn × {months.length} tháng{months.length > 1 ? ', mỗi tháng một tab' : ''}.
        </p>

        <div className="flex flex-wrap items-center gap-3">
          <button type="button" onClick={run} disabled={busy || !chosen.length || !months.length}
            className="py-2.5 px-5 rounded-2xl bg-emerald-600 hover:bg-emerald-700 disabled:opacity-60 text-white text-xs font-bold cursor-pointer shadow-xs">
            {busy ? 'Đang tạo file…' : 'Tải về'}
          </button>
          {message && (
            <p role={message.ok ? 'status' : 'alert'} className={message.ok ? 'text-xs font-bold text-emerald-700' : 'text-xs font-bold text-rose-700'}>{message.text}</p>
          )}
        </div>
      </div>
    </div>
  );
}
