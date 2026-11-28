import { beforeEach, describe, expect, it } from 'vitest';
import { env } from 'cloudflare:test';
import type { Env } from '../src/app.ts';
import { AVATAR_MAX_BYTES, sniffImage } from '../src/routes/avatar.ts';
import { api, login, PHONES, seedWorld } from './helpers.ts';

const e = env as unknown as Env;
const jpeg = (size = 2000, fill = 7) => { const b = new Uint8Array(size).fill(fill); b.set([0xff, 0xd8, 0xff, 0xe0]); return b; };
const put = (token: string, body: BodyInit, type = 'image/jpeg') => api('/api/me/avatar', { method: 'PUT', headers: { 'Content-Type': type }, body }, token);
const get = (token: string, init: RequestInit = {}) => api('/api/me/avatar', init, token);

describe('ảnh đại diện trên R2', () => {
  let resident: string;
  let otherResident: string;
  let owner: string;
  beforeEach(async () => {
    await seedWorld('d1');
    const listed = await e.AVATARS!.list({ prefix: 'avatars/' });
    await Promise.all(listed.objects.map((o) => e.AVATARS!.delete(o.key)));
    [resident, otherResident, owner] = await Promise.all([login(PHONES.residentTk), login(PHONES.residentLvc), login(PHONES.owner)]);
  });

  it('cần đăng nhập', async () => {
    expect((await api('/api/me/avatar')).status).toBe(401);
    expect((await api('/api/me/avatar', { method: 'PUT', body: jpeg() })).status).toBe(401);
  });

  it('chưa có ảnh thì 404; lưu rồi đọc lại đúng ảnh ở máy khác (token khác của cùng tài khoản)', async () => {
    expect((await get(resident)).status).toBe(404);
    const img = jpeg(3000, 9);
    const saved = await put(resident, img);
    expect(saved.status, await saved.clone().text()).toBe(200);
    const secondDevice = await login(PHONES.residentTk);
    const res = await get(secondDevice);
    expect(res.status).toBe(200);
    expect(res.headers.get('Content-Type')).toBe('image/jpeg');
    expect(new Uint8Array(await res.arrayBuffer())).toEqual(img);
    expect(await e.AVATARS!.get(`avatars/resident/${PHONES.residentTk}`)).not.toBeNull();
  });

  it('mỗi tài khoản chỉ thấy ảnh của mình', async () => {
    await put(resident, jpeg(1000, 1));
    await put(owner, jpeg(1000, 2));
    expect((await get(otherResident)).status).toBe(404);
    expect(new Uint8Array(await (await get(owner)).arrayBuffer())[10]).toBe(2);
    expect(new Uint8Array(await (await get(resident)).arrayBuffer())[10]).toBe(1);
  });

  it('If-None-Match khớp thì 304, ảnh mới thì 200', async () => {
    await put(resident, jpeg(1000, 1));
    const first = await get(resident);
    const etag = first.headers.get('ETag')!;
    await first.arrayBuffer();
    expect(etag).toBeTruthy();
    expect((await get(resident, { headers: { 'If-None-Match': etag } })).status).toBe(304);
    await put(resident, jpeg(1000, 5));
    const changed = await get(resident, { headers: { 'If-None-Match': etag } });
    expect(changed.status).toBe(200);
    expect(changed.headers.get('ETag')).not.toBe(etag);
    await changed.arrayBuffer();
  });

  it('từ chối tệp không phải ảnh, rỗng hoặc quá 300 KB', async () => {
    expect((await put(resident, new TextEncoder().encode('<svg onload=alert(1)>'), 'image/jpeg')).status).toBe(400);
    expect((await put(resident, new Uint8Array(0))).status).toBe(400);
    const big = await put(resident, jpeg(AVATAR_MAX_BYTES + 1));
    expect(big.status).toBe(400);
    expect(((await big.json()) as { errorCode: string }).errorCode).toBe('AVATAR_TOO_LARGE');
    expect((await get(resident)).status).toBe(404);
  });

  it('xoá ảnh', async () => {
    await put(resident, jpeg());
    expect((await api('/api/me/avatar', { method: 'DELETE' }, resident)).status).toBe(200);
    expect((await get(resident)).status).toBe(404);
  });

  it('nhận biết JPEG, PNG, WebP theo byte đầu', () => {
    expect(sniffImage(jpeg(4))).toBe('image/jpeg');
    expect(sniffImage(new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))).toBe('image/png');
    expect(sniffImage(new TextEncoder().encode('RIFF\0\0\0\0WEBPVP8 '))).toBe('image/webp');
    expect(sniffImage(new TextEncoder().encode('GIF89a'))).toBeNull();
  });
});
