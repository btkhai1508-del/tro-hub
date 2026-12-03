/**
 * Who is signed in on the Cloudflare Worker, and the payment portal of their house: the bank
 * and account rent is paid into. Chủ trọ sets it per house; residents read their own house's.
 * Sessions without a Worker token (Zalo login, older sessions) fall back to the account the app
 * used before the portal existed.
 */
import { useEffect, useState } from 'react';
import { onWorkerSessionChange, workerFetch } from './api';

export interface WorkerViewer {
  kind: 'resident' | 'staff';
  id: number;
  name: string;
  phone?: string | null;
  role?: 'owner' | 'manager';
  houseId?: string;
  houseIds?: string[];
  roomName?: string | null;
  /** Resident: staff reset the password; a new one must be chosen before using the app. */
  mustChangePassword?: boolean;
}

export interface PaymentPortal {
  ready: boolean;
  bankBin: string;
  bankCode: string;
  bankName: string;
  accountNo: string;
  accountName: string;
  zaloCheckout: boolean;
  /** Số căn + số phòng của cư dân (6 số). Nội dung chuyển khoản = payPrefix + MMYYYY. Null khi chưa biết. */
  payPrefix?: string | null;
  /** false until the Worker answered (or there is nothing to ask): draw no QR before, so the old transfer format never flashes. */
  loaded?: boolean;
}

export const DEFAULT_PORTAL: PaymentPortal = {
  ready: true,
  bankBin: '970422',
  bankCode: 'mbbank',
  bankName: 'MB BANK',
  accountNo: '0902371800',
  accountName: 'Bùi Trung Khải',
  zaloCheckout: true,
  payPrefix: null,
};

const VIETINBANK_BIN = '970415';

/**
 * The transfer QR, drawn by SePay's VietQR service (vietqr.app) from bank BIN + account, with amount
 * and content filled in for the resident. VietinBank personal / household accounts only report a
 * transfer to SePay when the content carries "SEVQR", so it goes first there.
 * Docs: https://developer.sepay.vn/vi/tien-ich-khac/tao-qr-code
 */
export function vietQrUrl(portal: Pick<PaymentPortal, 'bankBin' | 'accountNo' | 'accountName'>, amount?: number, addInfo?: string) {
  const params = new URLSearchParams({ acc: portal.accountNo, bank: portal.bankBin });
  if (amount) params.set('amount', String(Math.round(amount)));
  const des = portal.bankBin === VIETINBANK_BIN && addInfo && !/SEVQR/i.test(addInfo) ? `SEVQR ${addInfo}` : addInfo;
  if (des) params.set('des', des);
  // "Chỉ QR": just the code, no VietQR logo and no text under it (the app shows the details itself).
  params.set('template', 'qronly');
  return `https://vietqr.app/img?${params}`;
}

let viewerRequest: Promise<WorkerViewer | null> | null = null;

/** One /api/me per page load; a new login reloads the app state anyway. */
export function loadWorkerViewer(): Promise<WorkerViewer | null> {
  viewerRequest ??= workerFetch('/api/me')
    .then((res) => (res.ok ? res.json() : null))
    .then((data) => data?.viewer ?? null)
    .catch(() => null);
  return viewerRequest;
}

onWorkerSessionChange(() => {
  viewerRequest = null;
});

export function useWorkerViewer(): WorkerViewer | null {
  const [viewer, setViewer] = useState<WorkerViewer | null>(null);
  useEffect(() => {
    let alive = true;
    loadWorkerViewer().then((v) => alive && setViewer(v));
    return () => { alive = false; };
  }, []);
  return viewer;
}

export async function fetchPaymentPortal(houseId: string): Promise<{ portal: PaymentPortal; canEdit: boolean } | null> {
  const res = await workerFetch(`/api/houses/${encodeURIComponent(houseId)}/payment-portal`).catch(() => null);
  const data = res?.ok ? await res.json().catch(() => null) : null;
  return data?.success ? { portal: data.portal, canEdit: Boolean(data.canEdit) } : null;
}

/** The portal of the signed-in resident's house, or the old default when there is none. Kept for the page's lifetime. */
let portalCache: PaymentPortal | null = null;
onWorkerSessionChange(() => {
  portalCache = null;
});

