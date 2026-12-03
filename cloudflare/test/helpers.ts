/**
 * Shared test world for both storage backends. `seedWorld('d1')` puts the 9 business tables of
 * landlords #1 and #4 in the shared D1; `seedWorld('do')` puts them in each landlord's own store
 * (owner:1, owner:4) and leaves them out of D1. Central tables (staff, directory, index) always
 * live in D1. Every account's password is "1". Safe to call in beforeEach: it clears first.
 */
import { env, SELF } from 'cloudflare:test';
import { expect } from 'vitest';
import type { Env } from '../src/app.ts';
import { setHouseCounts, setStorage, reserveResident, upsertHouseDir } from '../src/central/directory.ts';
import { hashPassword } from '../src/password.ts';
import { tenantOfOwner, tenantStub } from '../src/tenant/route.ts';
import { base32Decode, hotp, stepAt } from '../src/totp.ts';

export const BACKENDS = ['d1', 'do'] as const;
export type BackendName = (typeof BACKENDS)[number];

export const PHONES = {
  developer: '0918338863',
  owner: '0902371800',
  otherOwner: '0911111111',
  manager: '0900000001',
  residentTk: '0900000101',
  residentLvc: '0900000201',
};

const e = env as unknown as Env;
const BASE = 'https://tro-hub.test';
const OWNERS = [1, 4];
const MONTH = '2026-11';

const HOUSES = [
  { id: 'TRUNG_KIM', name: 'NHÀ TRỌ TRUNG KIM', abbr: 'NTTK', addr: '116/32 Đường 17', owner: 1, payNo: 1, phone: PHONES.owner },
  { id: 'LVC', name: 'NHÀ TRỌ 109/6', abbr: 'NT1096', addr: '109/6 Lê Văn Chí', owner: 1, payNo: 2, phone: PHONES.owner },
  { id: 'NTTD', name: 'NHÀ TRỌ NTTD', abbr: 'NTTD', addr: '1 Nguyễn Thị Tần', owner: 4, payNo: 3, phone: PHONES.otherOwner },
];
// [id, house, name, price]
const ROOMS: [number, string, string, number][] = [
  [1, 'TRUNG_KIM', '101', 3000000],
  [3, 'LVC', '101', 3500000],
  [5, 'NTTD', '101', 2500000],
  [6, 'NTTD', '102', 2500000],
];
// [house, room id, name, phone]
const RESIDENTS: [string, number, string, string][] = [
  ['TRUNG_KIM', 1, 'Cư dân Trung Kim', PHONES.residentTk],
  ['LVC', 3, 'Cư dân LVC', PHONES.residentLvc],
];

// [name, price, per, max_qty, sheet_col, sort]
const SERVICES: [string, number, string, number | null, string, number][] = [
  ['Rác', 30000, 'room', null, 'K', 1],
  ['Internet', 40000, 'person', 2, 'L', 2],
  ['Xe máy', 50000, 'vehicle', null, 'M', 3],
];

const BUSINESS_TABLES = ['registration_links', 'admin_alert_reads', 'admin_alerts', 'invoice_lines', 'room_service_optouts', 'house_fee_services', 'house_fee_months', 'house_services', 'notifications', 'payment_gates', 'payments', 'meter_readings', 'invoices', 'residents', 'rooms', 'house_rates', 'houses'];

