/**
 * Login, sessions and password change. Staff accounts live in the central D1; a resident's account
 * is a row of their landlord's store, found through the central resident index.
 */
import type { Context, Hono, Next } from 'hono';
import { actorOf, audit, developerOnly, fail, isDeveloper, type App, type StaffRole, type Viewer } from '../app.ts';
import { residentRoute } from '../central/directory.ts';
import { LOGIN_LIMITS, activeLocks, ipKey, lockedMessage, loginFailure, loginStatus, loginSuccess, unlockPhone } from '../loginLimit.ts';
import { hashPassword, normalizePhone, verifyPassword } from '../password.ts';
import { signChallenge, signToken, verifyChallenge, verifyToken } from '../token.ts';
import { decryptSecret, encryptSecret, base32Encode, hashRecovery, matchStep, newRecoveryCodes, newSecret, otpauthUrl, totpConfigured } from '../totp.ts';
import type { TenantDb } from '../tenant/db.ts';
import { tenantOfOwner } from '../tenant/route.ts';
import { ZaloError, zaloPhone } from '../zalo.ts';

type ResidentRow = { id: number; full_name: string; phone: string | null; house_id: string; room_id: number | null; room_name: string | null; must_change_password: number };

/**
 * Who the token belongs to, read fresh. issuedAt (the token's iat) must not be older than the
 * account's last password change: changing or resetting a password signs out every older session.
 * `tid` is the landlord a resident token was issued for; without it the resident index tells.
 */
async function loadViewer(
  env: App['Bindings'],
  sub: number,
  kind: 'resident' | 'staff',
  issuedAt = Infinity,
  tid?: number
): Promise<Viewer | null> {
  const db = env.DB;
  const limit = issuedAt === Infinity ? Number.MAX_SAFE_INTEGER : issuedAt;
  if (kind === 'resident') {
    const ownerId = tid ?? (await residentRoute(db, { id: sub }))?.owner_id;
    if (ownerId === undefined) return null;
    // The resident is looked up by id inside that landlord's store only: a token carrying someone
    // else's landlord id finds nothing.
    const row = await (await tenantOfOwner(env, ownerId))
      .prepare(
        `SELECT r.id, r.full_name, r.phone, r.house_id, r.room_id, rm.name AS room_name, r.must_change_password
           FROM residents r LEFT JOIN rooms rm ON rm.id = r.room_id
          WHERE r.id = ? AND r.status = 'approved' AND r.deleted_at IS NULL
            AND (r.password_changed_at IS NULL OR r.password_changed_at <= ?)`
      )
      .bind(sub, limit)
      .first<ResidentRow>();
    if (!row) return null;
    // mustChangePassword: staff reset the password to a temporary one; the app asks for a new one before anything else.
    return {
      kind, id: row.id, name: row.full_name, phone: row.phone, houseId: row.house_id, roomId: row.room_id, roomName: row.room_name,
      mustChangePassword: Boolean(row.must_change_password),
    };
  }

  const staff = await db
    .prepare(`SELECT id, full_name, phone, role FROM staff WHERE id = ? AND status = 'active' AND (password_changed_at IS NULL OR password_changed_at <= ?)`)
    .bind(sub, limit)
    .first<{ id: number; full_name: string; phone: string; role: StaffRole }>();
  if (!staff) return null;
  // Chủ trọ and Ban Quản Lý Trọ alike see only the houses in staff_houses: each Chủ trọ is an independent landlord.
  // The Developer sells the service and can open every house (the directory lists them whatever store holds the data).
  const houses = staff.role === 'developer'
    ? await db.prepare(`SELECT house_id FROM house_directory`).all<{ house_id: string }>()
    : await db.prepare(`SELECT house_id FROM staff_houses WHERE staff_id = ?`).bind(staff.id).all<{ house_id: string }>();
  return { kind, id: staff.id, name: staff.full_name, phone: staff.phone, role: staff.role, houseIds: houses.results.map((h) => h.house_id) };
}

/** What a resident with a temporary password can still call: the password change and the reads the forced screen needs. */
export function allowedBeforePasswordChange(method: string, path: string): boolean {
  if (path === '/api/auth/change-password') return true;
  if (method !== 'GET') return false;
  return path === '/api/me' || path === '/api/me/avatar' || path === '/api/tenant/session' || /^\/api\/houses\/[^/]+\/contact$/.test(path);
}

