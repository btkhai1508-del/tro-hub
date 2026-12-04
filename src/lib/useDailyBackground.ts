/**
 * Daily Unsplash background in the app: fetches GET /api/background once per Vietnam day (cached in
 * storage), preloads the photo for the current theme and reports it only once it has loaded, so the
 * built-in wallpaper stays until then (and for good on any failure). The photo on screen is shared with
 * the attribution line ("Ảnh: <tác giả> / Unsplash") through a tiny store.
 */
import { useEffect, useState, useSyncExternalStore } from 'react';
import { WORKER_API_URL } from './api';
import { storage } from './storage';
import { BACKGROUND_CACHE_KEY, cachedForToday, parseBackground, sizedPhotoUrl, vietnamDay, type BackgroundPhoto, type DailyBackgroundData } from './dailyBackground';

export type BackgroundTheme = 'light' | 'dark';
export interface BackgroundLayer {
  theme: BackgroundTheme;
  photo: BackgroundPhoto;
  src: string;
}

const CACHE_FRESH_MS = 10 * 60_000;
let request: { day: string; promise: Promise<DailyBackgroundData | null> } | null = null;

function loadBackground(): Promise<DailyBackgroundData | null> {
  const day = vietnamDay();
  if (request?.day === day) return request.promise;
  const raw = storage.getItem(BACKGROUND_CACHE_KEY);
  // The day's photo can be changed on the server: a copy older than 10 minutes is checked again.
  let fresh = false;
  try { fresh = Date.now() - Number(JSON.parse(raw || '{}').fetchedAt || 0) < CACHE_FRESH_MS; } catch { /* unreadable copy */ }
  const cached = fresh ? cachedForToday(raw) : null;
  const promise = cached
    ? Promise.resolve(cached)
    : (async () => {
        const ctrl = new AbortController();
        const timer = setTimeout(() => ctrl.abort(), 8000);
        try {
          const res = await fetch(`${WORKER_API_URL}/api/background`, { signal: ctrl.signal, cache: 'no-cache' });
          if (!res.ok) return null;
          const data = parseBackground(await res.json());
          if (data && data.date === day && (data.light || data.dark)) storage.setItem(BACKGROUND_CACHE_KEY, JSON.stringify({ ...data, fetchedAt: Date.now() }));
          return data;
        } catch {
          return null;
        } finally {
          clearTimeout(timer);
        }
      })();
  request = { day, promise };
  return promise;
}

// Sized URLs that finished loading (the browser now has them), and those that failed.
const loaded = new Set<string>();
const failed = new Set<string>();
const pending = new Map<string, Promise<boolean>>();

function preload(src: string): Promise<boolean> {
  if (loaded.has(src)) return Promise.resolve(true);
  if (failed.has(src)) return Promise.resolve(false);
  let p = pending.get(src);
  if (!p) {
    p = new Promise<boolean>((resolve) => {
      const img = new Image();
      img.decoding = 'async';
      img.onload = () => {
        const done = () => resolve(true);
        if (typeof img.decode === 'function') img.decode().then(done, done);
        else done();
      };
      img.onerror = () => resolve(false);
      img.src = src;
    }).then((ok) => {
      (ok ? loaded : failed).add(src);
      pending.delete(src);
      return ok;
    });
    pending.set(src, p);
  }
  return p;
}

// The photo on screen, for the attribution line.
let shown: BackgroundPhoto | null = null;
const listeners = new Set<() => void>();
function setShown(photo: BackgroundPhoto | null) {
  if (shown === photo) return;
  shown = photo;
  listeners.forEach((fn) => fn());
}
const subscribe = (fn: () => void) => {
  listeners.add(fn);
  return () => listeners.delete(fn);
};

/** The Unsplash photo currently on screen, or null while the built-in wallpaper shows. */
export function useShownBackgroundPhoto(): BackgroundPhoto | null {
  return useSyncExternalStore(subscribe, () => shown, () => null);
}

const narrowScreen = () => typeof window !== 'undefined' && Math.min(window.innerWidth, window.screen?.width || Infinity) <= 820;

/**
 * The photo layers ready to show (already loaded), and which theme is on screen. A theme whose photo
 * has not loaded (yet) has no layer, so the caller keeps its built-in wallpaper for it.
 */
export function useDailyBackground(isDark: boolean): { layers: BackgroundLayer[]; active: BackgroundTheme; photoShown: boolean } {
  const active: BackgroundTheme = isDark ? 'dark' : 'light';
  const [data, setData] = useState<DailyBackgroundData | null>(null);
  const [, setTick] = useState(0);
  const [narrow] = useState(narrowScreen);

  useEffect(() => {
    let alive = true;
    loadBackground().then((d) => { if (alive) setData(d); });
    return () => { alive = false; };
  }, []);

  const srcOf = (theme: BackgroundTheme) => {
    const photo = data?.[theme];
    return photo ? sizedPhotoUrl(photo.url, narrow) : null;
  };
  const activeSrc = srcOf(active);

  useEffect(() => {
    if (!activeSrc || loaded.has(activeSrc)) return;
    let alive = true;
    preload(activeSrc).then(() => { if (alive) setTick((n) => n + 1); });
    return () => { alive = false; };
  }, [activeSrc]);

  const layers: BackgroundLayer[] = [];
  for (const theme of ['light', 'dark'] as const) {
    const src = srcOf(theme);
    const photo = data?.[theme];
    if (photo && src && loaded.has(src)) layers.push({ theme, photo, src });
  }
  const current = layers.find((l) => l.theme === active)?.photo ?? null;

  useEffect(() => {
    setShown(current);
  }, [current]);
  useEffect(() => () => setShown(null), []);

  return { layers, active, photoShown: current !== null };
}
