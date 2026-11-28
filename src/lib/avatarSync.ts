/**
 * Ảnh đại diện trên máy chủ (Worker → R2), để mọi máy của cùng tài khoản thấy một ảnh.
 * Máy vẫn giữ một bản trong bộ nhớ (khoá ecostay_avatar:<9 số cuối>) để mở app là có ảnh ngay;
 * mỗi lần đăng nhập / mở app thì hỏi máy chủ với ETag đã biết: không đổi thì máy chủ trả 304, không tải lại.
 */
import { storage, STORAGE_KEYS } from './storage';
import { workerFetch } from './api';

export const avatarCacheKey = (phone: string) => `ecostay_avatar:${String(phone).replace(/\D/g, '').slice(-9)}`;
const etagKey = (phone: string) => `${avatarCacheKey(phone)}:etag`;

const hasWorkerSession = () => Boolean(storage.getItem(STORAGE_KEYS.WORKER_TOKEN));

/** The Worker answers 503 AVATAR_STORAGE_OFF while R2 is not bound (the feature is switched off). */
const storageOff = async (res: Response) =>
  res.status === 503 && (await res.clone().json().catch(() => null))?.errorCode === 'AVATAR_STORAGE_OFF';

function dataUrlToBlob(dataUrl: string): Blob {
  const [head, b64] = dataUrl.split(',', 2);
  const type = /data:([^;]+)/.exec(head)?.[1] || 'image/jpeg';
  const bin = atob(b64 || '');
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  return new Blob([bytes], { type });
}

const blobToDataUrl = (blob: Blob) => new Promise<string>((resolve, reject) => {
  const reader = new FileReader();
  reader.onload = () => resolve(String(reader.result));
  reader.onerror = () => reject(reader.error);
  reader.readAsDataURL(blob);
});

/**
 * Gửi ảnh (data URL JPEG từ khung cắt ảnh) lên máy chủ. true khi đã lưu, hoặc khi phiên này không có
 * máy chủ ảnh (đăng nhập kiểu cũ không có token Worker: ảnh chỉ ở trên máy như trước); false khi gửi hỏng.
 */
export async function uploadAvatar(phone: string, dataUrl: string): Promise<boolean> {
  if (!hasWorkerSession()) return true;
  if (!dataUrl.startsWith('data:image/')) return false;
  try {
    const res = await workerFetch('/api/me/avatar', { method: 'PUT', headers: { 'Content-Type': 'image/jpeg' }, body: dataUrlToBlob(dataUrl) });
    if (await storageOff(res)) return true; // lưu ảnh trên máy chủ đang tắt: ảnh chỉ ở trên máy, như trước
    if (!res.ok) return false;
    const data = await res.json().catch(() => null);
    storage.setItem(avatarCacheKey(phone), dataUrl);
    if (data?.etag) storage.setItem(etagKey(phone), String(data.etag));
    return true;
  } catch {
    return false;
  }
}

/**
 * Ảnh mới nhất trên máy chủ: data URL khi có ảnh khác bản máy đang giữ, `null` khi không đổi
 * (hoặc không hỏi được: mất mạng, chưa bật lưu ảnh), `''` khi tài khoản chưa có ảnh trên máy chủ.
 */
export async function fetchAvatar(phone: string): Promise<string | null> {
  if (!hasWorkerSession() || !phone) return null;
  const known = storage.getItem(etagKey(phone));
  const cached = storage.getItem(avatarCacheKey(phone));
  try {
    const res = await workerFetch('/api/me/avatar', { headers: known && cached ? { 'If-None-Match': known } : {} });
    if (res.status === 304) return null;
    if (res.status === 404) return '';
    if (!res.ok) return null;
    const dataUrl = await blobToDataUrl(await res.blob());
    storage.setItem(avatarCacheKey(phone), dataUrl);
    const etag = res.headers.get('ETag');
    if (etag) storage.setItem(etagKey(phone), etag);
    return dataUrl;
  } catch {
    return null;
  }
}
