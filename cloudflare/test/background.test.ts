import { env } from 'cloudflare:test';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Env } from '../src/app.ts';
import { CANDIDATES, dailyBackground, DARK_QUERIES, fitsTheme, LIGHT_QUERIES, SETTINGS_KEY } from '../src/background.ts';
import { api } from './helpers.ts';

const e = env as unknown as Env;
const KEY = 'test-unsplash-key';
// 2026-12-03 10:00 Vietnam time
const NOW = Date.parse('2026-12-03T03:00:00Z');

const unsplashPhoto = (id: string, color = '#d9d9d9', alt = 'mountain lake under blue sky') => ({
  id,
  alt_description: alt,
  urls: { raw: `https://images.unsplash.com/photo-${id}?ixid=abc&ixlib=rb-4.0.3` },
  blur_hash: 'LKO2?U%2Tw=w]~RBVZRi};RPxuwH',
  color,
  user: { name: `Author ${id}`, links: { html: `https://unsplash.com/@author${id}` } },
  links: { html: `https://unsplash.com/photos/${id}`, download_location: `https://api.unsplash.com/photos/${id}/download?ixid=abc` },
});

const urlOf = (input: RequestInfo | URL) => String(input instanceof Request ? input.url : input);

// What /photos/random?count=… answers per theme by default: one unfit candidate first, then the fitting one.
const LIGHT_LIST = [unsplashPhoto('lightdark', '#262626'), unsplashPhoto('light1', '#c0d9f3')];
const DARK_LIST = [unsplashPhoto('darkpeople', '#0c2030', 'man standing under starry sky'), unsplashPhoto('dark1', '#0c4059', 'mountains at blue hour')];

/** Mocks Unsplash: /photos/random answers per `status`, the download pings answer 200. Returns the call log. */
function mockUnsplash(status = 200, lists = { light: LIGHT_LIST, dark: DARK_LIST }) {
  const calls: { url: string; headers: Headers }[] = [];
  vi.spyOn(globalThis, 'fetch').mockImplementation(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = urlOf(input);
    calls.push({ url, headers: new Headers(init?.headers) });
    if (url.startsWith('https://api.unsplash.com/photos/random')) {
      if (status !== 200) return new Response('{"errors":["nope"]}', { status });
      const query = new URL(url).searchParams.get('query') ?? '';
      return Response.json(DARK_QUERIES.includes(query) ? lists.dark : lists.light);
    }
    if (url.includes('/download')) return Response.json({ url: 'https://images.unsplash.com/x' });
    return new Response('unexpected', { status: 599 });
  });
  return calls;
}

const randomCalls = <T extends { url: string }>(calls: T[]) => calls.filter((c) => c.url.startsWith('https://api.unsplash.com/photos/random'));
const downloadCalls = <T extends { url: string }>(calls: T[]) => calls.filter((c) => c.url.includes('/download'));

async function run(now = NOW) {
  const pending: Promise<unknown>[] = [];
  const result = await dailyBackground(e, now, (p) => pending.push(p));
  await Promise.all(pending);
  return result;
}

