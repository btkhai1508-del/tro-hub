import { useCallback, useEffect, useState } from 'react';
import { Link2, Trash2 } from 'lucide-react';
import { AlertCircle, Copy } from './AppIcons';
import { workerFetch } from '../lib/api';
import type { WorkerHouse, WorkerRoom } from '../lib/workerAccounts';

/**
 * Quản lý tài khoản → Tạo tài khoản mới → "Tạo link": pick a house + a room, get a link the resident opens to
 * fill in the rest (still waits for approval). The URL is shown only right after it is made (the Worker
 * keeps only its hash); open links can be revoked. Chủ trọ sees all their houses, a manager only theirs
 * (/api/houses already answers that list).
 */
type OpenLink = { id: number; roomId: number; room: string; createdAt: number; expiresAt: number };

const dateVn = (sec: number) =>
  new Date(sec * 1000).toLocaleString('vi-VN', { timeZone: 'Asia/Ho_Chi_Minh', hour: '2-digit', minute: '2-digit', day: '2-digit', month: '2-digit' });

async function call<T>(path: string, method = 'GET', body?: unknown): Promise<T & { success: boolean; error?: string }> {
  const res = await workerFetch(path, { method, body: body === undefined ? undefined : JSON.stringify(body) }).catch(() => null);
  return (await res?.json().catch(() => null)) ?? ({ success: false, error: 'Không kết nối được máy chủ.' } as T & { success: boolean; error?: string });
}

