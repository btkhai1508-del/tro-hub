/**
 * Runtime platform detection: Zalo Mini App vs normal web browser.
 */

declare global {
  interface Window {
    ZJSBridge?: unknown;
  }
}

function detectZaloMiniApp(): boolean {
  if (typeof window === 'undefined') return false;
  if (import.meta.env.VITE_FORCE_ZALO === 'true') return true;

  const host = window.location.hostname || '';

  // Only the Mini App hosting counts. Opening the website from a link in a Zalo chat runs it in Zalo's
  // in-app browser, whose user agent also says "Zalo": that is still the normal website, and treating it
  // as the Mini App made the Zalo SDK calls jump into the Mini App.
  return (
    host.endsWith('zdn.vn') ||           // h5.zdn.vn (Mini App hosting)
    host.endsWith('zadn.vn') ||
    window.location.pathname.startsWith('/zapps/')
  );
}

/** true when running inside the Zalo app as a Mini App */
export const isZaloMiniApp: boolean = detectZaloMiniApp();