describe('ảnh nền Unsplash mỗi ngày', () => {
  beforeEach(async () => {
    await e.DB.prepare(`DELETE FROM settings WHERE key = ?`).bind(SETTINGS_KEY).run();
    (e as any).UNSPLASH_ACCESS_KEY = KEY;
  });
  afterEach(() => {
    vi.restoreAllMocks();
    delete (e as any).UNSPLASH_ACCESS_KEY;
    delete (e as any).UNSPLASH_BACKGROUND;
  });

  it('đọc khoá dưới cả hai tên: UNSPLASH_ACCESS_KEY và UNSPLASH_BACKGROUND', async () => {
    delete (e as any).UNSPLASH_ACCESS_KEY;
    (e as any).UNSPLASH_BACKGROUND = 'other-name-key';
    const calls = mockUnsplash();
    const res = await run();
    expect(res.fresh).toBe(true);
    expect(randomCalls(calls)[0].headers.get('Authorization')).toBe('Client-ID other-name-key');
    expect(JSON.stringify(res)).not.toContain('other-name-key');
  });

  it('lần đầu trong ngày gọi Unsplash: phong cảnh ngày cho giao diện sáng, phong cảnh đêm cho giao diện tối; thêm utm, không lộ khoá', async () => {
    const calls = mockUnsplash();
    const res = await run();
    expect(res.date).toBe('2026-12-03');
    expect(res.fresh).toBe(true);
    expect(res.light).toEqual({
      url: 'https://images.unsplash.com/photo-light1?ixid=abc&ixlib=rb-4.0.3',
      blurHash: 'LKO2?U%2Tw=w]~RBVZRi};RPxuwH',
      color: '#c0d9f3',
      author: 'Author light1',
      authorUrl: 'https://unsplash.com/@authorlight1?utm_source=tro_hub&utm_medium=referral',
      photoUrl: 'https://unsplash.com/photos/light1?utm_source=tro_hub&utm_medium=referral',
    });
    expect(res.dark?.url).toContain('photo-dark1');

    const random = randomCalls(calls);
    expect(random).toHaveLength(2);
    for (const c of random) {
      expect(c.headers.get('Authorization')).toBe(`Client-ID ${KEY}`);
      expect(c.headers.get('Accept-Version')).toBe('v1');
      const q = new URL(c.url).searchParams;
      expect(q.get('orientation')).toBe('landscape');
      expect(q.get('content_filter')).toBe('high');
      expect(q.get('count')).toBe(String(CANDIDATES));
    }
    const queries = random.map((c) => new URL(c.url).searchParams.get('query'));
    expect(queries.some((q) => LIGHT_QUERIES.includes(q!))).toBe(true);
    expect(queries.some((q) => DARK_QUERIES.includes(q!))).toBe(true);
    expect(JSON.stringify(res)).not.toContain(KEY);
  });

  it('lần thứ hai trong ngày đọc D1, không gọi Unsplash; báo tải mỗi ảnh đúng một lần', async () => {
    const calls = mockUnsplash();
    const first = await run();
    const second = await run(NOW + 5 * 3600_000);
    expect(second).toEqual(first);
    expect(randomCalls(calls)).toHaveLength(2);
    const downloads = downloadCalls(calls);
    expect(downloads.map((c) => c.url).sort()).toEqual([
      'https://api.unsplash.com/photos/dark1/download?ixid=abc',
      'https://api.unsplash.com/photos/light1/download?ixid=abc',
    ]);
    for (const c of downloads) expect(c.headers.get('Authorization')).toBe(`Client-ID ${KEY}`);
  });

  it('chọn ảnh hợp giao diện: ảnh sáng đủ sáng, ảnh tối đủ tối, bỏ ảnh có người / chữ; không ảnh nào hợp thì lấy ảnh gần nhất', async () => {
    expect(fitsTheme(unsplashPhoto('a', '#73c0f3'), 'light')).toBe(true);
    expect(fitsTheme(unsplashPhoto('a', '#262626'), 'light')).toBe(false);
    expect(fitsTheme(unsplashPhoto('a', '#0c4059'), 'dark')).toBe(true);
    expect(fitsTheme(unsplashPhoto('a', '#8cc0d9'), 'dark')).toBe(false);
    expect(fitsTheme(unsplashPhoto('a', '#c0d9f3', 'woman walking on beach'), 'light')).toBe(false);
    expect(fitsTheme(unsplashPhoto('a', '#c0d9f3', 'road sign in the desert'), 'light')).toBe(false);

    const calls = mockUnsplash(200, { light: [unsplashPhoto('mid', '#555555'), unsplashPhoto('darker', '#222222')], dark: DARK_LIST });
    const res = await run();
    expect(res.light?.url).toContain('photo-mid'); // brightest of the unfit ones
    expect(res.dark?.url).toContain('photo-dark1'); // the one with a person is skipped
    expect(downloadCalls(calls).map((c) => c.url).sort()).toEqual([
      'https://api.unsplash.com/photos/dark1/download?ixid=abc',
      'https://api.unsplash.com/photos/mid/download?ixid=abc',
    ]);
  });

  it('sang ngày mới (giờ Việt Nam) thì chọn ảnh mới', async () => {
    const calls = mockUnsplash();
    await run();
    const next = await run(Date.parse('2026-12-03T17:30:00Z')); // 00:30 ngày 04/12 giờ VN
    expect(next.date).toBe('2026-12-04');
    expect(randomCalls(calls)).toHaveLength(4);
  });

  it('chưa có khoá: không gọi mạng, trả null; có ảnh cũ thì trả ảnh cũ', async () => {
    delete (e as any).UNSPLASH_ACCESS_KEY;
    const spy = vi.spyOn(globalThis, 'fetch');
    expect(await run()).toEqual({ date: '2026-12-03', light: null, dark: null, fresh: false });
    expect(spy).not.toHaveBeenCalled();

    (e as any).UNSPLASH_ACCESS_KEY = KEY;
    spy.mockRestore();
    mockUnsplash();
    const yesterday = await run(NOW - 86_400_000);
    vi.restoreAllMocks();
    delete (e as any).UNSPLASH_ACCESS_KEY;
    const today = await run();
    expect(today).toMatchObject({ date: '2026-12-03', fresh: false, light: yesterday.light, dark: yesterday.dark });
  });

  it.each([403, 500])('Unsplash trả %i: dùng ảnh hôm trước, không ném lỗi, thử lại sau 1 giờ', async (status) => {
    mockUnsplash();
    const yesterday = await run(NOW - 86_400_000);
    vi.restoreAllMocks();

    const calls = mockUnsplash(status);
    const today = await run();
    expect(today).toMatchObject({ date: '2026-12-03', fresh: false, light: yesterday.light, dark: yesterday.dark });
    expect(downloadCalls(calls)).toHaveLength(0);
    await run(NOW + 10 * 60_000); // trong 1 giờ: không gọi lại
    expect(randomCalls(calls)).toHaveLength(2);
    await run(NOW + 61 * 60_000);
    expect(randomCalls(calls)).toHaveLength(4);
  });

  it('Unsplash lỗi mạng / quá thời gian khi chưa có ảnh nào: null, null', async () => {
    vi.spyOn(globalThis, 'fetch').mockImplementation(async () => {
      throw new DOMException('aborted', 'AbortError');
    });
    expect(await run()).toEqual({ date: '2026-12-03', light: null, dark: null, fresh: false });
  });

  it('GET /api/background công khai, không cần đăng nhập, cache 1 giờ', async () => {
    mockUnsplash();
    const res = await api('/api/background');
    expect(res.status).toBe(200);
    expect(res.headers.get('Cache-Control')).toBe('public, max-age=3600');
    const body = (await res.json()) as any;
    expect(body.success).toBe(true);
    expect(body.date).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    expect(body.light.url).toContain('images.unsplash.com');
    expect(body.dark.authorUrl).toContain('utm_source=tro_hub&utm_medium=referral');
    expect(body).not.toHaveProperty('fresh');
  });

  it('GET /api/background khi chưa có khoá: 200 với null', async () => {
    delete (e as any).UNSPLASH_ACCESS_KEY;
    const res = await api('/api/background');
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ success: true, light: null, dark: null });
  });
});
