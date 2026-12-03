/**
 * Daily background photo from Unsplash, Windows-Spotlight style: a bright daytime landscape for light mode and its
 * night / dusk counterpart for dark mode,
 * picked once per Vietnam day and remembered in the central `settings` table (key 'unsplash_daily').
 * The photos are never copied: the app loads them from images.unsplash.com. Anything that goes wrong
 * (no key, Unsplash error, rate limit, timeout) answers with the last stored photos, or none.
 */
import type { Env } from './app.ts';

export interface Photo {
  url: string; // urls.raw: imgix accepts &w=&q=&fm= on it
  blurHash: string | null;
  color: string;
  author: string;
  authorUrl: string;
  photoUrl: string;
}

export interface DailyBackground {
  date: string; // Vietnam day, YYYY-MM-DD
  light: Photo | null;
  dark: Photo | null;
}

/** What is stored: the photos and the day they were picked, plus the last attempt (so a failing Unsplash is retried hourly, not on every request). */
interface Stored {
  date: string | null;
  light: Photo | null;
  dark: Photo | null;
  triedAt?: number;
}

export const SETTINGS_KEY = 'unsplash_daily';
const UTM = 'utm_source=tro_hub&utm_medium=referral';
const TIMEOUT_MS = 4000;
const RETRY_MS = 3600_000;

// Windows-Spotlight style: scenic landscapes, never interiors or architecture. Light mode gets a bright daytime
// scene, dark mode its night / dusk counterpart. One query per day, in turn.
// (`topics` is not used: /photos/random cannot combine topics with query, and it takes topic ids, not slugs.)
export const LIGHT_QUERIES = ['mountain lake morning', 'landscape daylight', 'alpine meadow sunny', 'coastline aerial daylight', 'forest valley morning mist', 'calm lake blue sky'];
export const DARK_QUERIES = ['night landscape', 'blue hour mountains', 'starry sky landscape', 'moonlit lake', 'twilight coastline', 'milky way mountains'];
/** Photos asked per request; the first that fits (brightness, no people or text) wins. */
export const CANDIDATES = 10;

export const vnDay = (now: number) => new Date(now + 7 * 3600_000).toISOString().slice(0, 10);
const dayIndex = (day: string) => Math.floor(Date.parse(`${day}T00:00:00Z`) / 86_400_000);

export const withUtm = (url: string) => `${url}${url.includes('?') ? '&' : '?'}${UTM}`;

interface UnsplashPhoto {
  urls?: { raw?: string };
  description?: string | null;
  alt_description?: string | null;
  blur_hash?: string | null;
  color?: string | null;
  user?: { name?: string; links?: { html?: string } };
  links?: { html?: string; download_location?: string };
}

function toPhoto(p: UnsplashPhoto): Photo | null {
  const url = p.urls?.raw;
  if (!url || !/^https:\/\/images\.unsplash\.com\//.test(url) || !p.links?.html || !p.user?.links?.html) return null;
  return {
    url,
    blurHash: p.blur_hash ?? null,
    color: /^#[0-9a-f]{3,8}$/i.test(p.color ?? '') ? p.color! : '#808080',
    author: p.user.name || 'Unsplash',
    authorUrl: withUtm(p.user.links.html),
    photoUrl: withUtm(p.links.html),
  };
}

async function unsplashGet(url: string, key: string): Promise<Response> {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), TIMEOUT_MS);
  try {
    return await fetch(url, { headers: { Authorization: `Client-ID ${key}`, 'Accept-Version': 'v1' }, signal: ctrl.signal });
  } finally {
    clearTimeout(timer);
  }
}

