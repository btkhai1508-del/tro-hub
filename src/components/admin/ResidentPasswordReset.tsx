import { useState } from 'react';
import { createPortal } from 'react-dom';
import { useDialogFocus } from '../../lib/useDialogFocus';
import { Check, Copy } from '../AppIcons';
import { workerCall } from './workerAdmin';

export interface ResetTarget { residentId: number; houseId: string; name: string }

/**
 * Staff resets a resident's password (worker mode): confirm, then the Worker answers with a 6-digit temporary
 * password, shown here once. Closing the dialog forgets it.
 */
export function ResidentPasswordReset({ target, onClose }: { target: ResetTarget; onClose: () => void }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [password, setPassword] = useState('');
  const [copied, setCopied] = useState<'' | 'ok' | 'fail'>('');
  const close = () => { if (!busy) { setPassword(''); onClose(); } };
  const dialogRef = useDialogFocus(true, close);

  const confirm = async () => {
    setBusy(true);
    setError('');
    const res = await workerCall<{ password: string }>(`/api/admin/residents/${encodeURIComponent(String(target.residentId))}/reset-password`, {
      method: 'POST',
      body: JSON.stringify({ houseId: target.houseId }),
    });
    setBusy(false);
    if (res.ok && res.data?.password) setPassword(res.data.password);
    else setError(res.error || 'Chưa đặt lại được mật khẩu. Vui lòng thử lại.');
  };

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(password);
      setCopied('ok');
    } catch {
      setCopied('fail');
    }
  };

  return createPortal(
    <div className="tahoe-dialog-overlay fixed inset-0 z-[1000] flex items-center justify-center bg-black/50 p-4" onClick={close}>
      <div
        ref={dialogRef}
        tabIndex={-1}
        role="alertdialog"
        aria-modal="true"
        aria-labelledby="reset-password-title"
        onClick={(e) => e.stopPropagation()}
        className="tahoe-dialog kit-dialog w-full max-w-md p-5 sm:p-6"
      >
        {!password ? (
          <>
            <h2 id="reset-password-title" className="apple-title2 font-semibold kit-text-primary break-words">Đặt lại mật khẩu cho {target.name}?</h2>
            <p className="apple-callout kit-text-secondary mt-2">Mật khẩu cũ sẽ hết hiệu lực.</p>
            {error && <p role="alert" className="mt-3 rounded-xl bg-rose-50 p-3 text-sm font-medium text-rose-700 dark:bg-rose-950/50 dark:text-rose-300">{error}</p>}
            <div className="mt-5 flex gap-2.5">
              <button type="button" onClick={close} disabled={busy} className="soft-button min-h-11 flex-1 px-4">Huỷ</button>
              <button type="button" onClick={confirm} disabled={busy} aria-busy={busy} className="primary-button min-h-11 flex-1 px-4">
                {busy ? 'Đang đặt lại…' : 'Đặt lại'}
              </button>
            </div>
          </>
        ) : (
          <>
            <h2 id="reset-password-title" className="apple-title2 font-semibold kit-text-primary">Mật khẩu tạm</h2>
            <p className="apple-body kit-text-primary mt-1 font-medium break-words">{target.name}</p>
            <div className="mt-4 flex items-center gap-2">
              <output aria-label="Mật khẩu tạm" className="flex-1 select-all rounded-2xl bg-neutral-100 px-4 py-3 text-center font-num text-[28px] font-bold tracking-[0.3em] text-neutral-950 dark:bg-neutral-800 dark:text-white">
                {password}
              </output>
              <button type="button" onClick={copy} aria-label="Sao chép mật khẩu tạm" className="soft-button flex h-14 w-14 shrink-0 items-center justify-center">
                {copied === 'ok' ? <Check size={20} /> : <Copy size={20} />}
              </button>
            </div>
            <p role="status" className="mt-2 min-h-5 apple-callout kit-text-secondary">
              {copied === 'ok' ? 'Đã sao chép.' : copied === 'fail' ? 'Chưa sao chép được, hãy chép tay.' : ''}
            </p>
            <p className="apple-callout kit-text-primary mt-1">Cư dân sẽ phải đổi mật khẩu khi đăng nhập.</p>
            <button type="button" onClick={close} className="primary-button mt-5 min-h-11 w-full px-4">Đóng</button>
          </>
        )}
      </div>
    </div>,
    document.body
  );
}