export async function requireAuth(c: Context<App>, next: Next) {
  const token = c.req.header('Authorization')?.replace(/^Bearer\s+/i, '') ?? '';
  const payload = token ? await verifyToken(token, c.env.JWT_SECRET) : null;
  const viewer = payload && (await loadViewer(c.env, payload.sub, payload.kind, payload.iat, payload.tid));
  if (!viewer) return fail(c, 401, 'AUTH_SESSION_EXPIRED', 'Phiên đăng nhập đã hết hạn. Vui lòng đăng nhập lại.');
  // A Developer session counts only once the 6-digit code was checked (sessions from before two-step login end here).
  if (isDeveloper(viewer) && totpConfigured(c.env) && payload.mfa !== 1) {
    return fail(c, 401, 'AUTH_MFA_REQUIRED', 'Vui lòng đăng nhập lại và nhập mã xác thực 6 số.');
  }
  // A resident signed in with a temporary password (staff reset it) may only read who they are and set a new password.
  if (viewer.kind === 'resident' && viewer.mustChangePassword && !allowedBeforePasswordChange(c.req.method, new URL(c.req.url).pathname)) {
    return fail(c, 403, 'PASSWORD_CHANGE_REQUIRED', 'Vui lòng đặt mật khẩu mới trước khi tiếp tục.');
  }
  c.set('viewer', viewer);
  await next();
}

type Account =
  | { kind: 'staff'; id: number; password_hash: string; status: string; role: StaffRole; phone: string }
  | { kind: 'resident'; id: number; password_hash: string; status: string; house_id: string; ownerId: number };

/** The account a phone belongs to: staff first, then the resident in their landlord's store. */
async function accountByPhone(env: App['Bindings'], phone: string): Promise<Account | null> {
  const staff = await env.DB.prepare(`SELECT id, password_hash, status, role, phone FROM staff WHERE phone = ?`)
    .bind(phone)
    .first<{ id: number; password_hash: string; status: string; role: StaffRole; phone: string }>();
  if (staff) return { kind: 'staff', ...staff };
  const route = await residentRoute(env.DB, { phone });
  if (!route) return null;
  const resident = await (await tenantOfOwner(env, route.owner_id))
    .prepare(`SELECT id, password_hash, status, house_id FROM residents WHERE phone = ? AND deleted_at IS NULL`)
    .bind(phone)
    .first<{ id: number; password_hash: string; status: string; house_id: string }>();
  return resident ? { kind: 'resident', ...resident, ownerId: route.owner_id } : null;
}

/**
 * Status rules, audit and token shared by the password login and the Zalo login. The caller has
 * already proven who the phone belongs to; this decides whether that account may sign in now.
 */
async function signIn(c: Context<App>, account: Account, extra: Record<string, unknown> = {}, auditTarget: string | null = null) {
  if (account.kind === 'staff' && account.status !== 'active') return fail(c, 403, 'AUTH_REJECTED', 'Tài khoản quản lý đã bị khoá.');
  if (account.kind === 'resident' && account.status === 'pending')
    return fail(c, 403, 'AUTH_PENDING_APPROVAL', 'Tài khoản đang chờ quản lý duyệt.');
  if (account.kind === 'resident' && account.status !== 'approved')
    return fail(c, 403, 'AUTH_REJECTED', 'Tài khoản không còn hoạt động. Vui lòng liên hệ quản lý.');

  const ownerId = account.kind === 'resident' ? account.ownerId : undefined;
  const viewer = await loadViewer(c.env, account.id, account.kind, Infinity, ownerId);
  if (!viewer) return fail(c, 403, 'AUTH_REJECTED', 'Tài khoản không còn hoạt động. Vui lòng liên hệ quản lý.');

  // Developer: the password (or Zalo) is only step one. No session yet, only a 5-minute challenge for the
  // 6-digit code; an account without two-step login set up must set it up now (no skip).
  if (account.kind === 'staff' && needsMfa(c, account)) {
    const enabled = await c.env.DB.prepare(`SELECT 1 FROM staff_totp WHERE staff_id = ? AND secret_enc IS NOT NULL`).bind(account.id).first();
    await audit(c, actorOf(viewer), 'login_password_ok', null, auditTarget);
    return c.json({ success: true, mfa: enabled ? 'verify' : 'setup', challenge: await signChallenge(account.id, account.phone, c.env.JWT_SECRET) });
  }

  await audit(c, actorOf(viewer), 'login', account.kind === 'resident' ? account.house_id : null, auditTarget);
  // Without TOTP_ENC_KEY the Developer signs in as before, with a warning (no self-lockout when deployed out of order).
  const warn = isDeveloper(viewer) ? { mfaUnavailable: true } : {};
  // A resident signing in with the temporary password staff gave them must choose a new one first.
  const mustChange = viewer.kind === 'resident' && viewer.mustChangePassword ? { mustChangePassword: true } : {};
  return c.json({ success: true, token: await signToken(account.id, account.kind, c.env.JWT_SECRET, ownerId), viewer, ...warn, ...mustChange, ...extra });
}

