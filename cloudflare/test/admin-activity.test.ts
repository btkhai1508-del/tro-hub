import { env } from 'cloudflare:test';
import { beforeEach, describe, expect, it } from 'vitest';
import type { Env } from '../src/app.ts';
import { tenantOfOwner } from '../src/tenant/route.ts';
import { api, BACKENDS, login, PHONES, seedWorld } from './helpers.ts';

const e = env as unknown as Env;

const activity = async (query: string, token: string) => {
  const res = await api(`/api/admin/activity?${query}`, {}, token);
  return { status: res.status, body: (await res.json()) as any };
};

describe.each(BACKENDS)('lịch sử hoạt động trên lịch Tổng quan (%s)', (backend) => {
  let owner: string;
  beforeEach(async () => {
    await seedWorld(backend);
    const db = await tenantOfOwner(e, 1);
    // LVC gets rooms 102 and 103; December: LVC 101 + 103 issued together, 102 alone the next day; TRUNG_KIM all at once.
    await db.batch([
      db.prepare(`INSERT INTO rooms (id, house_id, name, price) VALUES (10, 'LVC', '102', 3500000), (11, 'LVC', '103', 3500000)`),
      db.prepare(`INSERT INTO invoices (house_id, room_id, month, room_rent, total, status, issued_at) VALUES
        ('LVC', 3, '2026-12', 1, 2444900, 'unpaid', '2026-12-05 02:00:00'),
        ('LVC', 11, '2026-12', 1, 1000, 'unpaid', '2026-12-05 02:00:01'),
        ('LVC', 10, '2026-12', 1, 1000, 'unpaid', '2026-12-06 03:00:00'),
        ('TRUNG_KIM', 1, '2026-12', 1, 3000000, 'unpaid', '2026-12-05 02:00:00')`),
    ]);
    owner = await login(PHONES.owner);
  });

  it('nhóm hoá đơn theo căn và lần phát hành: tất cả phòng hay từng phòng', async () => {
    const { status, body } = await activity('month=12/2026', owner);
    expect(status).toBe(200);
    expect(body.month).toBe('12/2026');
    expect(body.days['2026-12-05'].invoices).toEqual(expect.arrayContaining([
      { houseId: 'LVC', houseName: 'NHÀ TRỌ 109/6', kind: 'rooms', rooms: ['101', '103'], count: 2, billingMonth: '2026-12' },
      { houseId: 'TRUNG_KIM', houseName: 'NHÀ TRỌ TRUNG KIM', kind: 'all', count: 1, billingMonth: '2026-12' },
    ]));
    expect(body.days['2026-12-05'].invoices).toHaveLength(2);
    expect(body.days['2026-12-06'].invoices).toEqual([
      { houseId: 'LVC', houseName: 'NHÀ TRỌ 109/6', kind: 'rooms', rooms: ['102'], count: 1, billingMonth: '2026-12' },
    ]);
    // November: the seed issued each house's only invoice on 01/11 07:00 VN.
    const nov = await activity('month=2026-11', owner);
    expect(nov.body.days['2026-11-01'].invoices.map((i: any) => [i.houseId, i.kind])).toEqual(expect.arrayContaining([['LVC', 'all'], ['TRUNG_KIM', 'all']]));
  });

  it('thanh toán nằm đúng ngày Việt Nam; một chuyển khoản chia nhiều hoá đơn là một dòng; tiền mặt cũng hiện', async () => {
    const db = await tenantOfOwner(e, 1);
    const lvcNov = (await db.prepare(`SELECT id FROM invoices WHERE room_id = 3 AND month = '2026-11'`).first<{ id: number }>())!.id;
    const lvcDec = (await db.prepare(`SELECT id FROM invoices WHERE room_id = 3 AND month = '2026-12'`).first<{ id: number }>())!.id;
    await db.batch([
      // 23:30 UTC on 05/12 = 06:30 on 06/12 in Vietnam.
      db.prepare(`INSERT INTO payments (house_id, invoice_id, amount, method, reference, paid_at, confirmed_by) VALUES
        ('LVC', ?, 2000000, 'bank', 'sepay-9', '2026-12-05 23:30:00', 'sepay'),
        ('LVC', ?, 444900, 'bank', 'sepay-9#${lvcDec}', '2026-12-05 23:30:00', 'sepay'),
        ('LVC', ?, 100000, 'bank', 'sepay-10', '2026-12-05 16:59:59', 'sepay')`).bind(lvcDec, lvcNov, lvcDec),
      db.prepare(`UPDATE invoices SET status = 'cash', paid_at = '2026-12-07 01:00:00' WHERE room_id = 1 AND month = '2026-11'`),
    ]);
    const { body } = await activity('month=12/2026', owner);
    expect(body.days['2026-12-05'].payments).toEqual([
      { houseId: 'LVC', houseName: 'NHÀ TRỌ 109/6', room: '101', amount: 100000, at: '2026-12-05T16:59:59Z', method: 'bank' },
    ]);
    expect(body.days['2026-12-06'].payments).toEqual([
      { houseId: 'LVC', houseName: 'NHÀ TRỌ 109/6', room: '101', amount: 2444900, at: '2026-12-05T23:30:00Z', method: 'bank' },
    ]);
    expect(body.days['2026-12-07'].payments).toEqual([
      { houseId: 'TRUNG_KIM', houseName: 'NHÀ TRỌ TRUNG KIM', room: '101', amount: 3000000, at: '2026-12-07T01:00:00Z', method: 'cash' },
    ]);
    // A payment on the last evening of November (VN) is not December's.
    const lastNov = await activity('month=11/2026', owner);
    expect(lastNov.body.days['2026-11-30']).toBeUndefined();
  });

  it('một căn: houseId lọc đúng căn; quản lý chỉ thấy căn của mình; căn của người khác bị 403', async () => {
    const lvcOnly = await activity('month=12/2026&houseId=LVC', owner);
    expect(lvcOnly.body.days['2026-12-05'].invoices.map((i: any) => i.houseId)).toEqual(['LVC']);

    const manager = await login(PHONES.manager);
    const mine = await activity('month=12/2026', manager);
    expect(mine.status).toBe(200);
    expect(Object.values(mine.body.days).flatMap((d: any) => d.invoices.map((i: any) => i.houseId))).toEqual(['TRUNG_KIM']);
    const denied = await activity('month=12/2026&houseId=LVC', manager);
    expect(denied.status).toBe(403);
    expect(denied.body).toMatchObject({ success: false, errorCode: 'HOUSE_FORBIDDEN' });

    const other = await login(PHONES.otherOwner);
    expect((await activity('month=12/2026&houseId=LVC', other)).status).toBe(403);
    expect((await activity('month=12/2026', other)).body.days).toEqual({});

    const resident = await login(PHONES.residentLvc);
    expect((await activity('month=12/2026', resident)).status).toBe(403);
  });

  it('tháng không có gì: days rỗng; tháng sai: 400', async () => {
    const empty = await activity('month=01/2027', owner);
    expect(empty.status).toBe(200);
    expect(empty.body).toEqual({ success: true, month: '01/2027', days: {} });
    const bad = await activity('month=13/2026', owner);
    expect(bad.status).toBe(400);
    expect(bad.body.errorCode).toBe('MONTH_INVALID');
  });
});
