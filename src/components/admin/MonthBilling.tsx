import { Fragment, useCallback, useEffect, useRef, useState } from 'react';
import { Lock } from '../LineIcons';
import { useAdminHouses, workerCall } from './workerAdmin';
import { refreshBilling, refreshDashboard, refreshRooms } from '../../lib/adminRefresh';
import { compareRoomNames, meterCellError, meterUsage, usageLimit } from '../../lib/meterSheet';
import ConfirmSaveDialog from './ConfirmSaveDialog';

interface Row {
  houseId?: string; roomId: number; roomName: string; invoiceId: number | null; draft: boolean; paymentStatus: string;
  dienCu: number; dienMoi: number; nuocCu: number; nuocMoi: number; missingMeters: boolean; soNguoi?: number;
  /** True when no earlier month has a reading: the old reading is typed by hand (first month of a house, room or meter). */
  dienCuEditable?: boolean; nuocCuEditable?: boolean;
}
type Edits = Record<number, { e?: string; w?: string; eo?: string; wo?: string }>;
type Kind = 'e' | 'w';


/**
 * Meter entry on the Worker (Điện nước tool), in the old main table (Phòng | Điện cũ | Điện mới | Nước cũ | Nước mới;
 * admin-meter-table turns rows into cards on phones). Only readings, no money (issuing is the Tạo hoá đơn button of the
 * Hoá đơn tab). The old reading is last month's new one (read-only). A new reading saves on blur or Enter; one smaller than the old
 * reading shows its error in place and is not sent.
 */