const needsMfa = (c: Context<App>, account: Account) => account.kind === 'staff' && account.role === 'developer' && totpConfigured(c.env);

const MFA_WRONG = 'Mã xác thực không đúng.';

/** 429 for too many wrong codes: same counters as wrong passwords. */
function mfaLocked(c: Context<App>, lockedUntil: number) {
  c.header('Retry-After', String(Math.max(1, lockedUntil - Math.floor(Date.now() / 1000))));
  return fail(c, 429, 'AUTH_LOCKED', lockedMessage(lockedUntil).replace('Sai mật khẩu', 'Sai mã'));
}

/** The Developer a challenge names, still active. Answers the error response instead when it is not usable. */
async function challengeAccount(c: Context<App>, challenge: unknown) {
  const payload = typeof challenge === 'string' ? await verifyChallenge(challenge, c.env.JWT_SECRET) : null;
  if (!payload || !totpConfigured(c.env)) return { error: fail(c, 401, 'AUTH_MFA_EXPIRED', 'Phiên xác thực đã hết hạn. Vui lòng đăng nhập lại.') } as const;
  const staff = await c.env.DB.prepare(`SELECT id, phone, full_name, role, status FROM staff WHERE id = ?`)
    .bind(payload.sub)
    .first<{ id: number; phone: string; full_name: string; role: StaffRole; status: string }>();
  if (!staff || staff.status !== 'active' || staff.role !== 'developer' || staff.phone !== payload.phone) {
    return { error: fail(c, 401, 'AUTH_MFA_EXPIRED', 'Phiên xác thực đã hết hạn. Vui lòng đăng nhập lại.') } as const;
  }
  const ip = c.req.header('CF-Connecting-IP') ?? null;
  const status = await loginStatus(c.env.DB, staff.phone, ip);
  if (status.lockedUntil !== null) return { error: mfaLocked(c, status.lockedUntil) } as const;
  return { staff, ip } as const;
}

/** A wrong code counts like a wrong password (lock after 6 for this phone and address). */
async function mfaFailure(c: Context<App>, staff: { id: number; phone: string }, ip: string | null) {
  await audit(c, `staff:${staff.id}`, 'mfa_failed');
  const failed = await loginFailure(c.env.DB, staff.phone, ip);
  if (failed.phoneLocked || failed.ipLocked) {
    await audit(c, 'anonymous', 'login_locked', null, failed.phoneLocked ? staff.phone : `ip:${ipKey(ip)}`);
    return mfaLocked(c, Math.floor(Date.now() / 1000) + LOGIN_LIMITS.lockSec);
  }
  return fail(c, 401, 'AUTH_MFA_INVALID', `${MFA_WRONG} Bạn còn ${failed.attemptsLeft} lần.`);
}

/** The session after a correct code: clears this phone's failures and signs a Developer token marked mfa. */
async function mfaSession(c: Context<App>, staff: { id: number; phone: string }, ip: string | null, how: string, extra: Record<string, unknown> = {}) {
  await loginSuccess(c.env.DB, staff.phone, ip);
  const viewer = await loadViewer(c.env, staff.id, 'staff');
  if (!viewer) return fail(c, 403, 'AUTH_REJECTED', 'Tài khoản quản lý đã bị khoá.');
  await audit(c, actorOf(viewer), 'login', null, how);
  return c.json({ success: true, token: await signToken(staff.id, 'staff', c.env.JWT_SECRET, undefined, true), viewer, ...extra });
}

