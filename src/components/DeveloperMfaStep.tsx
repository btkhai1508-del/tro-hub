import React, { useEffect, useState } from 'react';
import QRCode from 'qrcode';
import { AlertCircle, ArrowRight, Copy, ShieldCheck } from './AppIcons';
import { authService } from '../services/authService';
import { useApp } from '../context/AppContext';

/**
 * Developer login, step two (Google Authenticator / Apple Passwords, RFC 6238):
 *  - 'setup': first time — QR + secret, a 6-digit code confirms it, then the recovery codes are shown once;
 *  - 'verify': every later login — the 6-digit code, or one recovery code.
 * No "remember this device", no skip: the session exists only after a correct code.
 */
export function DeveloperMfaStep({ mode, challenge, phone, password, onDone, onCancel }: {
  mode: 'setup' | 'verify';
  challenge: string;
  phone: string;
  password: string;
  onDone: () => void;
  onCancel: (message?: string) => void;
}) {
  const { finishMfaLogin } = useApp();
  const [qr, setQr] = useState('');
  const [secret, setSecret] = useState('');
  const [otpauthUrl, setOtpauthUrl] = useState('');
  const [code, setCode] = useState('');
  const [useRecovery, setUseRecovery] = useState(false);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [recoveryCodes, setRecoveryCodes] = useState<string[] | null>(null);
  const [copied, setCopied] = useState('');

  useEffect(() => {
    if (mode !== 'setup') return;
    let alive = true;
    authService.mfaSetup(challenge).then(async (res) => {
      if (!alive) return;
      if (!res.success || !res.secret || !res.otpauthUrl) {
        onCancel(res.error || 'Không tạo được mã QR. Vui lòng đăng nhập lại.');
        return;
      }
      setSecret(res.secret);
      setOtpauthUrl(res.otpauthUrl);
      setQr(await QRCode.toDataURL(res.otpauthUrl, { margin: 1, width: 440, errorCorrectionLevel: 'M' }));
    });
    return () => { alive = false; };
  }, [mode, challenge, onCancel]);

  const copy = async (text: string, what: string) => {
    try {
      await navigator.clipboard.writeText(text);
      setCopied(what);
      setTimeout(() => setCopied(''), 1800);
    } catch { /* clipboard blocked: the text stays visible */ }
  };

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError('');
    const value = code.trim();
    if (!useRecovery && !/^\d{6}$/.test(value)) { setError('Vui lòng nhập đủ 6 số.'); return; }
    if (useRecovery && value.replace(/[^A-Za-z0-9]/g, '').length < 12) { setError('Vui lòng nhập đủ mã khôi phục.'); return; }
    setBusy(true);
    const res = await finishMfaLogin(mode === 'setup' ? 'enable' : 'verify', challenge, useRecovery ? { recoveryCode: value } : { code: value }, phone, password);
    setBusy(false);
    if (!res.success) {
      setCode('');
      if (res.errorCode === 'AUTH_MFA_EXPIRED' as never) { onCancel(res.error); return; }
      setError(res.error || 'Mã xác thực không đúng.');
      return;
    }
    if (mode === 'setup' && res.recoveryCodes?.length) { setRecoveryCodes(res.recoveryCodes); return; }
    onDone();
  };

  if (recoveryCodes) {
    return (
      <div className="space-y-4">
        <div className="flex items-center gap-2.5 kit-text-primary">
          <ShieldCheck aria-hidden="true" size={20} />
          <h2 className="apple-title2 apple-strong">Mã khôi phục</h2>
        </div>
        <p className="apple-callout kit-text-secondary">Mỗi mã dùng được một lần khi không có điện thoại. Mã chỉ hiện lần này.</p>
        <ol className="liquid-panel-subtle grid grid-cols-2 gap-x-4 gap-y-2 rounded-2xl p-4 font-num text-[15px] font-semibold tracking-wide kit-text-primary">
          {recoveryCodes.map((c) => <li key={c} className="select-all">{c}</li>)}
        </ol>
        <button type="button" onClick={() => copy(recoveryCodes.join('\n'), 'codes')} className="soft-button min-h-11 w-full px-4 apple-control">
          <Copy aria-hidden="true" size={16} /> {copied === 'codes' ? 'Đã sao chép' : 'Sao chép tất cả'}
        </button>
        <button type="button" onClick={onDone} className="primary-button min-h-12 w-full px-4 apple-control">
          <span>Đã lưu, vào trang Developer</span>
          <ArrowRight aria-hidden="true" size={18} />
        </button>
      </div>
    );
  }

  return (
    <form onSubmit={submit} aria-busy={busy} className="space-y-4">
      <div className="flex items-center gap-2.5 kit-text-primary">
        <ShieldCheck aria-hidden="true" size={20} />
        <h2 className="apple-title2 apple-strong">{mode === 'setup' ? 'Bật xác thực 2 bước' : 'Xác thực 2 bước'}</h2>
      </div>

      {mode === 'setup' && (
        <div className="space-y-3">
          <p className="apple-callout kit-text-secondary">Quét mã bằng Google Authenticator hoặc ứng dụng Mật khẩu trên iPhone.</p>
          <div className="mx-auto flex h-[220px] w-[220px] items-center justify-center rounded-2xl bg-white p-2.5 shadow-sm">
            {qr ? <img src={qr} alt="Mã QR xác thực 2 bước" width={200} height={200} className="h-[200px] w-[200px]" /> : <span aria-hidden="true" className="ui-spinner h-6 w-6" />}
          </div>
          {secret && (
            <div className="liquid-panel-subtle rounded-2xl p-3">
              <span className="block text-[12px] font-medium kit-text-secondary">Khoá dự phòng</span>
              <div className="mt-1 flex items-center gap-2">
                <code className="min-w-0 flex-1 break-words font-num text-[14px] font-semibold tracking-wider kit-text-primary select-all">{secret.replace(/(.{4})/g, '$1 ').trim()}</code>
                <button type="button" onClick={() => copy(secret, 'secret')} aria-label="Sao chép khoá dự phòng" className="soft-button h-10 w-10 shrink-0 p-0">
                  <Copy aria-hidden="true" size={16} />
                </button>
              </div>
              {copied === 'secret' && <span role="status" className="mt-1 block text-[12px] kit-text-secondary">Đã sao chép</span>}
            </div>
          )}
          {otpauthUrl && (
            <a href={otpauthUrl} className="soft-button min-h-11 w-full px-4 apple-control sm:hidden">Mở ứng dụng xác thực trên máy này</a>
          )}
        </div>
      )}

      <div>
        <label htmlFor="mfa-code" className="mb-2 block apple-headline kit-text-primary">{useRecovery ? 'Mã khôi phục' : 'Mã 6 số'}</label>
        <input
          id="mfa-code"
          key={useRecovery ? 'recovery' : 'otp'}
          autoFocus
          required
          value={code}
          onChange={(e) => setCode(useRecovery ? e.target.value.toUpperCase().slice(0, 16) : e.target.value.replace(/\D/g, '').slice(0, 6))}
          inputMode={useRecovery ? 'text' : 'numeric'}
          autoComplete={useRecovery ? 'off' : 'one-time-code'}
          pattern={useRecovery ? undefined : '\\d{6}'}
          placeholder={useRecovery ? 'XXXX-XXXX-XXXX' : '••••••'}
          aria-describedby={error ? 'mfa-error' : undefined}
          className="kit-field min-h-12 w-full px-3.5 text-center font-num text-[22px] tracking-[0.35em]"
        />
      </div>

      {error && (
        <div id="mfa-error" role="alert" className="flex items-start gap-2 rounded-2xl border border-rose-200/80 bg-rose-50/90 p-3.5 text-sm text-rose-800 dark:border-rose-500/20 dark:bg-rose-950/70 dark:text-rose-200">
          <AlertCircle aria-hidden="true" size={17} className="mt-0.5 shrink-0" />
          <span>{error}</span>
        </div>
      )}

      <button type="submit" disabled={busy || (mode === 'setup' && !qr)} className="primary-button min-h-12 w-full px-4 apple-control">
        {busy && <span aria-hidden="true" className="ui-spinner h-4 w-4" />}
        <span>{mode === 'setup' ? 'Xác nhận và bật' : 'Xác nhận'}</span>
        {!busy && <ArrowRight aria-hidden="true" size={18} />}
      </button>

      <div className="flex flex-wrap items-center justify-between gap-2">
        {mode === 'verify' ? (
          <button type="button" onClick={() => { setUseRecovery(!useRecovery); setCode(''); setError(''); }} className="min-h-11 text-[13px] font-medium kit-text-primary underline-offset-4 hover:underline">
            {useRecovery ? 'Dùng mã 6 số' : 'Dùng mã khôi phục'}
          </button>
        ) : <span />}
        <button type="button" onClick={() => onCancel()} className="min-h-11 text-[13px] font-medium kit-text-secondary underline-offset-4 hover:underline">Quay lại</button>
      </div>
    </form>
  );
}