export function RegisterLinkPanel({ houses, houseId, setHouseId, rooms }: {
  houses: WorkerHouse[];
  houseId: string;
  setHouseId: (id: string) => void;
  rooms: WorkerRoom[];
}) {
  const [roomId, setRoomId] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [created, setCreated] = useState<{ id: number; url: string; room: string; expiresAt: number } | null>(null);
  const [copied, setCopied] = useState(false);
  const [links, setLinks] = useState<OpenLink[] | null>(null);
  const [revoking, setRevoking] = useState<number | null>(null);

  const base = `/api/houses/${encodeURIComponent(houseId)}/register-links`;

  const load = useCallback(async () => {
    if (!houseId) return;
    const d = await call<{ links: OpenLink[] }>(base);
    setLinks(d.success ? d.links : []);
  }, [base, houseId]);

  useEffect(() => {
    setRoomId('');
    setCreated(null);
    setLinks(null);
    load();
  }, [load]);

  const create = async () => {
    setError('');
    setCopied(false);
    if (!roomId) { setError('Vui lòng chọn phòng.'); return; }
    setBusy(true);
    const d = await call<{ id: number; url: string; room: string; expiresAt: number }>(base, 'POST', { roomId: Number(roomId) });
    setBusy(false);
    if (!d.success) { setError(d.error || 'Chưa tạo được link.'); return; }
    setCreated({ id: d.id, url: d.url, room: d.room, expiresAt: d.expiresAt });
    load();
  };

  const copy = async () => {
    if (!created) return;
    try {
      await navigator.clipboard.writeText(created.url);
      setCopied(true);
      setTimeout(() => setCopied(false), 1800);
    } catch { /* clipboard blocked: the link stays selectable */ }
  };

  const share = async () => {
    if (!created) return;
    try { await navigator.share({ title: 'Link đăng ký Trọ-Hub', url: created.url }); } catch { /* cancelled */ }
  };

  const revoke = async (link: OpenLink) => {
    if (!window.confirm(`Thu hồi link đăng ký phòng ${link.room}? Người nhận sẽ không dùng được nữa.`)) return;
    setRevoking(link.id);
    const d = await call(`${base}/${link.id}`, 'DELETE');
    setRevoking(null);
    if (!d.success) { setError(d.error || 'Chưa thu hồi được.'); return; }
    if (created?.id === link.id) setCreated(null);
    load();
  };

  // Desktop: create on the left, open links on the right. Phone: one column, as before.
  return (
    <div className="space-y-4 lg:grid lg:grid-cols-2 lg:items-start lg:gap-8 lg:space-y-0">
      <div className="min-w-0 space-y-4">
      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
        {houses.length > 1 && (
          <div className="min-w-0">
            <label htmlFor="reg-link-house-pick" className="mb-2 block apple-headline kit-text-primary">Căn trọ</label>
            <select id="reg-link-house-pick" value={houseId} onChange={(e) => setHouseId(e.target.value)} className="kit-field min-h-12 w-full cursor-pointer px-3.5">
              {houses.map((h) => <option key={h.id} value={h.id} className="bg-white text-neutral-900 dark:bg-neutral-900 dark:text-white">{h.name}</option>)}
            </select>
          </div>
        )}
        <div className="min-w-0">
          <label htmlFor="reg-link-room-pick" className="mb-2 block apple-headline kit-text-primary">Số phòng</label>
          <select id="reg-link-room-pick" value={roomId} onChange={(e) => { setRoomId(e.target.value); setCreated(null); }} className="kit-field min-h-12 w-full cursor-pointer px-3.5">
            <option value="" disabled>Chọn phòng</option>
            {rooms.map((r) => (
              <option key={r.id} value={String(r.id)} disabled={r.occupants >= r.capacity} className="bg-white text-neutral-900 dark:bg-neutral-900 dark:text-white">
                Phòng {r.name}{r.occupants >= r.capacity ? ' (đủ người)' : ''}
              </option>
            ))}
          </select>
        </div>
      </div>

      {error && (
        <div role="alert" className="kit-feedback flex items-start gap-2 rounded-2xl border border-rose-200/80 bg-rose-50/90 p-3.5 text-sm text-rose-800 dark:border-rose-500/20 dark:bg-rose-950/70 dark:text-rose-200">
          <AlertCircle aria-hidden="true" size={17} className="mt-0.5 shrink-0" />
          <span className="leading-relaxed">{error}</span>
        </div>
      )}

      <button type="button" onClick={create} disabled={busy || !houseId} className="primary-button min-h-12 w-full px-4 py-3 apple-control">
        {busy ? <span aria-hidden="true" className="ui-spinner h-4 w-4 shrink-0" /> : <Link2 aria-hidden="true" size={17} className="shrink-0" />}
        <span>{busy ? 'Đang tạo…' : 'Tạo link'}</span>
      </button>

      {created && (
        <div role="status" className="liquid-panel-subtle space-y-3 rounded-2xl p-4">
          <p className="apple-headline kit-text-primary">Link phòng {created.room} · hết hạn {dateVn(created.expiresAt)}</p>
          <input readOnly value={created.url} onFocus={(e) => e.currentTarget.select()} aria-label="Link đăng ký" className="kit-field min-h-11 w-full px-3 font-num text-[13px]" />
          <div className="flex flex-wrap gap-2">
            <button type="button" onClick={copy} className="soft-button min-h-11 flex-1 px-4 apple-control">
              <Copy aria-hidden="true" size={16} /> {copied ? 'Đã sao chép' : 'Sao chép'}
            </button>
            {typeof navigator !== 'undefined' && 'share' in navigator && (
              <button type="button" onClick={share} className="soft-button min-h-11 flex-1 px-4 apple-control">Chia sẻ</button>
            )}
          </div>
        </div>
      )}

      </div>

      <div className="min-w-0">
        <h3 className="mb-2 apple-headline kit-text-primary">Link đang mở</h3>
        {links === null ? (
          <p className="apple-callout kit-text-secondary">Đang tải…</p>
        ) : links.length === 0 ? (
          <p className="apple-callout kit-text-secondary">Chưa có link nào.</p>
        ) : (
          <ul className="liquid-panel-subtle divide-y divide-neutral-200/70 rounded-2xl dark:divide-white/10">
            {links.map((l) => (
              <li key={l.id} className="flex items-center justify-between gap-3 px-4 py-2.5">
                <div className="min-w-0">
                  <p className="font-num text-[14px] font-semibold kit-text-primary">Phòng {l.room}</p>
                  <p className="text-[12.5px] kit-text-secondary">Hết hạn {dateVn(l.expiresAt)}</p>
                </div>
                <button type="button" onClick={() => revoke(l)} disabled={revoking === l.id} className="soft-button min-h-11 shrink-0 px-3 apple-control disabled:opacity-50">
                  <Trash2 aria-hidden="true" size={15} /> {revoking === l.id ? 'Đang thu hồi…' : 'Thu hồi'}
                </button>
              </li>
            ))}
          </ul>
        )}
      </div>
    </div>
  );
}
