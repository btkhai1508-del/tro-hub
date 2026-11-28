/**
 * HS256 JWT on Web Crypto. The token only says who the caller is; what they may see
 * (house, room, lock status) is read from D1 on every request, so changes apply at once.
 */
export interface TokenPayload {
  sub: number;
  kind: 'resident' | 'staff';
  /** Resident tokens: the landlord (staff id) whose store holds the resident. */
  tid?: number;
  /** Developer sessions: 1 once the 6-digit code (or a recovery code) was checked at login. */
  mfa?: 1;
  iat: number;
  exp: number;
}

const TOKEN_TTL_SECONDS = 60 * 60 * 24 * 30;

const b64url = (bytes: Uint8Array) =>
  btoa(String.fromCharCode(...bytes)).replace(/=/g, '').replace(/\+/g, '-').replace(/\//g, '_');
const fromB64url = (text: string) =>
  Uint8Array.from(atob(text.replace(/-/g, '+').replace(/_/g, '/')), (c) => c.charCodeAt(0));
const utf8 = (text: string) => new TextEncoder().encode(text);

function hmacKey(secret: string) {
  return crypto.subtle.importKey('raw', utf8(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign', 'verify']);
}

async function sign(payload: object, secret: string): Promise<string> {
  const header = b64url(utf8(JSON.stringify({ alg: 'HS256', typ: 'JWT' })));
  const body = b64url(utf8(JSON.stringify(payload)));
  const signature = await crypto.subtle.sign('HMAC', await hmacKey(secret), utf8(`${header}.${body}`));
  return `${header}.${body}.${b64url(new Uint8Array(signature))}`;
}

async function verify<T extends { exp: number }>(token: string, secret: string): Promise<T | null> {
  try {
    const [header, body, signature] = token.split('.');
    if (!header || !body || !signature) return null;
    const valid = await crypto.subtle.verify('HMAC', await hmacKey(secret), fromB64url(signature), utf8(`${header}.${body}`));
    if (!valid) return null;
    const payload = JSON.parse(new TextDecoder().decode(fromB64url(body))) as T;
    if (!payload.exp || payload.exp < Math.floor(Date.now() / 1000)) return null;
    return payload;
  } catch {
    return null;
  }
}

export async function signToken(sub: number, kind: TokenPayload['kind'], secret: string, tid?: number, mfa?: boolean): Promise<string> {
  const now = Math.floor(Date.now() / 1000);
  return sign({ sub, kind, ...(tid === undefined ? {} : { tid }), ...(mfa ? { mfa: 1 } : {}), iat: now, exp: now + TOKEN_TTL_SECONDS }, secret);
}

export async function verifyToken(token: string, secret: string): Promise<TokenPayload | null> {
  const payload = await verify<TokenPayload>(token, secret);
  return payload && (payload.kind === 'resident' || payload.kind === 'staff') ? payload : null;
}

/**
 * Two-step login challenge: proves the password was right a moment ago, nothing more. Signed with a key
 * of its own (JWT_SECRET + purpose), so it never verifies as a session token, and it lives 5 minutes.
 */
export interface ChallengePayload { sub: number; phone: string; purpose: 'mfa'; iat: number; exp: number }
const CHALLENGE_TTL_SECONDS = 5 * 60;

export async function signChallenge(sub: number, phone: string, secret: string): Promise<string> {
  const now = Math.floor(Date.now() / 1000);
  return sign({ sub, phone, purpose: 'mfa', iat: now, exp: now + CHALLENGE_TTL_SECONDS }, `${secret}:mfa-challenge`);
}

export async function verifyChallenge(token: string, secret: string): Promise<ChallengePayload | null> {
  const payload = await verify<ChallengePayload>(token, `${secret}:mfa-challenge`);
  return payload && payload.purpose === 'mfa' && Number.isInteger(payload.sub) ? payload : null;
}
