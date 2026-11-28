import { env, createExecutionContext } from 'cloudflare:test';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Env } from '../src/app.ts';
import worker from '../src/index.ts';
import { hashPassword } from '../src/password.ts';
import { signToken } from '../src/token.ts';
import { base32Decode, base32Encode, decryptSecret, encryptSecret, hotp, matchStep, stepAt } from '../src/totp.ts';
import { api, completeMfa, PHONES, resetDevMfa, seedWorld } from './helpers.ts';

const e = env as unknown as Env;
const post = (path: string, body: unknown, token?: string) =>
  api(path, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }, token);
const json = async (res: Response) => (await res.json()) as Record<string, any>;
const now = () => Math.floor(Date.now() / 1000);
const DEV2 = '0918000002';

async function passwordStep(phone = PHONES.developer) {
  const res = await post('/api/auth/login', { phone, password: '1' });
  expect(res.status).toBe(200);
  return json(res);
}

/** Sets two-step login up for the developer; returns the secret, the session token and the recovery codes. */
async function enable(phone = PHONES.developer) {
  const first = await passwordStep(phone);
  expect(first.mfa).toBe('setup');
  const setup = await json(await post('/api/auth/mfa/setup', { challenge: first.challenge }));
  const secret = base32Decode(setup.secret);
  const res = await post('/api/auth/mfa/enable', { challenge: first.challenge, code: await hotp(secret, stepAt(now())) });
  expect(res.status).toBe(200);
  const body = await json(res);
  return { secret, token: body.token as string, recoveryCodes: body.recoveryCodes as string[], otpauthUrl: setup.otpauthUrl as string, b32: setup.secret as string };
}

describe('TOTP primitives (RFC 6238, SHA-1, 6 digits, 30 s)', () => {
  const rfcSecret = new TextEncoder().encode('12345678901234567890');
  it('matches the RFC 6238 test vectors', async () => {
    expect(await hotp(rfcSecret, stepAt(59))).toBe('287082');
    expect(await hotp(rfcSecret, stepAt(1111111109))).toBe('081804');
    expect(await hotp(rfcSecret, stepAt(1234567890))).toBe('005924');
    expect(await hotp(rfcSecret, stepAt(2000000000))).toBe('279037');
  });
  it('accepts ±1 step, refuses ±2 and any step already used', async () => {
    const t = 1234567890;
    const s = stepAt(t);
    expect(await matchStep(rfcSecret, await hotp(rfcSecret, s - 1), null, t)).toBe(s - 1);
    expect(await matchStep(rfcSecret, await hotp(rfcSecret, s + 1), null, t)).toBe(s + 1);
    expect(await matchStep(rfcSecret, await hotp(rfcSecret, s + 2), null, t)).toBeNull();
    expect(await matchStep(rfcSecret, await hotp(rfcSecret, s - 2), null, t)).toBeNull();
    expect(await matchStep(rfcSecret, await hotp(rfcSecret, s), s, t)).toBeNull(); // replay in the same window
    expect(await matchStep(rfcSecret, 'abcdef', null, t)).toBeNull();
  });
  it('base32 round trip and AES-GCM bound to the staff id', async () => {
    const bytes = crypto.getRandomValues(new Uint8Array(20));
    expect(base32Decode(base32Encode(bytes))).toEqual(bytes);
    const enc = await encryptSecret(e, bytes, 3);
    expect(enc).not.toContain(base32Encode(bytes));
    expect(await decryptSecret(e, enc, 3)).toEqual(bytes);
    expect(await decryptSecret(e, enc, 4)).toBeNull(); // copied to another account: refused
    expect(await decryptSecret({ TOTP_ENC_KEY: 'another-key-of-sixteen+' }, enc, 3)).toBeNull();
  });
});

