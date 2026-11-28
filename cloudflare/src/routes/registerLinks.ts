/**
 * Registration links: the landlord (or the manager of that house) picks a house and a room, the Worker
 * hands out a link, the resident opens it and fills in the rest. The account still waits for approval.
 *
 * The link is a door to a new account, so:
 *  - token `<ownerId>.<32 random bytes base64url>` (256 bits); only its SHA-256 is stored, in the landlord's
 *    store (table registration_links, both backends), so the URL can be copied only when it is created;
 *  - bound to exactly one house + one room: the public page cannot pick another;
 *  - valid 7 days, one account per link (spent atomically), revocable;
 *  - only Chủ trọ / Ban Quản Lý Trọ of that house create or revoke links (not the Developer, not residents);
 *  - wrong tokens are counted per IP (login_attempts scope 'reg_link_miss'), and the register attempt itself
 *    goes through the same per-IP / per-phone throttle as the public register.
 */
import type { Context, Hono } from 'hono';
import { actorOf, audit, fail, type App } from '../app.ts';
import { isWorkerSource } from '../billing/source.ts';
import { houseOwner, PhoneTakenError, releaseResident, reserveResident } from '../central/directory.ts';
import { ipKey, REGISTER_LIMITS, registerHit } from '../loginLimit.ts';
import { hashPassword, normalizePhone } from '../password.ts';
import { isLocalPhone } from '../residentInput.ts';
import { enqueueExport } from '../sheetExport.ts';
import { legacyRoomCode } from '../sheetSync.ts';
import type { TenantDb } from '../tenant/db.ts';
import { tenantFor, tenantOfOwner } from '../tenant/route.ts';

export const REGISTER_LINK = { ttlSec: 7 * 86400, maxMisses: 20, missWindowSec: 3600 } as const;
const DEFAULT_ORIGIN = 'https://tro-hub.onrender.com';
const TOKEN_RE = /^([1-9]\d{0,9})\.([A-Za-z0-9_-]{43})$/;
const nowSec = () => Math.floor(Date.now() / 1000);

const b64url = (bytes: Uint8Array) => btoa(String.fromCharCode(...bytes)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');

export async function tokenHash(token: string): Promise<string> {
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(token)));
  return [...digest].map((b) => b.toString(16).padStart(2, '0')).join('');
}

// Hash router: the page lives at /#/dang-ky/<token>.
const linkUrl = (c: Context<App>, token: string) => `${(c.env.PUBLIC_APP_ORIGIN || DEFAULT_ORIGIN).replace(/\/+$/, '')}/#/dang-ky/${token}`;

interface LinkRow { id: number; house_id: string; room_id: number; created_at: number; expires_at: number; used_at: number | null; revoked_at: number | null; created_by: string }

const roomOccupancy = (db: TenantDb, houseId: string, roomId: number) =>
  db
    .prepare(
      `SELECT rm.id, rm.name, rm.capacity,
              (SELECT COUNT(*) FROM residents r WHERE r.room_id = rm.id AND r.status IN ('approved', 'pending') AND r.deleted_at IS NULL) AS occupants
         FROM rooms rm WHERE rm.id = ? AND rm.house_id = ? AND rm.deleted_at IS NULL`
    )
    .bind(roomId, houseId)
    .first<{ id: number; name: string; capacity: number; occupants: number }>();

/** Chủ trọ / Ban Quản Lý Trọ of this house (requireHouse already checked the house is theirs). */
function landlordOrManager(c: Context<App>) {
  const v = c.get('viewer');
  return v.kind === 'staff' && (v.role === 'owner' || v.role === 'manager') && v.houseIds.includes(String(c.req.param('houseId')));
}

const LINK_GONE = 'Link đăng ký không còn hiệu lực. Vui lòng liên hệ chủ trọ để được gửi link mới.';

