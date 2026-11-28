/**
 * Ảnh đại diện của tài khoản đang đăng nhập, lưu trong R2 (binding AVATARS) để mọi máy cùng thấy một ảnh.
 *
 *   GET    /api/me/avatar  → ảnh (200), 304 khi If-None-Match khớp, 404 khi chưa có ảnh
 *   PUT    /api/me/avatar  → thân là ảnh JPEG/PNG/WebP (app gửi JPEG 512×512, ~40–110 KB), tối đa 300 KB
 *   DELETE /api/me/avatar  → xoá ảnh
 *
 * Mỗi tài khoản một khoá cố định: cư dân theo số điện thoại (đăng nhập bằng số này, duy nhất), nhân viên theo id.
 * Ảnh chỉ đọc được bằng token của chính tài khoản đó: không có link công khai, không cần cột mới trong D1.
 */
import type { Context, Hono } from 'hono';
import { fail, type App, type Viewer } from '../app.ts';
import { requireAuth } from './auth.ts';

export const AVATAR_MAX_BYTES = 300 * 1024;

export function avatarKey(v: Viewer): string {
  if (v.kind === 'staff') return `avatars/staff/${v.id}`;
  const digits = String(v.phone ?? '').replace(/\D/g, '');
  return digits ? `avatars/resident/${digits}` : `avatars/resident-id/${v.houseId}/${v.id}`;
}

/** The real type from the first bytes; the Content-Type header alone is not trusted. */
export function sniffImage(b: Uint8Array): 'image/jpeg' | 'image/png' | 'image/webp' | null {
  if (b.length >= 3 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return 'image/jpeg';
  if (b.length >= 8 && b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e && b[3] === 0x47 && b[4] === 0x0d && b[5] === 0x0a && b[6] === 0x1a && b[7] === 0x0a) return 'image/png';
  if (b.length >= 12 && String.fromCharCode(...b.slice(0, 4)) === 'RIFF' && String.fromCharCode(...b.slice(8, 12)) === 'WEBP') return 'image/webp';
  return null;
}

function bucketOf(c: Context<App>): R2Bucket | Response {
  return c.env.AVATARS ?? fail(c, 503, 'AVATAR_STORAGE_OFF', 'Chưa bật nơi lưu ảnh đại diện.');
}

export function registerAvatar(app: Hono<App>) {
  app.use('/api/me/avatar', requireAuth);

  app.get('/api/me/avatar', async (c) => {
    const bucket = bucketOf(c);
    if (bucket instanceof Response) return bucket;
    const key = avatarKey(c.get('viewer'));
    const etag = c.req.header('If-None-Match')?.replace(/^W\//, '').replace(/"/g, '').trim();
    const obj = await bucket.get(key, etag ? { onlyIf: { etagDoesNotMatch: etag } } : undefined);
    if (!obj) return fail(c, 404, 'AVATAR_NOT_FOUND', 'Chưa có ảnh đại diện.');
    const headers = { ETag: obj.httpEtag, 'Cache-Control': 'private, no-cache' };
    if (!('body' in obj) || !obj.body) return new Response(null, { status: 304, headers });
    return new Response(obj.body, { headers: { ...headers, 'Content-Type': obj.httpMetadata?.contentType ?? 'image/jpeg' } });
  });

  app.put('/api/me/avatar', async (c) => {
    const bucket = bucketOf(c);
    if (bucket instanceof Response) return bucket;
    const declared = Number(c.req.header('Content-Length') ?? 0);
    if (declared > AVATAR_MAX_BYTES) return fail(c, 400, 'AVATAR_TOO_LARGE', 'Ảnh quá lớn (tối đa 300 KB).');
    const bytes = new Uint8Array(await c.req.arrayBuffer());
    if (bytes.byteLength === 0) return fail(c, 400, 'AVATAR_EMPTY', 'Chưa có ảnh.');
    if (bytes.byteLength > AVATAR_MAX_BYTES) return fail(c, 400, 'AVATAR_TOO_LARGE', 'Ảnh quá lớn (tối đa 300 KB).');
    const type = sniffImage(bytes);
    if (!type) return fail(c, 400, 'AVATAR_NOT_IMAGE', 'Tệp không phải ảnh JPEG, PNG hoặc WebP.');
    const obj = await bucket.put(avatarKey(c.get('viewer')), bytes, { httpMetadata: { contentType: type } });
    return c.json({ success: true, etag: obj?.httpEtag ?? null, size: bytes.byteLength });
  });

  app.delete('/api/me/avatar', async (c) => {
    const bucket = bucketOf(c);
    if (bucket instanceof Response) return bucket;
    await bucket.delete(avatarKey(c.get('viewer')));
    return c.json({ success: true });
  });
}