/** Relative luminance (0 dark … 1 bright) of Unsplash's average colour. */
export function luminance(hex: string | null | undefined): number | null {
  const m = /^#([0-9a-f]{6})$/i.exec(hex ?? '');
  if (!m) return null;
  const [r, g, b] = [0, 2, 4].map((i) => parseInt(m[1].slice(i, i + 2), 16) / 255).map((c) => (c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4));
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

const PEOPLE_OR_TEXT = /\b(people|person|persons|man|men|woman|women|girl|boy|child|children|kid|couple|selfie|portrait|crowd|hiker|tourist|text|sign|signage|quote|logo|letters?)\b/i;

/** A wallpaper for the theme: bright enough for light mode / dark enough for dark mode, and nobody / no writing in it. */
export function fitsTheme(p: UnsplashPhoto, theme: 'light' | 'dark'): boolean {
  if (PEOPLE_OR_TEXT.test(`${p.alt_description ?? ''} ${p.description ?? ''}`)) return false;
  const l = luminance(p.color);
  if (l === null) return true;
  return theme === 'light' ? l >= 0.25 : l <= 0.12;
}

/** The day's photo for the theme, or null on any failure. The download_location goes back so the pick can be reported. */
async function randomPhoto(key: string, query: string, theme: 'light' | 'dark'): Promise<{ photo: Photo; download: string | null } | null> {
  const params = new URLSearchParams({ query, orientation: 'landscape', content_filter: 'high', count: String(CANDIDATES) });
  try {
    const res = await unsplashGet(`https://api.unsplash.com/photos/random?${params}`, key);
    if (!res.ok) {
      console.warn('[background] Unsplash', res.status);
      return null;
    }
    const body = (await res.json()) as UnsplashPhoto | UnsplashPhoto[];
    const list = (Array.isArray(body) ? body : [body]).filter((p) => toPhoto(p));
    // Nothing fits the brightness rule: the closest one still beats no photo (the veil evens it out).
    const chosen = list.find((p) => fitsTheme(p, theme))
      ?? [...list].filter((p) => !PEOPLE_OR_TEXT.test(`${p.alt_description ?? ''} ${p.description ?? ''}`))
        .sort((a, b) => (theme === 'light' ? -1 : 1) * ((luminance(a.color) ?? 0.5) - (luminance(b.color) ?? 0.5)))[0];
    if (!chosen) return null;
    const download = chosen.links?.download_location;
    return { photo: toPhoto(chosen)!, download: download && /^https:\/\/api\.unsplash\.com\//.test(download) ? download : null };
  } catch (err) {
    console.warn('[background] Unsplash failed', (err as Error)?.name ?? 'error');
    return null;
  }
}

async function readStored(db: D1Database): Promise<Stored | null> {
  try {
    const row = await db.prepare(`SELECT value FROM settings WHERE key = ?`).bind(SETTINGS_KEY).first<{ value: string }>();
    return row ? (JSON.parse(row.value) as Stored) : null;
  } catch {
    return null;
  }
}

async function writeStored(db: D1Database, value: Stored): Promise<void> {
  try {
    await db
      .prepare(`INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value, updated_at = datetime('now')`)
      .bind(SETTINGS_KEY, JSON.stringify(value))
      .run();
  } catch (err) {
    console.warn('[background] store failed', (err as Error)?.message);
  }
}

/**
 * Today's photos. The first request of a Vietnam day asks Unsplash (two requests in parallel); later ones read D1.
 * `waitUntil` carries the download-tracking pings Unsplash's guidelines ask for, once per chosen photo.
 * `fresh` is false when the answer is a fallback (older photos or none).
 */
export async function dailyBackground(env: Env, now: number, waitUntil: (p: Promise<unknown>) => void): Promise<DailyBackground & { fresh: boolean }> {
  const date = vnDay(now);
  const stored = await readStored(env.DB);
  const fallback = { date, light: stored?.light ?? null, dark: stored?.dark ?? null, fresh: false };
  if (stored?.date === date) return { ...fallback, fresh: true };

  const key = env.UNSPLASH_ACCESS_KEY?.trim() || env.UNSPLASH_BACKGROUND?.trim(); // the secret exists on Cloudflare as UNSPLASH_BACKGROUND
  if (!key) return fallback;
  if (stored?.triedAt && now - stored.triedAt < RETRY_MS) return fallback;

  const i = dayIndex(date);
  const [light, dark] = await Promise.all([
    randomPhoto(key, LIGHT_QUERIES[i % LIGHT_QUERIES.length], 'light'),
    randomPhoto(key, DARK_QUERIES[i % DARK_QUERIES.length], 'dark'),
  ]);

  if (!light && !dark) {
    await writeStored(env.DB, { date: stored?.date ?? null, light: fallback.light, dark: fallback.dark, triedAt: now });
    return fallback;
  }
  // Half a success: the side that failed keeps yesterday's photo; the day counts as done.
  const next: Stored = { date, light: light?.photo ?? fallback.light, dark: dark?.photo ?? fallback.dark };
  await writeStored(env.DB, next);
  for (const pick of [light, dark]) {
    if (pick?.download) waitUntil(unsplashGet(pick.download, key).then(() => undefined, () => undefined));
  }
  return { date, light: next.light, dark: next.dark, fresh: true };
}