export function usePaymentPortal(): PaymentPortal {
  const [portal, setPortal] = useState<PaymentPortal>(() => portalCache ?? { ...DEFAULT_PORTAL, loaded: false });
  useEffect(() => {
    if (portalCache) return;
    let alive = true;
    loadWorkerViewer()
      .then((viewer) => (viewer?.kind === 'resident' && viewer.houseId ? fetchPaymentPortal(viewer.houseId) : null))
      .catch(() => null)
      .then((result) => {
        if (!alive) return;
        // A house without its own account still pays into the old one, but with its own transfer code.
        const next: PaymentPortal = !result
          ? { ...DEFAULT_PORTAL, loaded: true }
          : { ...(result.portal.ready ? result.portal : { ...DEFAULT_PORTAL, payPrefix: result.portal.payPrefix ?? null }), loaded: true };
        if (result) portalCache = next; // a failed or missing answer is asked again next time
        setPortal(next);
      });
    return () => { alive = false; };
  }, []);
  return portal;
}

const CONTACT_KEY = 'tro-hub:contact-phone';
export const DEFAULT_CONTACT_PHONE = '0902371800';

/**
 * Phone to call about a house: its Ban Quản Lý Trọ, else the landlord. A resident's is remembered so the
 * login page can show it too. Staff see the contact of `houseId` (or their first house); a manager who is
 * that contact sees the landlord's number instead.
 */
export function useContactPhone(houseId?: string): string {
  const [phone, setPhone] = useState<string>(() => {
    try { return localStorage.getItem(CONTACT_KEY) || DEFAULT_CONTACT_PHONE; } catch { return DEFAULT_CONTACT_PHONE; }
  });
  useEffect(() => {
    let alive = true;
    loadWorkerViewer()
      .then(async (viewer) => {
        const house = viewer?.kind === 'resident' ? viewer.houseId : houseId || viewer?.houseIds?.[0];
        if (!viewer || !house) return;
        const res = await workerFetch(`/api/houses/${encodeURIComponent(house)}/contact`);
        const data = res.ok ? await res.json() : null;
        if (!alive || !data?.success || !data.phone) return;
        if (viewer.kind === 'resident') {
          setPhone(data.phone);
          try { localStorage.setItem(CONTACT_KEY, data.phone); } catch { /* private mode */ }
        } else {
          setPhone(data.phone === viewer.phone && data.landlordPhone ? data.landlordPhone : data.phone);
        }
      })
      .catch(() => {});
    return () => { alive = false; };
  }, [houseId]);
  return phone;
}

/** Developer support address shown to Chủ trọ (VITE_SUPPORT_EMAIL at build time overrides it). */
export const SUPPORT_EMAIL: string = (import.meta.env.VITE_SUPPORT_EMAIL as string | undefined)?.trim() || 'btkhai1508@gmail.com';

export type SupportContact =
  | { kind: 'phone'; label: string; phone: string }
  | { kind: 'email'; label: string; email: string }
  | null;

/**
 * Who to contact, by role: a resident calls their Ban Quản Lý Trọ (else the Chủ trọ), a manager calls the
 * Chủ trọ, and a Chủ trọ sends feedback to the developer by email.
 */
export function useSupportContact(houseId?: string): SupportContact {
  const phone = useContactPhone(houseId);
  const [role, setRole] = useState<'resident' | 'owner' | 'manager' | null>(null);
  useEffect(() => {
    let alive = true;
    loadWorkerViewer()
      .then((v) => { if (alive) setRole(v?.kind === 'resident' ? 'resident' : v?.role ?? null); })
      .catch(() => {});
    return () => { alive = false; };
  }, []);
  if (role === 'owner') return SUPPORT_EMAIL ? { kind: 'email', label: 'Góp ý, hỗ trợ', email: SUPPORT_EMAIL } : null;
  if (role === 'manager') return { kind: 'phone', label: 'Liên hệ chủ trọ', phone };
  return { kind: 'phone', label: 'Liên hệ ban quản lý', phone };
}

export function formatPhoneSpaced(p: string): string {
  const d = p.replace(/\D/g, '');
  return d.length === 10 ? `${d.slice(0, 4)} ${d.slice(4, 7)} ${d.slice(7)}` : p;
}
