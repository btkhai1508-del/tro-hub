import { env } from 'cloudflare:test';
import { beforeEach, describe, expect, it } from 'vitest';
import type { Env } from '../src/app.ts';
import { REGISTER_LINK, tokenHash } from '../src/routes/registerLinks.ts';
import { tenantOfOwner } from '../src/tenant/route.ts';
import { api, BACKENDS, login, PHONES, seedWorld } from './helpers.ts';

const e = env as unknown as Env;
const json = async (res: Response) => (await res.json()) as Record<string, any>;
const post = (path: string, body: unknown, token?: string, ip?: string) =>
  api(path, { method: 'POST', headers: { 'Content-Type': 'application/json', ...(ip ? { 'CF-Connecting-IP': ip } : {}) }, body: JSON.stringify(body) }, token);
const setSource = (v: string) =>
  e.DB.prepare(`INSERT INTO settings (key, value) VALUES ('source_of_truth', ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value`).bind(v).run();
const tokenOf = (url: string) => url.split('/#/dang-ky/')[1];
const form = (phone: string, extra: Record<string, unknown> = {}) => ({ name: 'Người mới', phone, gender: 'Nữ', password: '123456', email: '', ...extra });

describe.each(BACKENDS)('registration links on %s', (backend) => {
  let owner: string;
  beforeEach(async () => {
    await seedWorld(backend);
    await setSource('worker');
    await e.DB.prepare(`DELETE FROM login_attempts`).run();
    owner = await login(PHONES.owner);
  });

  async function create(token = owner, house = 'TRUNG_KIM', roomId = 1) {
    const res = await post(`/api/houses/${house}/register-links`, { roomId }, token);
    return { res, body: await json(res) };
  }

  it('the landlord creates a link for a room; only the hash is stored, in the landlord store', async () => {
    const { res, body } = await create();
    expect(res.status).toBe(200);
    expect(body.url).toMatch(/\/#\/dang-ky\/1\.[A-Za-z0-9_-]{43}$/);
    expect(body.expiresAt - Math.floor(Date.now() / 1000)).toBeGreaterThan(REGISTER_LINK.ttlSec - 60);
    const store = await tenantOfOwner(e, 1);
    const row = await store.prepare(`SELECT token_hash, house_id, room_id FROM registration_links WHERE id = ?`).bind(body.id).first<Record<string, unknown>>();
    expect(row).toMatchObject({ token_hash: await tokenHash(tokenOf(body.url)), house_id: 'TRUNG_KIM', room_id: 1 });
    expect(JSON.stringify(row)).not.toContain(tokenOf(body.url).split('.')[1]);
    if (backend === 'do') expect(await e.DB.prepare(`SELECT COUNT(*) AS n FROM registration_links`).first('n')).toBe(0);
    // The list shows the open link without its URL.
    const list = await json(await api('/api/houses/TRUNG_KIM/register-links', {}, owner));
    expect(list.links).toEqual([expect.objectContaining({ id: body.id, room: '101' })]);
    expect(JSON.stringify(list)).not.toContain('dang-ky');
  });

  it('the public page shows the house and room of the link; registering creates a pending resident in that room only', async () => {
    const { body } = await create(owner, 'LVC', 3);
    const t = tokenOf(body.url);
    const info = await json(await api(`/api/public/register-link/${t}`));
    expect(info).toMatchObject({ success: true, houseName: 'NHÀ TRỌ 109/6', room: '101' });
    // houseId / roomId in the body are ignored.
    const res = await post(`/api/public/register-link/${t}`, form('0900000301', { houseId: 'TRUNG_KIM', roomId: 1, roomNumber: '999' }));
    expect(res.status).toBe(200);
    expect(await json(res)).toMatchObject({ success: true, pendingApproval: true, room: '101' });
    const store = await tenantOfOwner(e, 1);
    const r = await store.prepare(`SELECT house_id, room_id, status, gender FROM residents WHERE phone = '0900000301'`).first();
    expect(r).toEqual({ house_id: 'LVC', room_id: 3, status: 'pending', gender: 'Nữ' });
    // Pending: no login yet.
    expect((await post('/api/auth/login', { phone: '0900000301', password: '123456' })).status).toBe(403);
  });

  it('a link works once: used, revoked or expired links open nothing', async () => {
    const { body } = await create();
    const t = tokenOf(body.url);
    expect((await post(`/api/public/register-link/${t}`, form('0900000302'))).status).toBe(200);
    const again = await post(`/api/public/register-link/${t}`, form('0900000303'));
    expect(again.status).toBe(410);
    expect((await api(`/api/public/register-link/${t}`)).status).toBe(410);

    const second = (await create()).body;
    expect((await api(`/api/houses/TRUNG_KIM/register-links/${second.id}`, { method: 'DELETE' }, owner)).status).toBe(200);
    expect((await api(`/api/public/register-link/${tokenOf(second.url)}`)).status).toBe(410);
    expect((await post(`/api/public/register-link/${tokenOf(second.url)}`, form('0900000304'))).status).toBe(410);

    const third = (await create()).body;
    const store = await tenantOfOwner(e, 1);
    await store.prepare(`UPDATE registration_links SET expires_at = ? WHERE id = ?`).bind(Math.floor(Date.now() / 1000) - 1, third.id).run();
    expect((await api(`/api/public/register-link/${tokenOf(third.url)}`)).status).toBe(410);
  });

  it('a phone that already has an account does not burn the link', async () => {
    const { body } = await create();
    const t = tokenOf(body.url);
    expect((await post(`/api/public/register-link/${t}`, form(PHONES.residentLvc))).status).toBe(400);
    expect((await post(`/api/public/register-link/${t}`, form('0900000305'))).status).toBe(200);
  });

  it('only the landlord or a manager of that house creates links (manager: own house only; not the Developer, not residents)', async () => {
    const manager = await login(PHONES.manager);
    expect((await create(manager, 'TRUNG_KIM', 1)).res.status).toBe(200);
    expect((await create(manager, 'LVC', 3)).res.status).toBe(403);
    expect((await create(await login(PHONES.otherOwner), 'TRUNG_KIM', 1)).res.status).toBe(403);
    expect((await create(await login(PHONES.developer), 'TRUNG_KIM', 1)).res.status).toBe(403);
    expect((await create(await login(PHONES.residentTk), 'TRUNG_KIM', 1)).res.status).toBe(403);
    // A room of another house is refused.
    expect((await create(owner, 'TRUNG_KIM', 3)).res.status).toBe(400);
    // Another house's manager cannot revoke.
    const { body } = await create(owner, 'LVC', 3);
    expect((await api(`/api/houses/LVC/register-links/${body.id}`, { method: 'DELETE' }, manager)).status).toBe(403);
  });

  it('wrong tokens are limited per IP', async () => {
    const fake = `1.${'A'.repeat(43)}`;
    for (let i = 0; i < REGISTER_LINK.maxMisses; i++) expect((await api(`/api/public/register-link/${fake}`, { headers: { 'CF-Connecting-IP': '203.0.113.9' } })).status).toBe(404);
    const { body } = await create();
    // Even a real link is refused from that address once the limit is hit; another address is fine.
    expect((await api(`/api/public/register-link/${tokenOf(body.url)}`, { headers: { 'CF-Connecting-IP': '203.0.113.9' } })).status).toBe(429);
    expect((await api(`/api/public/register-link/${tokenOf(body.url)}`, { headers: { 'CF-Connecting-IP': '203.0.113.10' } })).status).toBe(200);
    // Malformed tokens and made-up landlord ids answer the same 404 and open no store.
    expect((await api(`/api/public/register-link/999.${'A'.repeat(43)}`)).status).toBe(404);
    expect((await api(`/api/public/register-link/abc`)).status).toBe(404);
  });

  it('Sheet mode: the public link routes do not exist', async () => {
    const { body } = await create();
    await setSource('sheet');
    expect((await api(`/api/public/register-link/${tokenOf(body.url)}`)).status).toBe(404);
  });
});
