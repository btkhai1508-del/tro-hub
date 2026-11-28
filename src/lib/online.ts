/**
 * Internet connection state. Offline, the app keeps showing the data it already has (with an
 * "đang ngoại tuyến" line) but refuses every write: nothing is queued to be sent later.
 */
import { useEffect, useState } from 'react';

export const OFFLINE_MESSAGE = 'Mất kết nối internet, vui lòng chờ chút!';
export const OFFLINE_CODE = 'OFFLINE';

export const isOffline = () => typeof navigator !== 'undefined' && navigator.onLine === false;

const WRITE_METHODS = new Set(['POST', 'PUT', 'PATCH', 'DELETE']);

/** A write request made while offline: answered here with the same error shape as the Worker, never sent. */
export function offlineWriteResponse(init: RequestInit = {}): Response | null {
  if (!isOffline() || !WRITE_METHODS.has(String(init.method || 'GET').toUpperCase())) return null;
  return new Response(JSON.stringify({ success: false, errorCode: OFFLINE_CODE, code: OFFLINE_CODE, error: OFFLINE_MESSAGE, message: OFFLINE_MESSAGE }), {
    status: 503,
    headers: { 'Content-Type': 'application/json' },
  });
}

export function useOnline(): boolean {
  const [online, setOnline] = useState(() => !isOffline());
  useEffect(() => {
    const up = () => setOnline(true);
    const down = () => setOnline(false);
    window.addEventListener('online', up);
    window.addEventListener('offline', down);
    return () => {
      window.removeEventListener('online', up);
      window.removeEventListener('offline', down);
    };
  }, []);
  return online;
}
