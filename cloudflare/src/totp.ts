/**
 * Two-step login for Developer accounts (Google Authenticator, Apple Passwords and any RFC 6238 app):
 * TOTP with SHA-1, 6 digits, 30-second steps, ±1 step of clock drift. Everything runs on Web Crypto.
 *
 * Secrets at rest: the TOTP secret is AES-256-GCM encrypted with a key derived (HKDF-SHA-256) from
 * env.TOTP_ENC_KEY, so the key may be any string the operator chose. Recovery codes are stored as
 * HMAC-SHA-256 (keyed with another HKDF output of the same secret), never in clear.
 * Nothing here logs; callers must not log the secret, codes or the otpauth URL either.
 */

export const TOTP = { digits: 6, stepSec: 30, drift: 1, secretBytes: 20, recoveryCount: 10 } as const;

const utf8 = (s: string) => new TextEncoder().encode(s);
const B32 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';

export function base32Encode(bytes: Uint8Array): string {
  let bits = 0;
  let value = 0;
  let out = '';
  for (const b of bytes) {
    value = (value << 8) | b;
    bits += 8;
    while (bits >= 5) {
      out += B32[(value >>> (bits - 5)) & 31];
      bits -= 5;
    }
  }
  if (bits > 0) out += B32[(value << (5 - bits)) & 31];
  return out;
}

export function base32Decode(text: string): Uint8Array {
  const clean = text.toUpperCase().replace(/[\s=-]/g, '');
  const out: number[] = [];
  let bits = 0;
  let value = 0;
  for (const ch of clean) {
    const i = B32.indexOf(ch);
    if (i < 0) throw new Error('base32');
    value = (value << 5) | i;
    bits += 5;
    if (bits >= 8) {
      out.push((value >>> (bits - 8)) & 255);
      bits -= 8;
    }
  }
  return new Uint8Array(out);
}

const b64 = (bytes: Uint8Array) => btoa(String.fromCharCode(...bytes));
const fromB64 = (s: string) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));

/** RFC 4226 HOTP value for one counter. */
export async function hotp(secret: Uint8Array, counter: number, digits: number = TOTP.digits): Promise<string> {
  const msg = new Uint8Array(8);
  let c = counter;
  for (let i = 7; i >= 0; i--) {
    msg[i] = c & 0xff;
    c = Math.floor(c / 256);
  }
  const key = await crypto.subtle.importKey('raw', secret, { name: 'HMAC', hash: 'SHA-1' }, false, ['sign']);
  const mac = new Uint8Array(await crypto.subtle.sign('HMAC', key, msg));
  const off = mac[mac.length - 1] & 0x0f;
  const bin = ((mac[off] & 0x7f) << 24) | (mac[off + 1] << 16) | (mac[off + 2] << 8) | mac[off + 3];
  return String(bin % 10 ** digits).padStart(digits, '0');
}

export const stepAt = (unixSec: number) => Math.floor(unixSec / TOTP.stepSec);

/**
 * The time step a 6-digit code matches (now ±1 step), or null. Only steps after `lastStep` count, so a
 * code that was already accepted (or an older one) is refused: each code works once.
 */
export async function matchStep(secret: Uint8Array, code: string, lastStep: number | null, nowSec = Math.floor(Date.now() / 1000)): Promise<number | null> {
  if (!/^\d{6}$/.test(code)) return null;
  const now = stepAt(nowSec);
  for (let d = -TOTP.drift; d <= TOTP.drift; d++) {
    const step = now + d;
    if (lastStep !== null && step <= lastStep) continue;
    if (timingSafeEqual(await hotp(secret, step), code)) return step;
  }
  return null;
}

function timingSafeEqual(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

export const newSecret = () => crypto.getRandomValues(new Uint8Array(TOTP.secretBytes));

/** otpauth:// URL the authenticator app reads from the QR code. */
export function otpauthUrl(secretB32: string, account: string, issuer = 'Trọ Hub'): string {
  const label = encodeURIComponent(`${issuer}:${account}`);
  return `otpauth://totp/${label}?secret=${secretB32}&issuer=${encodeURIComponent(issuer)}&algorithm=SHA1&digits=${TOTP.digits}&period=${TOTP.stepSec}`;
}

/** True when the operator has set TOTP_ENC_KEY (Cloudflare secret). Without it Developer login works as before. */
export const totpConfigured = (env: { TOTP_ENC_KEY?: string }) => Boolean(env.TOTP_ENC_KEY && env.TOTP_ENC_KEY.trim().length >= 16);

async function derive(env: { TOTP_ENC_KEY?: string }, info: string, usage: 'aes' | 'hmac'): Promise<CryptoKey> {
  if (!totpConfigured(env)) throw new Error('TOTP_ENC_KEY missing');
  const base = await crypto.subtle.importKey('raw', utf8(env.TOTP_ENC_KEY!.trim()), 'HKDF', false, ['deriveKey']);
  const params = { name: 'HKDF', hash: 'SHA-256', salt: utf8('tro-hub-totp-v1'), info: utf8(info) };
  return usage === 'aes'
    ? crypto.subtle.deriveKey(params, base, { name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt'])
    : crypto.subtle.deriveKey(params, base, { name: 'HMAC', hash: 'SHA-256', length: 256 }, false, ['sign']);
}

/** "v1.<iv>.<ciphertext>" (base64). The staff id is bound as additional data, so a row copied to another account fails. */
export async function encryptSecret(env: { TOTP_ENC_KEY?: string }, secret: Uint8Array, staffId: number): Promise<string> {
  const key = await derive(env, 'secret', 'aes');
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const ct = new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv, additionalData: utf8(`staff:${staffId}`) }, key, secret));
  return `v1.${b64(iv)}.${b64(ct)}`;
}

export async function decryptSecret(env: { TOTP_ENC_KEY?: string }, stored: string, staffId: number): Promise<Uint8Array | null> {
  const [v, iv, ct] = stored.split('.');
  if (v !== 'v1' || !iv || !ct) return null;
  try {
    const key = await derive(env, 'secret', 'aes');
    return new Uint8Array(await crypto.subtle.decrypt({ name: 'AES-GCM', iv: fromB64(iv), additionalData: utf8(`staff:${staffId}`) }, key, fromB64(ct)));
  } catch {
    return null;
  }
}

/** Ten one-time recovery codes like "7K2Q-M9XD-4FTA" (60 bits each). Shown once, stored only as hashes. */
export function newRecoveryCodes(): string[] {
  const codes: string[] = [];
  for (let n = 0; n < TOTP.recoveryCount; n++) {
    const raw = base32Encode(crypto.getRandomValues(new Uint8Array(8))).slice(0, 12);
    codes.push(`${raw.slice(0, 4)}-${raw.slice(4, 8)}-${raw.slice(8, 12)}`);
  }
  return codes;
}

/** Normalised form typed codes are compared in: upper case, no spaces or dashes. */
export const normalizeRecovery = (code: string) => code.toUpperCase().replace(/[^A-Z2-7]/g, '');

export async function hashRecovery(env: { TOTP_ENC_KEY?: string }, staffId: number, code: string): Promise<string> {
  const key = await derive(env, 'recovery', 'hmac');
  const mac = new Uint8Array(await crypto.subtle.sign('HMAC', key, utf8(`${staffId}:${normalizeRecovery(code)}`)));
  return b64(mac);
}
