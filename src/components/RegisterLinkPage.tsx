import React, { useEffect, useState } from 'react';
import { useNavigate, useParams } from 'react-router-dom';
import { AlertCircle, ArrowRight, Clock, Lock } from './AppIcons';
import { IconHome3D } from './Icons3D';
import { Background } from './Background';
import { PhoneHint } from './PhoneHint';
import { WORKER_API_URL } from '../lib/api';
import { normalizeVnPhone, phoneProblem } from '../lib/phone';
import { OFFLINE_MESSAGE, useOnline } from '../lib/online';

/**
 * Resident registration through the link a landlord (or the house manager) sent: house and room come from
 * the link and cannot be changed here. No session is involved (plain fetch, no Authorization header), and
 * the account still waits for the landlord's approval.
 */
type LinkInfo = { houseName: string; room: string; expiresAt: number };
type State =
  | { kind: 'loading' }
  | { kind: 'error'; message: string }
  | { kind: 'ready'; link: LinkInfo }
  | { kind: 'done'; link: LinkInfo; name: string; phone: string };

const endpoint = (token: string) => `${WORKER_API_URL}/api/public/register-link/${encodeURIComponent(token)}`;

export function RegisterLinkPage() {
  const { token = '' } = useParams();
  const navigate = useNavigate();
  const online = useOnline();
  const [state, setState] = useState<State>({ kind: 'loading' });
  const [name, setName] = useState('');
  const [phone, setPhone] = useState('');
  const [gender, setGender] = useState('');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [confirm, setConfirm] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (!online) return;
    let alive = true;
    setState({ kind: 'loading' });
    fetch(endpoint(token), { credentials: 'omit', cache: 'no-store' })
      .then(async (res) => ({ res, body: await res.json().catch(() => null) }))
      .then(({ res, body }) => {
        if (!alive) return;
        if (res.ok && body?.success) setState({ kind: 'ready', link: { houseName: body.houseName, room: body.room, expiresAt: body.expiresAt } });
        else setState({ kind: 'error', message: body?.error || 'Link đăng ký không còn hiệu lực. Vui lòng liên hệ chủ trọ để được gửi link mới.' });
      })
      .catch(() => alive && setState({ kind: 'error', message: OFFLINE_MESSAGE }));
    return () => { alive = false; };
  }, [token, online]);

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (state.kind !== 'ready') return;
    setError('');
    if (!online) { setError(OFFLINE_MESSAGE); return; }
    if (!gender) { setError('Vui lòng chọn giới tính.'); return; }
    const problem = phoneProblem(phone);
    if (problem) { setError(problem); return; }
    if (password.length < 6) { setError('Mật khẩu cần ít nhất 6 ký tự.'); return; }
    if (password !== confirm) { setError('Mật khẩu nhập lại không khớp.'); return; }
    setBusy(true);
    const cleanPhone = normalizeVnPhone(phone);
    try {
      const res = await fetch(endpoint(token), {
        method: 'POST',
        credentials: 'omit',
        cache: 'no-store',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ name: name.trim(), phone: cleanPhone, gender, email: email.trim(), password }),
      });
      const body = await res.json().catch(() => null);
      if (res.ok && body?.success) {
        setState({ kind: 'done', link: state.link, name: name.trim(), phone: cleanPhone });
      } else if (res.status === 410 || body?.errorCode === 'LINK_INVALID') {
        setState({ kind: 'error', message: body?.error || 'Link đăng ký không còn hiệu lực.' });
      } else {
        setError(body?.error || 'Chưa gửi được đăng ký. Vui lòng thử lại.');
      }
    } catch {
      setError(OFFLINE_MESSAGE);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="kit-auth-shell relative isolate flex min-h-svh items-center justify-center px-3 py-6 sm:px-8 sm:py-10">
      <Background login />
      <div className="kit-login-window liquid-panel auth-panel relative z-10 mx-auto w-full max-w-[560px] overflow-hidden">
        <div className="kit-window-toolbar border-b-0 flex min-h-[76px] items-center gap-3 px-5 py-4 sm:px-7">
          <span aria-hidden="true" className="flex h-10 w-10 shrink-0 items-center justify-center">
            <IconHome3D size={56} />
          </span>
          <div className="min-w-0">
            <span className="block apple-title2 apple-strong kit-text-primary">Trọ-Hub</span>
            <span className="block apple-callout kit-text-secondary">Hệ sinh thái nhà trọ</span>
          </div>
        </div>

        <div className="kit-login-body px-5 pb-7 pt-6 sm:px-7 sm:pb-8 sm:pt-7">
          {!online && (
            <div role="alert" className="mb-4 flex items-start gap-2 rounded-2xl border border-amber-200/80 bg-amber-50/90 p-3.5 text-sm font-medium text-amber-900 dark:border-amber-500/20 dark:bg-amber-950/60 dark:text-amber-200">
              <AlertCircle aria-hidden="true" size={17} className="mt-0.5 shrink-0" />
              <span>{OFFLINE_MESSAGE}</span>
            </div>
          )}

          {state.kind === 'loading' && online && (
            <div role="status" className="flex items-center justify-center gap-2 py-10 apple-body kit-text-secondary">
              <span aria-hidden="true" className="ui-spinner h-5 w-5" /> Đang mở link đăng ký…
            </div>
          )}

          {state.kind === 'error' && (
            <div className="space-y-4">
              <h1 className="apple-title1 apple-strong kit-text-primary">Không mở được link</h1>
              <div role="alert" className="flex items-start gap-2 rounded-2xl border border-rose-200/80 bg-rose-50/90 p-3.5 text-sm text-rose-800 dark:border-rose-500/20 dark:bg-rose-950/70 dark:text-rose-200">
                <AlertCircle aria-hidden="true" size={17} className="mt-0.5 shrink-0" />
                <span className="leading-relaxed">{state.message}</span>
              </div>
              <button type="button" onClick={() => navigate('/login', { replace: true })} className="soft-button min-h-12 w-full px-4 apple-control">Về trang đăng nhập</button>
            </div>
          )}

          {state.kind === 'ready' && (
            <form onSubmit={submit} aria-busy={busy} aria-describedby={error ? 'reg-link-error' : undefined} className="space-y-4">
              <div className="mb-2">
                <h1 className="apple-large-title apple-strong kit-text-primary">Đăng ký cư dân</h1>
                <p className="mt-2 apple-body kit-text-secondary">Chủ trọ sẽ duyệt tài khoản sau khi bạn gửi.</p>
              </div>

              <div className="grid grid-cols-1 gap-4 sm:grid-cols-[minmax(0,1.35fr)_minmax(0,1fr)_auto]">
                <div className="min-w-0">
                  <label htmlFor="reg-link-name" className="mb-2 block apple-headline kit-text-primary">Họ và tên</label>
                  <input id="reg-link-name" type="text" autoComplete="name" required value={name} onChange={(e) => setName(e.target.value)} className="kit-field min-h-12 w-full px-3.5" />
                </div>
                <div className="min-w-0">
                  <label htmlFor="reg-link-phone" className="mb-2 block apple-headline kit-text-primary">Số điện thoại</label>
                  <input id="reg-link-phone" type="tel" inputMode="tel" autoComplete="tel" required value={phone} onChange={(e) => setPhone(e.target.value)} className="kit-field min-h-12 w-full px-3.5 font-num" />
                  <PhoneHint value={phone} />
                </div>
                <div className="min-w-0">
                  <span id="reg-link-gender" className="mb-2 block apple-headline kit-text-primary">Giới tính</span>
                  <div role="group" aria-labelledby="reg-link-gender" className="kit-segmented grid grid-cols-2 gap-1 p-1">
                    {['Nam', 'Nữ'].map((option) => (
                      <button key={option} type="button" aria-pressed={gender === option} onClick={() => setGender(option)}
                        className={`kit-segment min-h-10 px-3 apple-body font-medium ${gender === option ? 'kit-segment-active' : ''}`}>
                        {option}
                      </button>
                    ))}
                  </div>
                </div>
              </div>

              <div className="grid grid-cols-[minmax(0,1fr)_5.75rem] gap-4 sm:grid-cols-2">
                <div className="min-w-0">
                  <label htmlFor="reg-link-house" className="mb-2 block apple-headline kit-text-primary">Căn trọ</label>
                  <div className="relative flex items-center">
                    <input id="reg-link-house" readOnly aria-readonly="true" title={state.link.houseName} value={state.link.houseName} className="kit-field min-h-12 w-full cursor-not-allowed pl-3.5 pr-10 opacity-80" />
                    <Lock aria-hidden="true" size={16} className="pointer-events-none absolute right-3.5 kit-text-secondary" />
                  </div>
                </div>
                <div className="min-w-0">
                  <label htmlFor="reg-link-room" className="mb-2 block apple-headline kit-text-primary">Số phòng</label>
                  <div className="relative flex items-center">
                    <input id="reg-link-room" readOnly aria-readonly="true" value={state.link.room} className="kit-field min-h-12 w-full cursor-not-allowed pl-3.5 pr-9 font-num opacity-80" />
                    <Lock aria-hidden="true" size={16} className="pointer-events-none absolute right-3.5 kit-text-secondary" />
                  </div>
                </div>
              </div>

              <div>
                <label htmlFor="reg-link-email" className="mb-2 block apple-headline kit-text-primary">Email (tùy chọn)</label>
                <input id="reg-link-email" type="email" autoComplete="email" value={email} onChange={(e) => setEmail(e.target.value)} className="kit-field min-h-12 w-full px-3.5" />
              </div>

              <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
                <div className="min-w-0">
                  <label htmlFor="reg-link-password" className="mb-2 block apple-headline kit-text-primary">Mật khẩu</label>
                  <input id="reg-link-password" type="password" minLength={6} autoComplete="new-password" required value={password} onChange={(e) => setPassword(e.target.value)} className="kit-field min-h-12 w-full px-3.5" />
                </div>
                <div className="min-w-0">
                  <label htmlFor="reg-link-confirm" className="mb-2 block apple-headline kit-text-primary">Nhập lại mật khẩu</label>
                  <input id="reg-link-confirm" type="password" autoComplete="new-password" required value={confirm} onChange={(e) => setConfirm(e.target.value)} className="kit-field min-h-12 w-full px-3.5" />
                </div>
              </div>

              {error && (
                <div id="reg-link-error" role="alert" className="flex items-start gap-2 rounded-2xl border border-rose-200/80 bg-rose-50/90 p-3.5 text-sm text-rose-800 dark:border-rose-500/20 dark:bg-rose-950/70 dark:text-rose-200">
                  <AlertCircle aria-hidden="true" size={17} className="mt-0.5 shrink-0" />
                  <span className="leading-relaxed">{error}</span>
                </div>
              )}

              <button type="submit" disabled={busy || !online} className="primary-button min-h-12 w-full px-4 py-3 apple-control">
                {busy && <span aria-hidden="true" className="ui-spinner h-4 w-4 shrink-0" />}
                <span>{busy ? 'Đang gửi…' : 'Gửi đăng ký'}</span>
                {!busy && <ArrowRight aria-hidden="true" size={17} className="shrink-0" />}
              </button>
            </form>
          )}

          {state.kind === 'done' && (
            <div className="space-y-5 py-1 text-center">
              <div aria-hidden="true" className="mx-auto flex h-14 w-14 items-center justify-center rounded-2xl border border-amber-200/60 bg-amber-50 text-amber-700 dark:border-amber-500/20 dark:bg-amber-950/60 dark:text-amber-200">
                <Clock size={28} />
              </div>
              <div>
                <span className="mb-2 inline-block rounded-full bg-amber-100/80 px-3 py-1 text-[13px] font-medium text-amber-900 dark:bg-amber-950/60 dark:text-amber-200">Đang chờ chủ trọ duyệt</span>
                <h1 className="apple-title2 apple-strong kit-text-primary">Đã gửi đăng ký</h1>
              </div>
              <dl className="liquid-panel-subtle space-y-3 rounded-2xl p-4 text-left apple-body">
                <div className="flex flex-wrap justify-between gap-x-4 gap-y-1"><dt className="kit-text-secondary">Họ và tên</dt><dd className="break-all font-medium kit-text-primary">{state.name}</dd></div>
                <div className="flex flex-wrap justify-between gap-x-4 gap-y-1"><dt className="kit-text-secondary">Số điện thoại</dt><dd className="font-num font-medium kit-text-primary">{state.phone}</dd></div>
                <div className="flex flex-wrap justify-between gap-x-4 gap-y-1"><dt className="kit-text-secondary">Căn trọ</dt><dd className="break-all font-medium kit-text-primary">{state.link.houseName}</dd></div>
                <div className="flex flex-wrap justify-between gap-x-4 gap-y-1"><dt className="kit-text-secondary">Số phòng</dt><dd className="font-num font-medium kit-text-primary">{state.link.room}</dd></div>
              </dl>
              <p className="apple-callout kit-text-secondary">Khi được duyệt, bạn đăng nhập bằng số điện thoại và mật khẩu vừa tạo.</p>
              <button type="button" onClick={() => navigate('/login', { replace: true })} className="primary-button min-h-12 w-full px-4 apple-control">Về trang đăng nhập</button>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