export function registerRegisterLinks(app: Hono<App>): void {
  // ---- Staff: create, list, revoke (under /api/houses/:houseId, so requireAuth + requireHouse apply) ----
  app.post('/api/houses/:houseId/register-links', async (c) => {
    if (!landlordOrManager(c)) return fail(c, 403, 'STAFF_ONLY', 'Chỉ Chủ trọ hoặc Ban Quản Lý Trọ của căn này tạo được link đăng ký.');
    const houseId = String(c.req.param('houseId'));
    const body = await c.req.json<{ roomId?: number }>().catch(() => ({}) as { roomId?: number });
    const db = await tenantFor(c, houseId);
    const room = await roomOccupancy(db, houseId, Number(body.roomId));
    if (!room) return fail(c, 400, 'ROOM_INVALID', 'Vui lòng chọn phòng của nhà này.');
    if (room.occupants >= room.capacity) return fail(c, 400, 'ROOM_FULL', `Phòng ${room.name} đã đủ ${room.capacity} người.`);
    const ownerId = await houseOwner(c.env.DB, houseId);
    if (ownerId === null) return fail(c, 404, 'HOUSE_NOT_FOUND', 'Không tìm thấy nhà trọ.');

    const token = `${ownerId}.${b64url(crypto.getRandomValues(new Uint8Array(32)))}`;
    const now = nowSec();
    const expiresAt = now + REGISTER_LINK.ttlSec;
    const row = await db
      .prepare(`INSERT INTO registration_links (token_hash, house_id, room_id, created_by, created_at, expires_at) VALUES (?, ?, ?, ?, ?, ?) RETURNING id`)
      .bind(await tokenHash(token), houseId, room.id, actorOf(c.get('viewer')), now, expiresAt)
      .first<{ id: number }>();
    await audit(c, actorOf(c.get('viewer')), 'register_link_create', houseId, `link:${row?.id}`);
    // The URL is answered once, here; afterwards only its hash exists.
    return c.json({ success: true, id: row?.id, url: linkUrl(c, token), room: room.name, expiresAt });
  });

  app.get('/api/houses/:houseId/register-links', async (c) => {
    if (!landlordOrManager(c)) return fail(c, 403, 'STAFF_ONLY', 'Chỉ Chủ trọ hoặc Ban Quản Lý Trọ của căn này xem được link đăng ký.');
    const houseId = String(c.req.param('houseId'));
    const db = await tenantFor(c, houseId);
    const { results } = await db
      .prepare(
        `SELECT l.id, l.room_id, rm.name AS room, l.created_at, l.expires_at
           FROM registration_links l JOIN rooms rm ON rm.id = l.room_id
          WHERE l.house_id = ? AND l.used_at IS NULL AND l.revoked_at IS NULL AND l.expires_at > ?
          ORDER BY l.created_at DESC LIMIT 100`
      )
      .bind(houseId, nowSec())
      .all<{ id: number; room_id: number; room: string; created_at: number; expires_at: number }>();
    return c.json({ success: true, links: results.map((r) => ({ id: r.id, roomId: r.room_id, room: r.room, createdAt: r.created_at, expiresAt: r.expires_at })) });
  });

  app.delete('/api/houses/:houseId/register-links/:linkId', async (c) => {
    if (!landlordOrManager(c)) return fail(c, 403, 'STAFF_ONLY', 'Chỉ Chủ trọ hoặc Ban Quản Lý Trọ của căn này thu hồi được link đăng ký.');
    const houseId = String(c.req.param('houseId'));
    const id = Number(c.req.param('linkId'));
    const db = await tenantFor(c, houseId);
    const r = await db
      .prepare(`UPDATE registration_links SET revoked_at = ? WHERE id = ? AND house_id = ? AND revoked_at IS NULL AND used_at IS NULL`)
      .bind(nowSec(), id, houseId)
      .run();
    if ((r.meta.changes ?? 0) !== 1) return fail(c, 404, 'LINK_NOT_FOUND', 'Không tìm thấy link đăng ký đang mở.');
    await audit(c, actorOf(c.get('viewer')), 'register_link_revoke', houseId, `link:${id}`);
    return c.json({ success: true });
  });

  // ---- Public: read the link (house + room names) and register through it ----
  /** The live link a token names, or an error response (wrong tokens count against the IP). */
  async function openLink(c: Context<App>) {
    c.header('Cache-Control', 'no-store');
    c.header('X-Robots-Tag', 'noindex');
    if (!(await isWorkerSource(c.env.DB))) return { error: fail(c, 404, 'NOT_FOUND', 'Không tìm thấy.') } as const;
    const ip = ipKey(c.req.header('CF-Connecting-IP'));
    const now = nowSec();
    if (ip) {
      const row = await c.env.DB.prepare(`SELECT count, window_start FROM login_attempts WHERE scope = 'reg_link_miss' AND key = ?`).bind(ip).first<{ count: number; window_start: number }>();
      if (row && row.window_start + REGISTER_LINK.missWindowSec > now && row.count >= REGISTER_LINK.maxMisses)
        return { error: fail(c, 429, 'TOO_MANY_TRIES', 'Bạn đã thử quá nhiều link sai. Vui lòng thử lại sau.') } as const;
    }
    const miss = async () => {
      if (ip) await registerHit(c.env.DB, 'reg_link_miss', ip, REGISTER_LINK.maxMisses, REGISTER_LINK.missWindowSec, now);
      return { error: fail(c, 404, 'LINK_INVALID', LINK_GONE) } as const;
    };
    const token = c.req.param('token') ?? '';
    const m = TOKEN_RE.exec(token);
    if (!m) return miss();
    const ownerId = Number(m[1]);
    // Only a real landlord's store is opened (no store is created for a made-up id).
    const owner = await c.env.DB.prepare(`SELECT 1 FROM staff WHERE id = ? AND role = 'owner'`).bind(ownerId).first();
    if (!owner) return miss();
    const db = await tenantOfOwner(c.env, ownerId);
    const link = await db
      .prepare(`SELECT id, house_id, room_id, created_at, expires_at, used_at, revoked_at, created_by FROM registration_links WHERE token_hash = ?`)
      .bind(await tokenHash(token))
      .first<LinkRow>();
    if (!link || (await houseOwner(c.env.DB, link.house_id)) !== ownerId) return miss();
    // A real link that was used, revoked or expired: no miss counted, but it opens nothing.
    if (link.used_at !== null || link.revoked_at !== null || link.expires_at <= now) return { error: fail(c, 410, 'LINK_GONE', LINK_GONE) } as const;
    const dir = await c.env.DB.prepare(`SELECT status FROM house_directory WHERE house_id = ?`).bind(link.house_id).first<{ status: string }>();
    if (dir?.status !== 'active') return { error: fail(c, 410, 'LINK_GONE', LINK_GONE) } as const;
    const room = await roomOccupancy(db, link.house_id, link.room_id);
    if (!room) return { error: fail(c, 410, 'LINK_GONE', LINK_GONE) } as const;
    const house = await db.prepare(`SELECT name FROM houses WHERE id = ?`).bind(link.house_id).first<{ name: string }>();
    return { link, db, ownerId, room, houseName: house?.name ?? '', ip: c.req.header('CF-Connecting-IP') ?? null } as const;
  }

  app.get('/api/public/register-link/:token', async (c) => {
    const open = await openLink(c);
    if ('error' in open) return open.error;
    return c.json({ success: true, houseName: open.houseName, room: open.room.name, expiresAt: open.link.expires_at });
  });

  app.post('/api/public/register-link/:token', async (c) => {
    const open = await openLink(c);
    if ('error' in open) return open.error;
    const { link, db, ownerId, room } = open;
    // House and room come from the link only; anything else in the body is ignored.
    const body = await c.req.json<{ name?: string; phone?: string; email?: string; gender?: string; password?: string }>().catch(() => ({}) as Record<string, never>);
    const name = String(body.name ?? '').trim();
    const phone = normalizePhone(body.phone ?? '');
    const password = String(body.password ?? '');
    const gender = String(body.gender ?? '').trim();
    if (!name || !isLocalPhone(phone) || password.length < 6 || !['Nam', 'Nữ'].includes(gender))
      return fail(c, 400, 'REGISTER_INVALID', 'Vui lòng điền đầy đủ họ tên, số điện thoại 10 số, giới tính và mật khẩu từ 6 ký tự.');

    const withinLimit =
      (!open.ip || (await registerHit(c.env.DB, 'reg_ip', open.ip, REGISTER_LIMITS.ip.max, REGISTER_LIMITS.ip.windowSec))) &&
      (await registerHit(c.env.DB, 'reg_phone', phone, REGISTER_LIMITS.phone.max, REGISTER_LIMITS.phone.windowSec));
    if (!withinLimit) return fail(c, 429, 'REGISTER_LIMIT', 'Bạn đã gửi đăng ký quá nhiều lần. Vui lòng thử lại sau hoặc liên hệ quản lý.');
    if (room.occupants >= room.capacity)
      return fail(c, 400, 'ROOM_FULL', `Phòng ${room.name} đã đủ ${room.capacity} người. Vui lòng liên hệ chủ trọ.`);

    // Spend the link first (atomic): two people racing on one link, only one gets through.
    const now = nowSec();
    const spent = await db
      .prepare(`UPDATE registration_links SET used_at = ? WHERE id = ? AND used_at IS NULL AND revoked_at IS NULL AND expires_at > ?`)
      .bind(now, link.id, now)
      .run();
    if ((spent.meta.changes ?? 0) !== 1) return fail(c, 410, 'LINK_GONE', LINK_GONE);
    const unspend = () => db.prepare(`UPDATE registration_links SET used_at = NULL WHERE id = ? AND used_resident_id IS NULL`).bind(link.id).run().catch(() => {});

    let id: number;
    try {
      id = await reserveResident(c.env.DB, { phone, ownerId, houseId: link.house_id });
    } catch (e) {
      await unspend();
      if (e instanceof PhoneTakenError) return fail(c, 400, 'PHONE_TAKEN', 'Số điện thoại này đã có tài khoản.');
      throw e;
    }
    try {
      await db.batch([
        db
          .prepare(`INSERT INTO residents (id, house_id, room_id, full_name, gender, phone, password_hash, email, status) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'pending')`)
          .bind(id, link.house_id, room.id, name, gender, phone, await hashPassword(password), String(body.email ?? '').trim() || null),
        db.prepare(`UPDATE registration_links SET used_resident_id = ? WHERE id = ?`).bind(id, link.id),
      ]);
    } catch (e) {
      await releaseResident(c.env.DB, id).catch(() => {});
      await unspend();
      throw e;
    }
    await audit(c, 'anonymous', 'register_via_link', link.house_id, `resident:${id}`);
    await enqueueExport(c.env.DB, 'register_account', {
      houseId: link.house_id, name, phone, email: String(body.email ?? '').trim(), gender,
      password: '', room: legacyRoomCode(link.house_id, room.name), approved: false,
    });
    return c.json({ success: true, approved: false, pendingApproval: true, houseName: open.houseName, room: room.name });
  });
}