describe('Developer two-step login', () => {
  beforeEach(async () => {
    await seedWorld('d1');
    await e.DB.prepare(`INSERT INTO staff (id, full_name, phone, password_hash, role) VALUES (5, 'Developer 2', ?, ?, 'developer')`).bind(DEV2, await hashPassword('1')).run();
  });
  afterEach(() => vi.restoreAllMocks());

  it('the password alone gives no session: setup is required, and the challenge opens no API', async () => {
    const first = await passwordStep();
    expect(first).toMatchObject({ success: true, mfa: 'setup' });
    expect(first.token).toBeUndefined();
    expect(first.viewer).toBeUndefined();
    expect((await api('/api/me', {}, first.challenge)).status).toBe(401);
    expect((await api('/api/dev/login-locks', {}, first.challenge)).status).toBe(401);
    expect((await api('/api/houses', {}, first.challenge)).status).toBe(401);
  });

  it('setup: QR url + secret, wrong code refused with attempts left, right code gives a session and 10 recovery codes', async () => {
    const first = await passwordStep();
    const setup = await json(await post('/api/auth/mfa/setup', { challenge: first.challenge }));
    expect(setup.otpauthUrl).toMatch(/^otpauth:\/\/totp\/.+\?secret=[A-Z2-7]+&issuer=.+&algorithm=SHA1&digits=6&period=30$/);
    const wrong = await post('/api/auth/mfa/enable', { challenge: first.challenge, code: '000000' === (await hotp(base32Decode(setup.secret), stepAt(now()))) ? '111111' : '000000' });
    expect(wrong.status).toBe(401);
    expect((await json(wrong)).error).toMatch(/^Mã xác thực không đúng\. Bạn còn \d lần\.$/);
    const ok = await post('/api/auth/mfa/enable', { challenge: first.challenge, code: await hotp(base32Decode(setup.secret), stepAt(now())) });
    expect(ok.status).toBe(200);
    const body = await json(ok);
    expect(body.recoveryCodes).toHaveLength(10);
    expect(new Set(body.recoveryCodes).size).toBe(10);
    const me = await json(await api('/api/me', {}, body.token));
    expect(me.viewer).toMatchObject({ role: 'developer', id: 3 });
    // Next login asks for the code, not setup again; setup cannot overwrite an enabled secret.
    const again = await passwordStep();
    expect(again.mfa).toBe('verify');
    expect((await post('/api/auth/mfa/setup', { challenge: again.challenge })).status).toBe(409);
  });

  it('every login needs a fresh code: the same code twice is refused (replay), the next step works', async () => {
    const { secret } = await enable();
    const second = await passwordStep();
    const usedStep = stepAt(now());
    const replay = await post('/api/auth/mfa/verify', { challenge: second.challenge, code: await hotp(secret, usedStep) });
    expect(replay.status).toBe(401);
    const next = await post('/api/auth/mfa/verify', { challenge: second.challenge, code: await hotp(secret, usedStep + 1) });
    expect(next.status).toBe(200);
    expect((await api('/api/me', {}, (await json(next)).token)).status).toBe(200);
  });

  it('a recovery code works once', async () => {
    const { recoveryCodes } = await enable();
    const ch = (await passwordStep()).challenge;
    const lower = recoveryCodes[0].toLowerCase().replace(/-/g, ' ');
    const ok = await post('/api/auth/mfa/verify', { challenge: ch, recoveryCode: lower });
    expect(ok.status).toBe(200);
    expect((await json(ok)).recoveryCodesLeft).toBe(9);
    const ch2 = (await passwordStep()).challenge;
    expect((await post('/api/auth/mfa/verify', { challenge: ch2, recoveryCode: recoveryCodes[0] })).status).toBe(401);
    expect((await post('/api/auth/mfa/verify', { challenge: ch2, recoveryCode: recoveryCodes[1] })).status).toBe(200);
  });

  it('wrong codes count like wrong passwords: locked after 6, and re-entering the password does not reset the counter', async () => {
    await enable();
    for (let i = 0; i < 3; i++) {
      const ch = (await passwordStep()).challenge;
      expect((await post('/api/auth/mfa/verify', { challenge: ch, code: '999999' })).status).toBe(401);
      expect((await post('/api/auth/mfa/verify', { challenge: ch, recoveryCode: 'AAAA-BBBB-CCCC' })).status).toBe(i === 2 ? 429 : 401);
    }
    const locked = await post('/api/auth/login', { phone: PHONES.developer, password: '1' });
    expect(locked.status).toBe(429);
  });

  it('a session token without the mfa mark (issued before two-step login) is refused', async () => {
    const legacy = await signToken(3, 'staff', e.JWT_SECRET);
    const res = await api('/api/me', {}, legacy);
    expect(res.status).toBe(401);
    expect((await json(res)).errorCode).toBe('AUTH_MFA_REQUIRED');
    // Owners and residents are not concerned.
    expect((await api('/api/me', {}, await signToken(1, 'staff', e.JWT_SECRET))).status).toBe(200);
  });

  it('another Developer resets it (not oneself); the next login sets it up again', async () => {
    const mine = await enable();
    resetDevMfa();
    const other = await enable(DEV2);
    expect((await post('/api/dev/mfa/reset', { staffId: 3 }, mine.token)).status).toBe(403 /* self */);
    const list = await json(await api('/api/dev/mfa', {}, other.token));
    expect(list.developers.find((d: any) => d.id === 3)).toMatchObject({ enabled: true, recoveryLeft: 10 });
    expect((await post('/api/dev/mfa/reset', { staffId: 1 }, other.token)).status).toBe(404); // owner, not a Developer
    expect((await post('/api/dev/mfa/reset', { staffId: 3 }, other.token)).status).toBe(200);
    expect((await passwordStep()).mfa).toBe('setup');
    expect(await e.DB.prepare(`SELECT COUNT(*) AS n FROM staff_recovery_codes WHERE staff_id = 3`).first('n')).toBe(0);
    expect(await e.DB.prepare(`SELECT 1 FROM audit_log WHERE action = 'mfa_reset' AND target = 'staff:3'`).first()).not.toBeNull();
    // Owners cannot use the route at all.
    const ownerTok = await json(await post('/api/auth/login', { phone: PHONES.owner, password: '1' }));
    expect((await post('/api/dev/mfa/reset', { staffId: 3 }, ownerTok.token)).status).toBe(403);
  });

  it('owners, managers and residents log in with the password only', async () => {
    for (const phone of [PHONES.owner, PHONES.manager, PHONES.residentTk]) {
      const body = await passwordStep(phone);
      expect(body.mfa).toBeUndefined();
      expect(typeof body.token).toBe('string');
    }
  });

  it('without TOTP_ENC_KEY the Developer logs in as before, with a warning flag', async () => {
    const noKey = { ...e, TOTP_ENC_KEY: undefined } as Env;
    const req = new Request('https://tro-hub.test/api/auth/login', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ phone: PHONES.developer, password: '1' }) });
    const res = await worker.fetch(req, noKey, createExecutionContext());
    const body = await json(res);
    expect(res.status).toBe(200);
    expect(body).toMatchObject({ success: true, mfaUnavailable: true });
    expect(typeof body.token).toBe('string');
  });

  it('never stores, logs or answers the secret, the codes or the password in clear', async () => {
    const logs: string[] = [];
    for (const m of ['log', 'info', 'warn', 'error', 'debug'] as const) vi.spyOn(console, m).mockImplementation((...a: unknown[]) => { logs.push(a.map(String).join(' ')); });
    const { b32, recoveryCodes, secret } = await enable();
    // A wrong code and a wrong recovery code: the error bodies echo nothing back.
    const ch = (await passwordStep()).challenge;
    const code = await hotp(secret, stepAt(now()) + 1);
    const bad = await (await post('/api/auth/mfa/verify', { challenge: ch, code: '12345x' })).text();
    const badRec = await (await post('/api/auth/mfa/verify', { challenge: ch, recoveryCode: 'ZZZZ-ZZZZ-ZZZZ' })).text();
    expect(bad + badRec).not.toMatch(/12345x|ZZZZ/);
    await post('/api/auth/mfa/verify', { challenge: ch, code });

    const dump = JSON.stringify([
      (await e.DB.prepare(`SELECT * FROM staff_totp`).all()).results,
      (await e.DB.prepare(`SELECT * FROM staff_recovery_codes`).all()).results,
      (await e.DB.prepare(`SELECT * FROM audit_log`).all()).results,
      (await e.DB.prepare(`SELECT * FROM login_attempts`).all()).results,
    ]);
    const plainCodes = recoveryCodes.flatMap((c) => [c, c.replace(/-/g, '')]);
    for (const needle of [b32, code, ...plainCodes, e.TOTP_ENC_KEY!]) {
      expect(dump).not.toContain(needle);
      expect(logs.join('\n')).not.toContain(needle);
    }
    expect(dump).not.toMatch(/"password":/);
  });
});
