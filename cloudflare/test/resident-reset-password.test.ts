import { env } from 'cloudflare:test';
import { beforeEach, describe, expect, it } from 'vitest';
import type { Env } from '../src/app.ts';
import { temporaryPin } from '../src/password.ts';
import { tenantOfOwner } from '../src/tenant/route.ts';
import { api, BACKENDS, login, PHONES, seedWorld } from './helpers.ts';

const e = env as unknown as Env;
const json = (body: unknown, token?: string): RequestInit => ({
  method: 'POST',
  headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) },
  body: JSON.stringify(body),
});
const tick = () => new Promise((r) => setTimeout(r, 1100)); // iat and password_changed_at are whole seconds

async function residentId(phone: string): Promise<number> {
  return (await e.DB.prepare(`SELECT resident_id FROM resident_index WHERE phone = ?`).bind(phone).first<{ resident_id: number }>())!.resident_id;
}

const reset = (id: number, houseId: string, token: string) => api(`/api/admin/residents/${id}/reset-password`, json({ houseId }), token);

describe('temporaryPin', () => {
  it('is 6 digits and not always the same', () => {
    const pins = new Set(Array.from({ length: 50 }, () => temporaryPin()));
    for (const pin of pins) expect(pin).toMatch(/^\d{6}$/);
    expect(pins.size).toBeGreaterThan(40);
  });
});