export default function MonthBilling({ month, months = [], onMonthChange }: { month: string; months?: string[]; onMonthChange?: (m: string) => void }) {
  const { houses, error: houseError } = useAdminHouses();
  // 'all' = every house of this account (default), else one house id; same filter style as Phòng & Khách.
  const [houseFilter, setHouseFilter] = useState('all');
  const houseIds = houseFilter === 'all' ? houses.map((h) => h.id) : [houseFilter];
  const houseKey = houseIds.join(',');
  const [rooms, setRooms] = useState<Row[]>([]);
  const [loaded, setLoaded] = useState(false);
  const [loadError, setLoadError] = useState('');
  const [edits, setEdits] = useState<Edits>({});
  const [rowError, setRowError] = useState<Record<number, string>>({});
  const [saving, setSaving] = useState<Record<number, boolean>>({});
  const [saved, setSaved] = useState<Record<number, boolean>>({});
  // A usage far above the usual (per person) waits for a confirmation before it is saved.
  const [ask, setAsk] = useState<{ roomId: number; kinds: Kind[]; lines: string[] } | null>(null);
  const confirmed = useRef<Record<string, boolean>>({});
  // Cells the admin has left (blur or Enter): only those show their error, never while typing.
  const [left, setLeft] = useState<Record<string, boolean>>({});
  const inflight = useRef<Record<number, string>>({});
  // Saves of one room run one after another, so two quick blurs cannot overtake each other.
  const queue = useRef<Record<number, Promise<unknown>>>({});

  const loadSeq = useRef(0);
  const load = useCallback(async () => {
    if (!houseKey) return;
    const seq = ++loadSeq.current;
    setRooms([]);
    setLoaded(false);
    setLoadError('');
    setEdits({});
    setRowError({});
    setLeft({});
    const ids = houseKey.split(',');
    const answers = await Promise.all(ids.map((id) => workerCall(`/api/admin/rooms?month=${encodeURIComponent(month)}&houseId=${encodeURIComponent(id)}`)));
    if (seq !== loadSeq.current) return; // a newer house/month request replaced this one
    const failed = answers.find((r) => !r.ok);
    if (failed && !failed.ok) { setLoadError(failed.error); return; }
    // Every row carries its house, so a save always goes to the right one.
    setRooms(answers.flatMap((r, i) => (r.ok ? (r.data.rooms ?? []).map((row: Row) => ({ ...row, houseId: row.houseId || ids[i] })).sort((a: Row, b: Row) => compareRoomNames(a.roomName, b.roomName)) : [])));
    setLoaded(true);
  }, [houseKey, month]);

  useEffect(() => { load(); }, [load]);

  const setEdit = (roomId: number, key: Kind | 'eo' | 'wo', value: string) => {
    setLeft((cur) => (cur[`${roomId}${key}`] ? { ...cur, [`${roomId}${key}`]: false } : cur));
    setEdits((cur) => ({ ...cur, [roomId]: { ...cur[roomId], [key]: value.replace(/\D/g, '') } }));
  };

  const textOf = (r: Row, k: Kind) => {
    const saved = k === 'e' ? r.dienMoi : r.nuocMoi;
    return edits[r.roomId]?.[k] ?? (saved ? String(saved) : '');
  };
  /** The old reading in force: the one being typed (first month only), else the saved one. */
  const oldOf = (r: Row, k: Kind) => {
    const typed = edits[r.roomId]?.[k === 'e' ? 'eo' : 'wo'];
    return typed !== undefined && typed !== '' ? Number(typed) : (k === 'e' ? r.dienCu : r.nuocCu);
  };
  const errorOf = (r: Row, k: Kind) => {
    const ed = edits[r.roomId]?.[k];
    return ed === undefined ? null : meterCellError(oldOf(r, k), ed);
  };


  const dirtyOf = (room: Row) => {
    const ed = edits[room.roomId] ?? {};
    const data: { dienMoi?: number; nuocMoi?: number; dienCu?: number; nuocCu?: number } = {};
    if (room.dienCuEditable && ed.eo !== undefined && ed.eo !== '' && Number(ed.eo) !== room.dienCu) data.dienCu = Number(ed.eo);
    if (room.nuocCuEditable && ed.wo !== undefined && ed.wo !== '' && Number(ed.wo) !== room.nuocCu) data.nuocCu = Number(ed.wo);
    if (ed.e !== undefined && ed.e !== '' && Number(ed.e) !== room.dienMoi) data.dienMoi = Number(ed.e);
    if (ed.w !== undefined && ed.w !== '' && Number(ed.w) !== room.nuocMoi) data.nuocMoi = Number(ed.w);
    return data;
  };

  // One save per room with what changed (blur or Enter). A cell with an error is not sent; an identical save already running is not sent twice.
  const saveRoom = (room: Row, skip: Kind[] = []) => {
    const data = dirtyOf(room);
    if (errorOf(room, 'e') || skip.includes('e')) delete data.dienMoi;
    if (errorOf(room, 'w') || skip.includes('w')) delete data.nuocMoi;
    // Cells the admin cancelled go back to the saved reading.
    if (skip.length > 0) setEdits((cur) => { const ed = { ...(cur[room.roomId] ?? {}) }; for (const k of skip) delete ed[k]; return { ...cur, [room.roomId]: ed }; });
    // Too much used for the people of the room: ask first (Huỷ puts the cell back, Lưu saves it).
    const people = Number(room.soNguoi) || 0;
    const over: { k: Kind; use: number }[] = [];
    for (const k of ['e', 'w'] as Kind[]) {
      const v = k === 'e' ? data.dienMoi : data.nuocMoi;
      if (v === undefined) continue;
      const use = v - oldOf(room, k);
      if (use > usageLimit(k, people) && !confirmed.current[`${room.roomId}${k}=${v}`]) over.push({ k, use });
    }
    if (over.length > 0) {
      if (ask) return;
      const who = people > 0 ? `${people} người` : 'phòng chưa có người';
      setAsk({
        roomId: room.roomId,
        kinds: over.map((o) => o.k),
        lines: over.map((o) => o.k === 'e'
          ? `Điện: dùng ${o.use} kWh (${who}, thường không quá ${usageLimit('e', people)} kWh)`
          : `Nước: dùng ${o.use} m³ (${who}, thường không quá ${usageLimit('w', people)} m³)`),
      });
      return;
    }
    if (Object.keys(data).length === 0) {
      // Empty or unchanged text: nothing to save, drop it (a wrong number stays on screen with its error).
      setEdits((cur) => {
        const ed = { ...(cur[room.roomId] ?? {}) };
        for (const k of ['e', 'w'] as Kind[]) if (!errorOf(room, k)) delete ed[k];
        delete ed.eo; delete ed.wo;
        return { ...cur, [room.roomId]: ed };
      });
      return;
    }
    const sig = JSON.stringify(data);
    if (inflight.current[room.roomId] === sig) return;
    inflight.current[room.roomId] = sig;
    const body = { month, houseId: room.houseId, room: room.roomName, data };
    const run = async () => {
      setSaving((cur) => ({ ...cur, [room.roomId]: true }));
      const r = await workerCall('/api/admin/room-detail', { method: 'POST', body: JSON.stringify(body) });
      setSaving((cur) => ({ ...cur, [room.roomId]: false }));
      if (inflight.current[room.roomId] === sig) delete inflight.current[room.roomId];
      if (!r.ok) { setRowError((cur) => ({ ...cur, [room.roomId]: r.error })); return; }
      setRowError((cur) => { const { [room.roomId]: _gone, ...rest } = cur; return rest; });
      // Drop only the fields that were saved and still hold the saved text (the admin may have typed on).
      setEdits((cur) => {
        const ed = { ...(cur[room.roomId] ?? {}) };
        if (data.dienMoi !== undefined && Number(ed.e) === data.dienMoi) delete ed.e;
        if (data.nuocMoi !== undefined && Number(ed.w) === data.nuocMoi) delete ed.w;
        if (data.dienCu !== undefined && Number(ed.eo) === data.dienCu) delete ed.eo;
        if (data.nuocCu !== undefined && Number(ed.wo) === data.nuocCu) delete ed.wo;
        return { ...cur, [room.roomId]: ed };
      });
      const fresh: Row | undefined = r.data.data;
      if (fresh) setRooms((list) => list.map((x) => (x.roomId === fresh.roomId ? { ...x, ...fresh } : x)));
      setSaved((cur) => ({ ...cur, [room.roomId]: true }));
      window.setTimeout(() => setSaved((cur) => ({ ...cur, [room.roomId]: false })), 2000);
      refreshBilling(month);
      refreshRooms(month);
      refreshDashboard(month);
    };
    queue.current[room.roomId] = (queue.current[room.roomId] ?? Promise.resolve()).then(run, run);
  };

  const fieldCls = 'w-24 bg-white dark:bg-neutral-900 p-2 rounded-lg border border-neutral-200 dark:border-neutral-700 font-bold text-neutral-900 dark:text-white outline-none focus:ring-2 focus:ring-neutral-900 dark:focus:ring-white';
  const oldCls = 'w-36 max-w-full bg-neutral-100 dark:bg-neutral-800 p-2 rounded-lg border border-neutral-200 dark:border-neutral-700 font-bold text-neutral-500 dark:text-neutral-400 outline-none cursor-default';
  const badCls = '!border-rose-500 focus:!ring-rose-500';

  const leave = (r: Row, k: Kind) => { setLeft((cur) => ({ ...cur, [`${r.roomId}${k}`]: true })); saveRoom(r); };

  /** "Mới" cell as in the old table; a reading below the old one shows its error under the field and is not saved. */
  const reading = (r: Row, k: Kind) => {
    const err = left[`${r.roomId}${k}`] ? errorOf(r, k) : null;
    const errId = `meter-err-${r.roomId}-${k}`;
    return (
      <>
        <span className="meter-new-wrap relative inline-block w-36 max-w-full">
          <input type="text" inputMode="numeric" value={textOf(r, k)} disabled={r.paymentStatus === 'paid' || !loaded}
            aria-label={`${k === 'e' ? 'Điện' : 'Nước'} mới phòng ${r.roomName}`}
            aria-invalid={err ? true : undefined} aria-describedby={err ? errId : `meter-use-${r.roomId}-${k}`}
            onChange={(ev) => setEdit(r.roomId, k, ev.target.value)} onBlur={() => leave(r, k)}
            onKeyDown={(ev) => { if (ev.key === 'Enter') { ev.preventDefault(); leave(r, k); } }}
            className={`${r.paymentStatus === 'paid' ? oldCls : fieldCls} !w-full pr-16 ${r.paymentStatus === 'paid' ? '' : 'disabled:opacity-60'} ${err ? badCls : ''}`} />
          {/* The use of the month, faint at the end of the box. */}
          <span id={`meter-use-${r.roomId}-${k}`} className="pointer-events-none absolute right-2.5 top-1/2 -translate-y-1/2 text-[11px] font-medium text-neutral-400 dark:text-neutral-500 whitespace-nowrap">
            {usedOf(r, k) > 0 ? `${usedOf(r, k)} ` : ''}{k === 'e' ? 'kWh' : 'm³'}
          </span>
        </span>
        {err && <span id={errId} role="alert" className="mt-1 block text-[11px] font-bold text-rose-600 dark:text-rose-400">{err}</span>}
      </>
    );
  };
  const usedOf = (r: Row, k: Kind) => meterUsage(oldOf(r, k), textOf(r, k));

  /** "Cũ" cell: last month's new reading, read-only; typed by hand only while no earlier month has a reading. */
  const oldCell = (r: Row, k: Kind) => {
    const label = `${k === 'e' ? 'Điện' : 'Nước'} cũ phòng ${r.roomName}`;
    const editable = (k === 'e' ? r.dienCuEditable : r.nuocCuEditable) && r.paymentStatus !== 'paid';
    if (!editable) return <input type="text" readOnly tabIndex={-1} value={k === 'e' ? r.dienCu : r.nuocCu} aria-label={label} className={oldCls} />;
    const key = k === 'e' ? 'eo' : 'wo';
    const saved = k === 'e' ? r.dienCu : r.nuocCu;
    return (
      <input type="text" inputMode="numeric" value={edits[r.roomId]?.[key] ?? (saved ? String(saved) : '')} disabled={!loaded}
        aria-label={label} placeholder="Số đầu" title="Tháng đầu tiên: nhập số đang hiện trên đồng hồ"
        onChange={(ev) => setEdit(r.roomId, key, ev.target.value)} onBlur={() => saveRoom(r)}
        onKeyDown={(ev) => { if (ev.key === 'Enter') { ev.preventDefault(); saveRoom(r); } }}
        className={`${fieldCls} !w-36 max-w-full disabled:opacity-60`} />
    );
  };

  const roomState = (r: Row) => {
    if (saving[r.roomId]) return <span role="status" className="block text-[11px] font-bold text-neutral-500">Đang lưu...</span>;
    if (rowError[r.roomId]) return <span role="alert" className="block text-[11px] font-bold text-rose-600">{rowError[r.roomId]}</span>;
    if (saved[r.roomId] && Object.keys(dirtyOf(r)).length === 0) return <span role="status" className="block text-[11px] font-bold text-emerald-600">Đã lưu ✓</span>;
    return null;
  };

  const houseName = (id?: string) => houses.find((h) => h.id === id)?.name || id || '';
  const showHouseHeads = houseFilter === 'all' && houses.length > 1;
  const newHouse = (i: number) => showHouseHeads && (i === 0 || rooms[i - 1].houseId !== rooms[i].houseId);

  return (
    <>
      {/* Month and house filters sit between the Quay lại card and the table card, without a card of their own. */}
      <div className="admin-list-filters">
        {months.length > 0 && onMonthChange && (
          <label className="admin-status-filter">
            <span className="sr-only">Tháng</span>
            <select value={month} onChange={(e) => onMonthChange(e.target.value)} aria-label="Chọn tháng">
              {(months.includes(month) ? months : [month, ...months]).map((m) => <option key={m} value={m}>Tháng {m}</option>)}
            </select>
          </label>
        )}
        {houses.length > 1 && (
          <label className="admin-status-filter"><span className="sr-only">Căn</span><select value={houseFilter} onChange={(e) => setHouseFilter(e.target.value)} aria-label="Lọc theo căn"><option value="all">Tất cả căn</option>{houses.map((h) => <option key={h.id} value={h.id}>{h.name}</option>)}</select></label>
        )}
      </div>

    <div className="soft-card kit-form-surface p-4 sm:p-6 space-y-4">
      {(houseError || loadError) && <p role="alert" className="text-xs font-bold text-rose-600">{houseError || loadError}</p>}
      {!loaded && !loadError && !houseError && <p role="status" className="text-xs text-neutral-600 dark:text-neutral-300">Đang tải danh sách phòng...</p>}

      {loaded && rooms.length > 0 && (
        <div className="overflow-x-auto">
          <table className="admin-meter-table w-full text-left text-xs">
            <thead>
              <tr className="bg-neutral-50 dark:bg-neutral-800/80 text-neutral-600 dark:text-neutral-200 font-bold uppercase">
                <th className="p-3">Phòng</th>
                <th className="p-3">Điện cũ</th>
                <th className="p-3">Điện mới</th>
                <th className="p-3">Nước cũ</th>
                <th className="p-3">Nước mới</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-neutral-100 dark:divide-neutral-800">
              {rooms.map((r, i) => (
                <Fragment key={r.roomId}>
                  {newHouse(i) && (
                    <tr className="meter-house-row"><td colSpan={5} className="p-2 pt-4"><div className="rounded-xl bg-neutral-100 dark:bg-neutral-800 px-4 py-2.5 text-center text-base font-bold tracking-wide text-neutral-900 dark:text-white">{houseName(r.houseId)}</div></td></tr>
                  )}
                  <tr data-testid="month-room" data-room={r.roomName} className="hover:bg-neutral-50/50 dark:hover:bg-neutral-800/40 transition-colors">
                    <td className="p-3 font-bold text-neutral-900 dark:text-white">
                      <span className="inline-flex items-center gap-1.5">{r.roomName}{r.paymentStatus === 'paid' && <span title="Phòng đã đóng tiền nên chỉ số được khoá. Bỏ Đã đóng ở mục Hoá đơn để sửa." className="inline-flex"><Lock size={13} aria-label="Đã đóng, chỉ số đã khoá" className="text-neutral-500" /></span>}</span>
                      {roomState(r)}
                    </td>
                    <td data-label="Điện cũ" className="p-2">{oldCell(r, 'e')}</td>
                    <td data-label="Điện mới" className="p-2">{reading(r, 'e')}</td>
                    <td data-label="Nước cũ" className="p-2">{oldCell(r, 'w')}</td>
                    <td data-label="Nước mới" className="p-2">{reading(r, 'w')}</td>
                  </tr>
                </Fragment>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {loaded && rooms.length === 0 && <p className="text-xs text-neutral-600 dark:text-neutral-300">Nhà này chưa có phòng.</p>}
    </div>
    <ConfirmSaveDialog
      open={ask !== null}
      title={`Phòng ${rooms.find((x) => x.roomId === ask?.roomId)?.roomName ?? ''} dùng nhiều hơn bình thường`}
      lines={ask?.lines ?? []}
      message="Kiểm tra lại chỉ số mới. Đúng thì bấm Lưu, nhập nhầm thì bấm Huỷ để nhập lại."
      confirmLabel="Lưu"
      onConfirm={() => {
        const room = rooms.find((x) => x.roomId === ask?.roomId);
        const kinds = ask?.kinds ?? [];
        setAsk(null);
        if (!room) return;
        const ed = edits[room.roomId] ?? {};
        for (const kind of kinds) confirmed.current[`${room.roomId}${kind}=${Number(ed[kind])}`] = true;
        saveRoom(room);
      }}
      onCancel={() => {
        const room = rooms.find((x) => x.roomId === ask?.roomId);
        const kinds = ask?.kinds ?? [];
        setAsk(null);
        if (room) saveRoom(room, kinds);
      }}
    />
    </>
  );
}