async function storeRecoveryCodes(c: Context<App>, staffId: number): Promise<string[]> {
  const codes = newRecoveryCodes();
  const hashes = await Promise.all(codes.map((code) => hashRecovery(c.env, staffId, code)));
  await c.env.DB.batch([
    c.env.DB.prepare(`DELETE FROM staff_recovery_codes WHERE staff_id = ?`).bind(staffId),
    ...hashes.map((h) => c.env.DB.prepare(`INSERT INTO staff_recovery_codes (staff_id, code_hash) VALUES (?, ?)`).bind(staffId, h)),
  ]);
  return codes;
}

/** 429 for a locked phone or IP; the same body whatever the phone is. */
function locked(c: Context<App>, lockedUntil: number) {
  c.header('Retry-After', String(Math.max(1, lockedUntil - Math.floor(Date.now() / 1000))));
  return fail(c, 429, 'AUTH_LOCKED', lockedMessage(lockedUntil));
}

export function registerAuth(app: Hono<App>) {
  app.post('/api/auth/login', async (c) => {
    const body = await c.req.json<{ phone?: string; password?: string }>().catch(() => ({}) as { phone?: string; password?: string });
    const phone = normalizePhone(body.phone ?? '');
    const password = String(body.password ?? '');
    if (phone.length < 10 || phone.length > 20 || !password) return fail(c, 400, 'AUTH_INVALID_CREDENTIALS', 'Số điện thoại hoặc mật khẩu không chính xác.');

    // The lock is checked before anything else and applies to any phone, registered or not, so the
    // answer for an unknown number is the same as for a real one (no account enumeration).
    const ip = c.req.header('CF-Connecting-IP') ?? null;
    const status = await loginStatus(c.env.DB, phone, ip);
    if (status.lockedUntil !== null) return locked(c, status.lockedUntil);

    const account = await accountByPhone(c.env, phone);
    if (!account || !(await verifyPassword(password, account.password_hash))) {
      await audit(c, 'anonymous', 'login_failed', null, phone);
      const failed = await loginFailure(c.env.DB, phone, ip);
      if (failed.phoneLocked || failed.ipLocked) {
        if (failed.phoneLocked) await audit(c, 'anonymous', 'login_locked', null, phone);
        if (failed.ipLocked) await audit(c, 'anonymous', 'login_locked', null, `ip:${ipKey(ip)}`);
        return locked(c, Math.floor(Date.now() / 1000) + LOGIN_LIMITS.lockSec);
      }
      return fail(c, 401, 'AUTH_INVALID_CREDENTIALS', `Số điện thoại hoặc mật khẩu không chính xác. Bạn còn ${failed.attemptsLeft} lần.`);
    }
    // A Developer's failures are cleared only after the 6-digit code: re-entering the password must not
    // reset the counter that limits code guesses.
    if (status.phoneRow && !needsMfa(c, account)) await loginSuccess(c.env.DB, phone, ip); // only when there is something to reset
    return signIn(c, account);
  });

  /**
   * Mini App login: Zalo vouches for the phone number (no password), then the same rules as the
   * password login apply. Public, like /api/auth/login.
   */
  app.post('/api/auth/zalo', async (c) => {
    const body = await c.req.json<{ accessToken?: string; phoneToken?: string }>().catch(() => ({}) as { accessToken?: string; phoneToken?: string });
    const accessToken = String(body.accessToken ?? '');
    const phoneToken = String(body.phoneToken ?? '');
    if (!accessToken || !phoneToken) return fail(c, 400, 'AUTH_INVALID_CREDENTIALS', 'Thiếu accessToken hoặc phoneToken từ Zalo.');

    let zalo: Awaited<ReturnType<typeof zaloPhone>>;
    try {
      zalo = await zaloPhone(c.env, accessToken, phoneToken);
    } catch (e) {
      if (e instanceof ZaloError) return fail(c, e.status, e.code, e.message);
      throw e;
    }
    const account = await accountByPhone(c.env, zalo.phone);
    if (!account) {
      return fail(c, 404, 'AUTH_TENANT_NOT_MAPPED', `Số điện thoại Zalo ${zalo.phone} chưa được đăng ký với phòng nào. Vui lòng liên hệ Chủ trọ để cập nhật SĐT.`);
    }
    return signIn(c, account, { zalo: { id: zalo.zaloId, name: zalo.name, avatar: zalo.avatar } }, 'zalo');
  });

  // -------------------------------------------------------------------------
  // Developer two-step login (TOTP). Every route needs the challenge from /api/auth/login.
  // -------------------------------------------------------------------------
  /** First time: a new secret, shown as QR (otpauth URL) and as text, kept pending until a code confirms it. */
  app.post('/api/auth/mfa/setup', async (c) => {
    const body = await c.req.json<{ challenge?: string }>().catch(() => ({}) as { challenge?: string });
    const who = await challengeAccount(c, body.challenge);
    if ('error' in who) return who.error;
    const { staff } = who;
    const enabled = await c.env.DB.prepare(`SELECT 1 FROM staff_totp WHERE staff_id = ? AND secret_enc IS NOT NULL`).bind(staff.id).first();
    if (enabled) return fail(c, 409, 'MFA_ALREADY_ENABLED', 'Tài khoản đã bật xác thực 2 bước.');
    const secret = newSecret();
    const now = Math.floor(Date.now() / 1000);
    await c.env.DB.prepare(
      `INSERT INTO staff_totp (staff_id, pending_enc, updated_at) VALUES (?1, ?2, ?3)
       ON CONFLICT (staff_id) DO UPDATE SET pending_enc = ?2, updated_at = ?3`
    )
      .bind(staff.id, await encryptSecret(c.env, secret, staff.id), now)
      .run();
    const b32 = base32Encode(secret);
    return c.json({ success: true, secret: b32, otpauthUrl: otpauthUrl(b32, staff.phone) });
  });

  /** Confirms the pending secret with a 6-digit code: two-step login is on, recovery codes shown once, session issued. */
  app.post('/api/auth/mfa/enable', async (c) => {
    const body = await c.req.json<{ challenge?: string; code?: string }>().catch(() => ({}) as { challenge?: string; code?: string });
    const who = await challengeAccount(c, body.challenge);
    if ('error' in who) return who.error;
    const { staff, ip } = who;
    const row = await c.env.DB.prepare(`SELECT pending_enc, secret_enc FROM staff_totp WHERE staff_id = ?`)
      .bind(staff.id)
      .first<{ pending_enc: string | null; secret_enc: string | null }>();
    if (row?.secret_enc) return fail(c, 409, 'MFA_ALREADY_ENABLED', 'Tài khoản đã bật xác thực 2 bước.');
    const secret = row?.pending_enc ? await decryptSecret(c.env, row.pending_enc, staff.id) : null;
    if (!secret) return fail(c, 400, 'MFA_SETUP_MISSING', 'Chưa tạo mã QR. Vui lòng đăng nhập lại.');
    const step = await matchStep(secret, String(body.code ?? '').trim(), null);
    if (step === null) return mfaFailure(c, staff, ip);
    const enabledNow = await c.env.DB.prepare(
      `UPDATE staff_totp SET secret_enc = pending_enc, pending_enc = NULL, enabled_at = ?2, last_step = ?3, updated_at = ?2
        WHERE staff_id = ?1 AND secret_enc IS NULL AND pending_enc = ?4`
    )
      .bind(staff.id, Math.floor(Date.now() / 1000), step, row!.pending_enc)
      .run();
    if ((enabledNow.meta.changes ?? 0) !== 1) return fail(c, 409, 'MFA_ALREADY_ENABLED', 'Tài khoản đã bật xác thực 2 bước.');
    const recoveryCodes = await storeRecoveryCodes(c, staff.id);
    await audit(c, `staff:${staff.id}`, 'mfa_enabled');
    return mfaSession(c, staff, ip, 'mfa_setup', { recoveryCodes });
  });

  /** Every later login: the 6-digit code (each code once), or one recovery code (spent at once). */
  app.post('/api/auth/mfa/verify', async (c) => {
    const body = await c.req.json<{ challenge?: string; code?: string; recoveryCode?: string }>().catch(() => ({}) as Record<string, string>);
    const who = await challengeAccount(c, body.challenge);
    if ('error' in who) return who.error;
    const { staff, ip } = who;
    const row = await c.env.DB.prepare(`SELECT secret_enc, last_step FROM staff_totp WHERE staff_id = ? AND secret_enc IS NOT NULL`)
      .bind(staff.id)
      .first<{ secret_enc: string; last_step: number | null }>();
    if (!row) return fail(c, 409, 'MFA_NOT_ENABLED', 'Tài khoản chưa bật xác thực 2 bước. Vui lòng đăng nhập lại.');

    const recovery = String(body.recoveryCode ?? '').trim();
    if (recovery) {
      const spent = await c.env.DB.prepare(`UPDATE staff_recovery_codes SET used_at = ? WHERE staff_id = ? AND code_hash = ? AND used_at IS NULL`)
        .bind(Math.floor(Date.now() / 1000), staff.id, await hashRecovery(c.env, staff.id, recovery))
        .run();
      if ((spent.meta.changes ?? 0) !== 1) return mfaFailure(c, staff, ip);
      const left = await c.env.DB.prepare(`SELECT COUNT(*) AS n FROM staff_recovery_codes WHERE staff_id = ? AND used_at IS NULL`).bind(staff.id).first<{ n: number }>();
      return mfaSession(c, staff, ip, 'mfa_recovery', { recoveryCodesLeft: left?.n ?? 0 });
    }

    const secret = await decryptSecret(c.env, row.secret_enc, staff.id);
    if (!secret) return fail(c, 503, 'MFA_KEY_MISMATCH', 'Không đọc được khoá xác thực. Vui lòng liên hệ Developer khác để đặt lại.');
    const step = await matchStep(secret, String(body.code ?? '').trim(), row.last_step);
    if (step === null) return mfaFailure(c, staff, ip);
    // Claim the step atomically: two requests racing with the same code, only one gets a session.
    const claimed = await c.env.DB.prepare(`UPDATE staff_totp SET last_step = ?2, updated_at = ?3 WHERE staff_id = ?1 AND (last_step IS NULL OR last_step < ?2)`)
      .bind(staff.id, step, Math.floor(Date.now() / 1000))
      .run();
    if ((claimed.meta.changes ?? 0) !== 1) return mfaFailure(c, staff, ip);
    return mfaSession(c, staff, ip, 'mfa');
  });

  // Developer: who has two-step login on, and resetting it for ANOTHER Developer (lost phone). Not for oneself.
  app.use('/api/dev/mfa', requireAuth, developerOnly);
  app.use('/api/dev/mfa/*', requireAuth, developerOnly);
  app.get('/api/dev/mfa', async (c) => {
    const { results } = await c.env.DB.prepare(
      `SELECT s.id, s.full_name AS name, s.phone,
              (t.secret_enc IS NOT NULL) AS enabled,
              (SELECT COUNT(*) FROM staff_recovery_codes r WHERE r.staff_id = s.id AND r.used_at IS NULL) AS recovery_left
         FROM staff s LEFT JOIN staff_totp t ON t.staff_id = s.id
        WHERE s.role = 'developer' ORDER BY s.id`
    ).all<{ id: number; name: string; phone: string; enabled: number; recovery_left: number }>();
    return c.json({
      success: true,
      configured: totpConfigured(c.env),
      me: c.get('viewer').id,
      developers: results.map((r) => ({ id: r.id, name: r.name, phone: r.phone, enabled: Boolean(r.enabled), recoveryLeft: r.recovery_left })),
    });
  });
  app.post('/api/dev/mfa/reset', async (c) => {
    const viewer = c.get('viewer');
    const body = await c.req.json<{ staffId?: number }>().catch(() => ({}) as { staffId?: number });
    const id = Number(body.staffId);
    if (!Number.isInteger(id) || id <= 0) return fail(c, 400, 'STAFF_INVALID', 'Không tìm thấy tài khoản.');
    if (id === viewer.id) return fail(c, 403, 'MFA_RESET_SELF', 'Không thể tự đặt lại xác thực 2 bước. Hãy nhờ một Developer khác.');
    const target = await c.env.DB.prepare(`SELECT role FROM staff WHERE id = ?`).bind(id).first<{ role: StaffRole }>();
    if (!target || target.role !== 'developer') return fail(c, 404, 'STAFF_INVALID', 'Không tìm thấy tài khoản Developer.');
    await c.env.DB.batch([
      c.env.DB.prepare(`DELETE FROM staff_recovery_codes WHERE staff_id = ?`).bind(id),
      c.env.DB.prepare(`DELETE FROM staff_totp WHERE staff_id = ?`).bind(id),
    ]);
    await audit(c, actorOf(viewer), 'mfa_reset', null, `staff:${id}`);
    return c.json({ success: true });
  });

  // Developer: see the current locks and clear one (a stranger can make a phone fail from his own address only,
  // but the ceiling or a typo storm can still lock a real person; this is the way out).
  app.use('/api/dev/login-locks', requireAuth, developerOnly);
  app.use('/api/dev/login-locks/*', requireAuth, developerOnly);
  app.get('/api/dev/login-locks', async (c) => c.json({ success: true, locks: await activeLocks(c.env.DB) }));
  app.post('/api/dev/login-locks/unlock', async (c) => {
    const body = await c.req.json<{ phone?: string }>().catch(() => ({}) as { phone?: string });
    const phone = normalizePhone(body.phone ?? '');
    if (phone.length < 10 || phone.length > 20) return fail(c, 400, 'PHONE_INVALID', 'Số điện thoại không hợp lệ.');
    const removed = await unlockPhone(c.env.DB, phone);
    await audit(c, actorOf(c.get('viewer')), 'login_unlock', null, phone);
    return c.json({ success: true, cleared: removed });
  });

  app.use('/api/me', requireAuth);
  app.get('/api/me', (c) => c.json({ success: true, viewer: c.get('viewer') }));

  app.use('/api/auth/change-password', requireAuth);
  app.post('/api/auth/change-password', async (c) => {
    const viewer = c.get('viewer');
    const body = await c.req.json<{ currentPassword?: string; newPassword?: string }>().catch(() => ({}) as { currentPassword?: string; newPassword?: string });
    const current = String(body.currentPassword ?? '').trim();
    const next = String(body.newPassword ?? '').trim();
    if (next.length < 6) return fail(c, 400, 'PASSWORD_TOO_SHORT', 'Mật khẩu mới phải có ít nhất 6 ký tự');

    // Staff rows are central; a resident's row is in their landlord's store (writes there answer 503 while it is moving).
    let ownerId: number | undefined;
    let db: TenantDb = c.env.DB;
    if (viewer.kind === 'resident') {
      ownerId = (await residentRoute(c.env.DB, { id: viewer.id }))?.owner_id;
      if (ownerId === undefined) return fail(c, 401, 'AUTH_SESSION_EXPIRED', 'Phiên đăng nhập đã hết hạn. Vui lòng đăng nhập lại.');
      db = await tenantOfOwner(c.env, ownerId);
    }
    const table = viewer.kind === 'staff' ? 'staff' : 'residents';
    const row = await db.prepare(`SELECT password_hash FROM ${table} WHERE id = ?`).bind(viewer.id).first<{ password_hash: string }>();
    if (!row || !(await verifyPassword(current, row.password_hash))) {
      return fail(c, 400, 'PASSWORD_WRONG', 'Mật khẩu hiện tại không đúng.');
    }
    // The temporary password staff gave must not be kept as the "new" one.
    if (viewer.kind === 'resident' && viewer.mustChangePassword && next === current) {
      return fail(c, 400, 'PASSWORD_SAME', 'Mật khẩu mới phải khác mật khẩu tạm.');
    }
    // Every other session of this account ends; this one continues with the fresh token returned here.
    // A resident's "must change password" mark (after a staff reset) is cleared by the same write.
    const clearMark = viewer.kind === 'resident' ? ', must_change_password = 0' : '';
    await db.prepare(`UPDATE ${table} SET password_hash = ?, password_changed_at = ?${clearMark} WHERE id = ?`)
      .bind(await hashPassword(next), Math.floor(Date.now() / 1000), viewer.id)
      .run();
    await audit(c, actorOf(viewer), 'change_password', viewer.kind === 'resident' ? viewer.houseId : null);
    return c.json({ success: true, token: await signToken(viewer.id, viewer.kind, c.env.JWT_SECRET, ownerId, isDeveloper(viewer) && totpConfigured(c.env)) });
  });
}