describe.each(BACKENDS)('staff resets a resident password [%s]', (backend) => {
  beforeEach(() => seedWorld(backend));

  it('landlord resets their resident: temp password logs in with mustChangePassword, old password and old session end', async () => {
    const id = await residentId(PHONES.residentTk);
    const oldSession = await login(PHONES.residentTk);
    await tick();
    const owner = await login(PHONES.owner);
    const res = await reset(id, 'TRUNG_KIM', owner);
    expect(res.status).toBe(200);
    expect(res.headers.get('Cache-Control')).toBe('no-store');
    const body = (await res.json()) as { success: boolean; password: string; name: string };
    expect(body).toMatchObject({ success: true, name: 'Cư dân Trung Kim' });
    expect(body.password).toMatch(/^\d{6}$/);
    expect(JSON.stringify(body)).not.toContain('pbkdf2');

    // Old session and old password no longer work.
    expect((await api('/api/me', {}, oldSession)).status).toBe(401);
    expect((await api('/api/auth/login', json({ phone: PHONES.residentTk, password: '1' }))).status).toBe(401);

    // The temporary password signs in and says the password must be changed.
    const loginRes = await api('/api/auth/login', json({ phone: PHONES.residentTk, password: body.password }));
    expect(loginRes.status).toBe(200);
    const signed = (await loginRes.json()) as { token: string; mustChangePassword?: boolean; viewer: { mustChangePassword?: boolean } };
    expect(signed.mustChangePassword).toBe(true);
    expect(signed.viewer.mustChangePassword).toBe(true);
    const me = (await (await api('/api/me', {}, signed.token)).json()) as { viewer: { mustChangePassword?: boolean } };
    expect(me.viewer.mustChangePassword).toBe(true);

    // The audit log names the resident, never the password or its hash.
    const logRow = await e.DB.prepare(`SELECT actor, action, house_id, target FROM audit_log WHERE action = 'resident_reset_password'`).first<Record<string, string>>();
    expect(logRow).toMatchObject({ actor: 'staff:1', house_id: 'TRUNG_KIM', target: `resident:${id}` });
    const all = await e.DB.prepare(`SELECT actor, action, house_id, target FROM audit_log`).all<Record<string, string | null>>();
    const dump = JSON.stringify(all.results);
    expect(dump).not.toContain(body.password);
    expect(dump).not.toContain('pbkdf2');

    // Only the hash is stored, and the mark is set.
    const stored = await (await tenantOfOwner(e, 1)).prepare(`SELECT password_hash, must_change_password FROM residents WHERE id = ?`).bind(id).first<{ password_hash: string; must_change_password: number }>();
    expect(stored!.password_hash.startsWith('pbkdf2$')).toBe(true);
    expect(stored!.password_hash).not.toContain(body.password);
    expect(stored!.must_change_password).toBe(1);
  });

  it('changing the password clears the mark; the temporary one cannot be kept', async () => {
    const id = await residentId(PHONES.residentTk);
    const { password } = (await (await reset(id, 'TRUNG_KIM', await login(PHONES.owner))).json()) as { password: string };
    const token = ((await (await api('/api/auth/login', json({ phone: PHONES.residentTk, password }))).json()) as { token: string }).token;

    const same = await api('/api/auth/change-password', json({ currentPassword: password, newPassword: password }), token);
    expect(same.status).toBe(400);
    expect(await same.json()).toMatchObject({ success: false, errorCode: 'PASSWORD_SAME' });

    const changed = await api('/api/auth/change-password', json({ currentPassword: password, newPassword: 'moimoi1' }), token);
    expect(changed.status).toBe(200);
    const fresh = ((await changed.json()) as { token: string }).token;
    const me = (await (await api('/api/me', {}, fresh)).json()) as { viewer: { mustChangePassword?: boolean } };
    expect(me.viewer.mustChangePassword).toBe(false);
    const again = (await (await api('/api/auth/login', json({ phone: PHONES.residentTk, password: 'moimoi1' }))).json()) as { success: boolean; mustChangePassword?: boolean };
    expect(again.success).toBe(true);
    expect(again.mustChangePassword).toBeUndefined();
  });

  it('with a temporary password the API only allows the password change and who-am-I reads', async () => {
    const id = await residentId(PHONES.residentTk);
    const { password } = (await (await reset(id, 'TRUNG_KIM', await login(PHONES.owner))).json()) as { password: string };
    const token = ((await (await api('/api/auth/login', json({ phone: PHONES.residentTk, password }))).json()) as { token: string }).token;
    const auth = { headers: { Authorization: `Bearer ${token}` } };

    expect((await api('/api/me', auth)).status).toBe(200);
    expect((await api('/api/houses/TRUNG_KIM/contact', auth)).status).toBe(200);
    const blocked = await api('/api/notifications', auth);
    expect(blocked.status).toBe(403);
    expect(await blocked.json()).toMatchObject({ success: false, errorCode: 'PASSWORD_CHANGE_REQUIRED' });
    expect((await api('/api/profile/update', json({ fullName: 'X' }, token))).status).toBe(403);

    const changed = await api('/api/auth/change-password', json({ currentPassword: password, newPassword: 'moimoi1' }), token);
    expect(changed.status).toBe(200);
    const fresh = ((await changed.json()) as { token: string }).token;
    expect((await api('/api/notifications', { headers: { Authorization: `Bearer ${fresh}` } })).status).toBe(200);
  });

  it('a manager resets a resident of their own house only', async () => {
    const manager = await login(PHONES.manager); // Ban Quản Lý Trọ of TRUNG_KIM only
    const tk = await residentId(PHONES.residentTk);
    const lvc = await residentId(PHONES.residentLvc);
    expect((await reset(tk, 'TRUNG_KIM', manager)).status).toBe(200);

    const other = await reset(lvc, 'LVC', manager);
    expect(other.status).toBe(403);
    expect(await other.json()).toMatchObject({ success: false, errorCode: 'HOUSE_FORBIDDEN' });
    // The resident must belong to the house named: a house the manager has does not open another house's resident.
    const crossed = await reset(lvc, 'TRUNG_KIM', manager);
    expect(crossed.status).toBe(404);
    expect(await crossed.json()).toMatchObject({ success: false, errorCode: 'RESIDENT_NOT_FOUND' });
    // LVC resident still signs in with the old password.
    expect((await api('/api/auth/login', json({ phone: PHONES.residentLvc, password: '1' }))).status).toBe(200);
  });

  it('another landlord, a resident and a stranger cannot reset', async () => {
    const id = await residentId(PHONES.residentTk);
    const otherOwner = await reset(id, 'TRUNG_KIM', await login(PHONES.otherOwner));
    expect(otherOwner.status).toBe(403);
    const resident = await reset(id, 'TRUNG_KIM', await login(PHONES.residentLvc));
    expect(resident.status).toBe(403);
    expect(await resident.json()).toMatchObject({ success: false, errorCode: 'STAFF_ONLY' });
    expect((await api(`/api/admin/residents/${id}/reset-password`, json({ houseId: 'TRUNG_KIM' }))).status).toBe(401);
    expect((await api('/api/auth/login', json({ phone: PHONES.residentTk, password: '1' }))).status).toBe(200);
  });

  it('staff login never carries mustChangePassword', async () => {
    const res = await api('/api/auth/login', json({ phone: PHONES.owner, password: '1' }));
    const body = (await res.json()) as Record<string, unknown>;
    expect(body.success).toBe(true);
    expect(body.mustChangePassword).toBeUndefined();
  });
});
