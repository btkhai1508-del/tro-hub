/** Public (the login page shows it too): today's Unsplash background photos for light and dark mode. Never fails. */
import type { Hono } from 'hono';
import type { App } from '../app.ts';
import { dailyBackground } from '../background.ts';

export function registerBackground(app: Hono<App>): void {
  app.get('/api/background', async (c) => {
    const waitUntil = (p: Promise<unknown>) => {
      try {
        c.executionCtx.waitUntil(p);
      } catch {
        void p; // no execution context (tests calling app.fetch directly): the ping still runs
      }
    };
    const { fresh, ...body } = await dailyBackground(c.env, Date.now(), waitUntil).catch(() => ({ fresh: false, date: '', light: null, dark: null }));
    c.header('Cache-Control', fresh ? 'public, max-age=3600' : 'public, max-age=300');
    return c.json({ success: true, ...body });
  });
}