export async function seedWorld(backend: BackendName): Promise<void> {
  const DB = e.DB;
  const pw = await hashPassword('1');
  resetDevMfa();

  // Clear: business tables in D1, both landlords' stores, then the central tables.
  await DB.batch([
    DB.prepare(`DELETE FROM staff_houses`),
    DB.prepare(`DELETE FROM staff_recovery_codes`),
    DB.prepare(`DELETE FROM staff_totp`),
    ...BUSINESS_TABLES.map((t) => DB.prepare(`DELETE FROM ${t}`)),
    DB.prepare(`DELETE FROM staff`),
    DB.prepare(`DELETE FROM sheet_export_queue`),
    DB.prepare(`DELETE FROM login_attempts`),
    DB.prepare(`DELETE FROM settings WHERE key IN ('month_started', 'month_prepared')`),
    DB.prepare(`DELETE FROM house_directory`),
    DB.prepare(`DELETE FROM resident_index`),
    DB.prepare(`DELETE FROM sqlite_sequence WHERE name = 'resident_index'`),
    DB.prepare(`DELETE FROM tenant_storage`),
  ]);
  for (const id of OWNERS) await tenantStub(e, id).reset();

  await DB.batch([
    DB.prepare(`INSERT INTO staff (id, full_name, phone, password_hash, role) VALUES
      (1, 'Chủ trọ', ?1, ?5, 'owner'),
      (2, 'Quản lý Trung Kim', ?2, ?5, 'manager'),
      (3, 'Developer', ?3, ?5, 'developer'),
      (4, 'Chủ trọ khác', ?4, ?5, 'owner')`).bind(PHONES.owner, PHONES.manager, PHONES.developer, PHONES.otherOwner, pw),
  ]);

  await setStorage(DB, 1, backend);
  await setStorage(DB, 4, backend);
  for (const h of HOUSES) {
    await upsertHouseDir(DB, { house_id: h.id, owner_id: h.owner, name: h.name, status: 'active', delete_after: null, pay_no: h.payNo, modules: null });
  }

  // Reserve resident ids centrally first, then write the rows with those exact ids.
  const ids: number[] = [];
  for (const [house, , , phone] of RESIDENTS) ids.push(await reserveResident(DB, { phone, ownerId: 1, houseId: house }));

  for (const owner of OWNERS) {
    const db = await tenantOfOwner(e, owner);
    const houses = HOUSES.filter((h) => h.owner === owner);
    const rooms = ROOMS.filter((r) => houses.some((h) => h.id === r[1]));
    const residents = RESIDENTS.map((r, i) => ({ r, id: ids[i] })).filter(({ r }) => houses.some((h) => h.id === r[0]));
    const stmts = [
      ...houses.map((h) =>
        db
          .prepare(
            `INSERT INTO houses (id, name, abbreviation, address_detail, ward, province, landlord_name, landlord_phone, owner_id, pay_no)
             VALUES (?, ?, ?, ?, 'Linh Xuân', 'TP. Hồ Chí Minh', 'Chủ trọ', ?, ?, ?)`
          )
          .bind(h.id, h.name, h.abbr, h.addr, h.phone, h.owner, h.payNo)
      ),
      ...rooms.map(([id, house, name, price]) =>
        db.prepare(`INSERT INTO rooms (id, house_id, name, price) VALUES (?, ?, ?, ?)`).bind(id, house, name, price)
      ),
      // Service fees of the two houses that have them in production (same rows as migration 0022).
      ...houses
        .filter((h) => h.id !== 'NTTD')
        .flatMap((h) => [
          db.prepare(`UPDATE houses SET actual_electric_price = 3300 WHERE id = ?`).bind(h.id),
          ...SERVICES.map(([name, price, per, maxQty, col, sort]) =>
            db
              .prepare(`INSERT INTO house_services (house_id, name, price, per, max_qty, sheet_col, sort) VALUES (?, ?, ?, ?, ?, ?, ?)`)
              .bind(h.id, name, price, per, maxQty, col, sort)
          ),
        ]),
      ...residents.map(({ r: [house, room, name, phone], id }) =>
        db
          .prepare(`INSERT INTO residents (id, house_id, room_id, full_name, phone, password_hash, status) VALUES (?, ?, ?, ?, ?, ?, 'approved')`)
          .bind(id, house, room, name, phone, pw)
      ),
      ...rooms
        .filter(([, house]) => house !== 'NTTD')
        .map(([id, house, , price]) =>
          db
            .prepare(`INSERT INTO invoices (house_id, room_id, month, room_rent, total, status, issued_at) VALUES (?, ?, ?, ?, ?, 'unpaid', '2026-11-01 00:00:00')`)
            .bind(house, id, MONTH, price, price)
        ),
    ];
    await db.batch(stmts);
  }

  await DB.prepare(`INSERT INTO staff_houses (staff_id, house_id) VALUES (1, 'TRUNG_KIM'), (1, 'LVC'), (2, 'TRUNG_KIM')`).run();

  for (const h of HOUSES) {
    await setHouseCounts(DB, h.id, {
      rooms: ROOMS.filter((r) => r[1] === h.id).length,
      residents: RESIDENTS.filter((r) => r[0] === h.id).length,
    });
  }
}

