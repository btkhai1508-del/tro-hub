import { env } from 'cloudflare:test';
import { beforeEach, describe, expect, it } from 'vitest';
import type { Env } from '../src/app.ts';
import { api, BACKENDS, login, PHONES, seedWorld } from './helpers.ts';
import { isTaxCode } from '../src/houseLegal.ts';

const e = env as unknown as Env;
void e;
const send = (method: string, body: unknown): RequestInit => ({ method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });

const LEGAL = {
  business_name: 'Hộ kinh doanh Nhà trọ Phong Lan', tax_code: '8123456789-001', reg_cert_no: '41A8001234', reg_cert_date: '2025-08-12',
  reg_cert_place: 'UBND phường Linh Xuân', business_line: 'Cho thuê nhà trọ', security_cert_no: 'ANTT-07', security_cert_date: '2025-09-01',
  fire_doc_no: 'PCCC-55', fire_doc_date: '2025-10-05', legal_note: 'Đã nộp hồ sơ bổ sung',
};

describe('mã số thuế', () => {
  it('nhận 10 số, 10 số kèm -XXX, hoặc 12 số', () => {
    expect(isTaxCode('8123456789')).toBe(true);
    expect(isTaxCode('8123456789-001')).toBe(true);
    expect(isTaxCode('079123456789')).toBe(true);
    expect(isTaxCode('12345')).toBe(false);
    expect(isTaxCode('81234567890')).toBe(false);
  });
});

describe.each(BACKENDS)('thông tin pháp lý của căn (%s)', (backend) => {
  let dev: string;
  let owner: string;
  beforeEach(async () => {
    await seedWorld(backend);
    dev = await login(PHONES.developer);
    owner = await login(PHONES.owner);
  });

  it('Developer lưu và đọc lại đủ các trường', async () => {
    expect((await api('/api/dev/houses/LVC', send('PATCH', LEGAL), dev)).status).toBe(200);
    const got = (await (await api('/api/dev/houses/LVC', {}, dev)).json()) as { house: Record<string, string> };
    expect(got.house).toMatchObject(LEGAL);
  });

  it('sửa riêng một trường không xoá các trường khác', async () => {
    await api('/api/dev/houses/LVC', send('PATCH', LEGAL), dev);
    expect((await api('/api/dev/houses/LVC', send('PATCH', { fire_doc_no: 'PCCC-99' }), dev)).status).toBe(200);
    const got = (await (await api('/api/dev/houses/LVC', {}, dev)).json()) as { house: Record<string, string> };
    expect(got.house).toMatchObject({ ...LEGAL, fire_doc_no: 'PCCC-99' });
  });

  it('mã số thuế và ngày sai bị từ chối bằng errorCode', async () => {
    const bad = await api('/api/dev/houses/LVC', send('PATCH', { tax_code: '123' }), dev);
    expect(bad.status).toBe(400);
    expect(await bad.json()).toMatchObject({ success: false, errorCode: 'TAX_CODE_INVALID' });
    const badDate = await api('/api/dev/houses/LVC', send('PATCH', { reg_cert_date: '12/08/2025' }), dev);
    expect(await badDate.json()).toMatchObject({ errorCode: 'DATE_INVALID' });
  });

  it('chỉ Developer được sửa; Chủ trọ thấy tên hộ và mã số thuế trong danh sách căn', async () => {
    expect((await api('/api/dev/houses/LVC', send('PATCH', LEGAL), owner)).status).toBeGreaterThanOrEqual(400);
    await api('/api/dev/houses/LVC', send('PATCH', LEGAL), dev);
    const list = (await (await api('/api/houses', {}, owner)).json()) as { houses: Record<string, string>[] };
    const lvc = list.houses.find((h) => h.id === 'LVC')!;
    expect(lvc).toMatchObject({ business_name: LEGAL.business_name, tax_code: LEGAL.tax_code });
    expect(JSON.stringify(list)).not.toContain('security_cert_no');
  });

  it('Developer nhập thông tin pháp lý ngay khi tạo căn', async () => {
    const res = await api('/api/dev/landlords/1/houses', send('POST', {
      name: 'Nhà Mới', abbreviation: 'Nha Moi', address_detail: '1 A', ward: 'W', province: 'P', floors: 1, price: 0,
      rooms: [{ name: '101', floor: 1, capacity: 2 }], modules: [], rates: {}, tax_code: '8123456789', business_name: 'HKD Mới',
    }), dev);
    expect(res.status).toBe(200);
    const got = (await (await api('/api/dev/houses/NHA_MOI', {}, dev)).json()) as { house: Record<string, string> };
    expect(got.house).toMatchObject({ tax_code: '8123456789', business_name: 'HKD Mới', reg_cert_no: null });
  });
});
