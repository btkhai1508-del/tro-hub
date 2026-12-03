/**
 * Declarations every part of the Worker shares: the bindings, who is calling, the JSON error shape,
 * the audit log and the access checks used as middleware.
 */
import type { Context, Next } from 'hono';
import type { TenantStore } from './tenant/store.ts';

export interface Env {
  DB: D1Database;
  TENANT: DurableObjectNamespace<TenantStore>;
  AVATARS?: R2Bucket; // ảnh đại diện (routes/avatar.ts); thiếu binding thì API ảnh trả 503
  JWT_SECRET: string;
  TOTP_ENC_KEY?: string; // (secret) mã hoá khoá Google Authenticator của Developer; thiếu thì Developer đăng nhập như cũ kèm cảnh báo
  CCCD_KEY: string;
  GOOGLE_CLIENT_ID?: string;
  GOOGLE_CLIENT_SECRET?: string;
  ZALO_CHECKOUT_ACCOUNT?: string; // "<bin>:<số tài khoản>" đã đăng ký với Zalo Checkout
  ALLOWED_ORIGINS?: string; // comma-separated, e.g. "http://localhost:3000,https://tro-hub.pages.dev"
  SEPAY_OAUTH_CLIENT_ID?: string; // ứng dụng OAuth của Trọ Hub trên SePay (secret)
  SEPAY_OAUTH_CLIENT_SECRET?: string; // (secret)
  SEPAY_OAUTH_BASE?: string; // mặc định https://my.sepay.vn; trỏ sang mock khi thử trên máy
  SEPAY_WEBHOOK_ORIGIN?: string; // địa chỉ public SePay gửi webhook về, nếu khác địa chỉ Worker
  SHEET_WRITES?: string; // 'off': không tô cột P / không ghi cổng thanh toán sang Apps Script (chạy thử trên máy)
  ZALO_APP_SECRET?: string; // khoá bí mật ứng dụng Zalo Mini App (secret)
  EXPRESS_ORIGIN?: string; // server Express còn chạy giặt sấy, mặc định https://tro-hub.onrender.com
  BANKHUB_BASE?: string; // SePay Bank Hub; mặc định https://bankhub-api.sepay.vn, sandbox: https://bankhub-api-sandbox.sepay.vn
  BANKHUB_CLIENT_ID?: string; // (secret)
  BANKHUB_CLIENT_SECRET?: string; // (secret)
  BANKHUB_ALLOW_LOCAL?: string; // '1': cho BANKHUB_BASE là http://localhost (chỉ khi chạy thử)
  PUBLIC_APP_ORIGIN?: string; // địa chỉ app cho link thanh toán công khai (/#/pay/<token>), mặc định https://tro-hub.onrender.com
  BANKHUB_IPN_KEY?: string; // Apikey SePay gửi kèm IPN và webhook Bank Hub (secret); không đặt = từ chối hết
  UNSPLASH_ACCESS_KEY?: string; // (secret) Access Key ứng dụng Unsplash cho ảnh nền mỗi ngày; không đặt = app dùng ảnh nền có sẵn
  UNSPLASH_BACKGROUND?: string; // (secret) tên khác của cùng khoá Unsplash (đã đặt trên Cloudflare dưới tên này)
}

/** Who is calling, read fresh from D1 on every request. */
export type Viewer =
  | { kind: 'resident'; id: number; name: string; phone: string | null; houseId: string; roomId: number | null; roomName: string | null; mustChangePassword?: boolean }
  | { kind: 'staff'; id: number; name: string; phone: string; role: StaffRole; houseIds: string[] };

export type StaffRole = 'developer' | 'owner' | 'manager';

export type App = { Bindings: Env; Variables: { viewer: Viewer } };

export const fail = (c: Context, status: 400 | 401 | 403 | 404 | 409 | 410 | 429 | 502 | 503, errorCode: string, error: string) =>
  c.json({ success: false, errorCode, error }, status);

export async function audit(c: Context<App>, actor: string, action: string, houseId: string | null = null, target: string | null = null) {
  await c.env.DB.prepare('INSERT INTO audit_log (actor, action, house_id, target, ip) VALUES (?, ?, ?, ?, ?)')
    .bind(actor, action, houseId, target, c.req.header('CF-Connecting-IP') ?? null)
    .run();
}

export const actorOf = (v: Viewer) => `${v.kind}:${v.id}`;
/** Chủ trọ: owns their houses, sets their bank accounts, sees their summary and creates Ban Quản Lý Trọ. */
export const isOwner = (v: Viewer) => v.kind === 'staff' && v.role === 'owner';
/** Developer: the person who sells Trọ Hub; can open every house. */
export const isDeveloper = (v: Viewer) => v.kind === 'staff' && v.role === 'developer';

export function canAccessHouse(viewer: Viewer, houseId: string) {
  if (isDeveloper(viewer)) return true; // the Developer opens every house; a missing one answers 404 later
  return viewer.kind === 'resident' ? viewer.houseId === houseId : viewer.houseIds.includes(houseId);
}

/** Every route under /api/houses/:houseId goes through here: the house comes from the URL, the right to see it from D1. */
export async function requireHouse(c: Context<App>, next: Next) {
  const viewer = c.get('viewer');
  const houseId = c.req.param('houseId') ?? '';
  if (!canAccessHouse(viewer, houseId)) {
    await audit(c, actorOf(viewer), 'house_access_denied', houseId);
    return fail(c, 403, 'HOUSE_FORBIDDEN', 'Bạn không có quyền xem nhà trọ này.');
  }
  await next();
}

export const staffOnly = async (c: Context<App>, next: Next) =>
  c.get('viewer').kind === 'staff' ? next() : fail(c, 403, 'STAFF_ONLY', 'Chỉ quản lý mới dùng được chức năng này.');

export const ownerOnly = async (c: Context<App>, next: Next) =>
  isOwner(c.get('viewer')) ? next() : fail(c, 403, 'OWNER_ONLY', 'Chỉ Chủ trọ dùng được chức năng này.');

export const developerOnly = async (c: Context<App>, next: Next) =>
  isDeveloper(c.get('viewer')) ? next() : fail(c, 403, 'DEVELOPER_ONLY', 'Chỉ Developer dùng được chức năng này.');