/**
 * Developer two-step state of the current seed: the TOTP secret the helper set up and the recovery codes
 * it was given. A second login inside the same 30 s uses the next step (±1 allowed), then recovery codes.
 */
let devMfa: { secret: Uint8Array; lastStep: number; recovery: string[] } | null = null;
export const resetDevMfa = () => { devMfa = null; };

async function post<T>(path: string, body: unknown): Promise<{ status: number; data: T }> {
  const res = await SELF.fetch(`${BASE}${path}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  return { status: res.status, data: (await res.json()) as T };
}

/** Finishes a Developer login from its challenge: setup the first time, then a fresh code (or a recovery code). */
export async function completeMfa(mode: string, challenge: string): Promise<{ token: string; recoveryCodes?: string[] }> {
  const now = stepAt(Math.floor(Date.now() / 1000));
  if (mode === 'setup' || !devMfa) {
    const setup = await post<{ secret: string }>('/api/auth/mfa/setup', { challenge });
    expect(setup.status, 'mfa setup').toBe(200);
    const secret = base32Decode(setup.data.secret);
    const res = await post<{ token: string; recoveryCodes: string[] }>('/api/auth/mfa/enable', { challenge, code: await hotp(secret, now) });
    expect(res.status, 'mfa enable').toBe(200);
    devMfa = { secret, lastStep: now, recovery: [...res.data.recoveryCodes] };
    return res.data;
  }
  const body: Record<string, string> = { challenge };
  if (now > devMfa.lastStep) { body.code = await hotp(devMfa.secret, now); devMfa.lastStep = now; }
  else if (now + 1 > devMfa.lastStep) { body.code = await hotp(devMfa.secret, now + 1); devMfa.lastStep = now + 1; }
  else body.recoveryCode = devMfa.recovery.shift()!;
  const res = await post<{ token: string }>('/api/auth/mfa/verify', body);
  expect(res.status, 'mfa verify').toBe(200);
  return res.data;
}

export async function login(phone: string, password = '1'): Promise<string> {
  const { status, data } = await post<{ token?: string; mfa?: string; challenge?: string }>('/api/auth/login', { phone, password });
  expect(status, `login ${phone}`).toBe(200);
  if (data.mfa) return (await completeMfa(data.mfa, data.challenge!)).token;
  return data.token!;
}

export function api(path: string, init: RequestInit = {}, token?: string): Promise<Response> {
  const headers = new Headers(init.headers);
  if (token) headers.set('Authorization', `Bearer ${token}`);
  return SELF.fetch(`${BASE}${path}`, { ...init, headers });
}

/** Takes a store back to before migration 0029 (for the tests that rewind the schema version and reopen). */
export function undo0029(sql: SqlStorage): void {
  sql.exec(`DROP TABLE admin_alert_reads`);
  sql.exec(`DROP TABLE admin_alerts`);
  sql.exec(`DROP INDEX notifications_dedupe`);
  sql.exec(`ALTER TABLE notifications DROP COLUMN dedupe_key`);
  sql.exec(`ALTER TABLE invoices DROP COLUMN people`);
  sql.exec(`ALTER TABLE invoices DROP COLUMN vehicles`);
}

/** Takes a store back to before migration 0031 (legal details of the household business). */
export function undo0031(sql: SqlStorage): void {
  for (const col of ['business_name', 'tax_code', 'reg_cert_no', 'reg_cert_date', 'reg_cert_place', 'business_line', 'security_cert_no', 'security_cert_date', 'fire_doc_no', 'fire_doc_date', 'legal_note']) {
    sql.exec(`ALTER TABLE houses DROP COLUMN ${col}`);
  }
}

/** Takes a store back to before migration 0032 (resident must change password after a staff reset). */
export function undo0032(sql: SqlStorage): void {
  sql.exec(`ALTER TABLE residents DROP COLUMN must_change_password`);
}
