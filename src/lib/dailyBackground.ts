/**
 * Daily Unsplash background: the pure parts (no React, no storage), so Node tests can run them.
 * The Worker picks one bright and one dark photo per Vietnam day (GET /api/background); the app loads
 * them straight from images.unsplash.com and keeps its built-in wallpaper until a photo has loaded.
 */

export interface BackgroundPhoto {
  url: string; // images.unsplash.com raw URL (imgix): sized with &w=&q=&fm=
  blurHash?: string | null;
  color: string;
  author: string;
  authorUrl: string;
  photoUrl: string;
}

export interface DailyBackgroundData {
  date: string;
  light: BackgroundPhoto | null;
  dark: BackgroundPhoto | null;
}

export const UNSPLASH_HOME = 'https://unsplash.com/?utm_source=tro_hub&utm_medium=referral';
export const BACKGROUND_CACHE_KEY = 'trohub_daily_background_v3'; // v3: copy carries fetchedAt (re-checked after 10 minutes)

/** YYYY-MM-DD in Vietnam (UTC+7), the day the Worker's photos belong to. */
export const vietnamDay = (now: number = Date.now()) => new Date(now + 7 * 3600_000).toISOString().slice(0, 10);

/** The photo at a screen-sized width, WebP, quality 70. */
export function sizedPhotoUrl(url: string, narrow: boolean): string {
  return `${url}${url.includes('?') ? '&' : '?'}w=${narrow ? 1080 : 1920}&q=70&fm=webp&fit=crop`;
}

const isHttps = (v: unknown, host: RegExp): v is string => {
  if (typeof v !== 'string') return false;
  try {
    const u = new URL(v);
    return u.protocol === 'https:' && host.test(u.hostname);
  } catch {
    return false;
  }
};

/** Only well-formed photos from Unsplash's hosts; anything else counts as "no photo". */
export function cleanPhoto(p: unknown): BackgroundPhoto | null {
  if (!p || typeof p !== 'object') return null;
  const o = p as Record<string, unknown>;
  if (!isHttps(o.url, /^images\.unsplash\.com$/) || !isHttps(o.authorUrl, /(^|\.)unsplash\.com$/) || !isHttps(o.photoUrl, /(^|\.)unsplash\.com$/)) return null;
  return {
    url: o.url,
    blurHash: typeof o.blurHash === 'string' ? o.blurHash : null,
    color: typeof o.color === 'string' && /^#[0-9a-f]{3,8}$/i.test(o.color) ? o.color : '#808080',
    author: typeof o.author === 'string' && o.author.trim() ? o.author.trim() : 'Unsplash',
    authorUrl: o.authorUrl,
    photoUrl: o.photoUrl,
  };
}

/** The Worker's answer (or a cached copy) as data, or null when it is not one. */
export function parseBackground(body: unknown): DailyBackgroundData | null {
  if (!body || typeof body !== 'object') return null;
  const o = body as Record<string, unknown>;
  if (typeof o.date !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(o.date)) return null;
  return { date: o.date, light: cleanPhoto(o.light), dark: cleanPhoto(o.dark) };
}

/** A cached copy is used only on the day it belongs to, and only when it holds a photo. */
export function cachedForToday(raw: string | null, now: number = Date.now()): DailyBackgroundData | null {
  if (!raw) return null;
  try {
    const data = parseBackground(JSON.parse(raw));
    return data && data.date === vietnamDay(now) && (data.light || data.dark) ? data : null;
  } catch {
    return null;
  }
}
