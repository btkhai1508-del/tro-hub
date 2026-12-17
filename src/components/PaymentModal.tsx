import { useContactPhone, formatPhoneSpaced } from '../lib/paymentPortal';
import { useDialogFocus } from '../lib/useDialogFocus';
import React, { useState } from 'react';
import { X, Copy, Check, Clock3, ShieldCheck, Download, ImageDown, Lock } from './AppIcons';
import { useApp, transferContentFor, amountDueOf } from '../context/AppContext';
import { getCurrentMonthStr } from '../lib/utils';
import { saveQrToDevice } from '../lib/qrHelper';
import { usePaymentPortal, vietQrUrl } from '../lib/paymentPortal';
import { IconWallet3D, IconSecurity3D } from './Icons3D';

export function PaymentModal() {
  const contactPhone = useContactPhone();
  const { isPaymentModalOpen, closePaymentModal, activeInvoice, processPayment, profile, paymentGateStatus } = useApp();
  const [copiedField, setCopiedField] = useState<string | null>(null);
  const [isSuccess, setIsSuccess] = useState(false);
  // Two steps: the first tap only asks "đã chuyển xong chưa?"; the claim is sent on the second.
  const [askingConfirm, setAskingConfirm] = useState(false);
  const portal = usePaymentPortal();

  const dialogRef = useDialogFocus(Boolean(isPaymentModalOpen && activeInvoice), () => { setIsSuccess(false); setAskingConfirm(false); closePaymentModal(); });

  if (!isPaymentModalOpen || !activeInvoice) return null;

  const handleCopy = (text: string, field: string) => {
    navigator.clipboard.writeText(text);
    setCopiedField(field);
    setTimeout(() => setCopiedField(null), 2000);
  };

  const handleConfirm = () => {
    // The claim only marks the invoice "Chờ xác nhận": it turns "Đã đóng" when the money reaches the account
    // (SePay) or the manager confirms it, never from this button.
    processPayment(activeInvoice.id, 'qr');
    setAskingConfirm(false);
    setIsSuccess(true);
  };

  const handleClose = () => {
    setIsSuccess(false);
    setAskingConfirm(false);
    closePaymentModal();
  };

  const formatCurrency = (val: number) => {
    return val.toLocaleString('vi-VN');
  };

  // Nothing is drawn before the portal answered, so the old transfer format never flashes first.
  const portalLoaded = portal.loaded !== false;
  const transferContent = portalLoaded ? transferContentFor(activeInvoice, profile.room?.roomNumber || '203', portal.payPrefix) : '';
  const bankAccount = portal.accountNo;
  const bankName = portal.bankName;
  const accountHolder = portal.accountName;
  // A paid invoice shows no QR (a bank QR cannot be taken back once printed or saved).
  const qrUrl = transferContent && activeInvoice.status !== 'paid' ? vietQrUrl(portal, amountDueOf(activeInvoice), transferContent) : '';

  return (
    <div
      className="tahoe-dialog-overlay fixed inset-0 z-50 flex items-center justify-center p-3 sm:p-4 bg-slate-950/65 backdrop-blur-md duration-200"
      onClick={handleClose}
    >
      <div ref={dialogRef} tabIndex={-1} role="dialog" aria-modal="true" aria-labelledby="payment-dialog-title"
        className="tahoe-dialog kit-dialog w-full max-w-lg flex flex-col max-h-[92vh] overflow-hidden relative duration-200"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Sticky Modal Header with Close Button */}
        <div className="shrink-0 flex items-center justify-between px-6 pt-5 pb-4 border-b border-slate-100 dark:border-slate-800 bg-white/90 dark:bg-[#101726]/90 backdrop-blur-md z-20">
          <div className="flex items-center gap-3">
            <IconWallet3D size={38} className="shrink-0" />
            <div>
              <span className="type-label text-slate-400 dark:text-slate-400 block text-[10px]">Cổng thanh toán điện tử</span>
              <h2 id="payment-dialog-title" className="text-sm font-bold text-slate-900 dark:text-white leading-tight">
                Hóa đơn Tháng {activeInvoice.month}
              </h2>
            </div>
          </div>

          <button
            type="button"
            onClick={handleClose}
            className="w-9 h-9 rounded-full bg-slate-100 dark:bg-slate-800 hover:bg-slate-200 dark:hover:bg-slate-700 text-slate-600 dark:text-slate-300 hover:text-slate-900 dark:hover:text-white flex items-center justify-center transition-all cursor-pointer shadow-xs"
            aria-label="Đóng cửa sổ thanh toán"
          >
            <X size={18} className="stroke-[2.5]" />
          </button>
        </div>

        {/* Scrollable Body Content */}
        <div className="flex-1 overflow-y-auto p-5 sm:p-6 space-y-4">

          {isSuccess ? (
            /* Success Screen */
            <div className="p-4 text-center space-y-5 duration-300">
              <div className="w-16 h-16 mx-auto rounded-3xl bg-amber-50 dark:bg-amber-950/60 text-amber-600 dark:text-amber-400 flex items-center justify-center shadow-lg shadow-amber-500/15 border border-amber-100 dark:border-amber-800/50 icon-plate">
                <Clock3 size={34} className="stroke-[2.5]" />
              </div>

              <div>
                <span className="type-label text-amber-600 dark:text-amber-400">Chờ xác nhận</span>
                <h3 className="type-h3 text-slate-900 dark:text-white mt-1">Đã gửi báo chuyển khoản</h3>
                <p className="type-body text-slate-500 dark:text-slate-400 text-xs mt-1 max-w-xs mx-auto">
                  Hoá đơn chỉ chuyển sang Đã đóng khi tiền về tài khoản chủ trọ hoặc ban quản lý xác nhận.
                </p>
              </div>

              <div className="bg-slate-50/80 dark:bg-[#162032] border border-slate-100 dark:border-slate-800 rounded-2xl p-4 text-left space-y-2 text-xs">
                <div className="flex justify-between items-center">
                  <span className="text-slate-400 dark:text-slate-400">Kỳ thanh toán:</span>
                  <span className="font-semibold text-slate-800 dark:text-slate-200">Tháng {activeInvoice.month}</span>
                </div>
                <div className="flex justify-between items-center">
                  <span className="text-slate-400 dark:text-slate-400">Số tiền:</span>
                  <span className="font-bold text-slate-900 dark:text-white font-num">{formatCurrency(amountDueOf(activeInvoice))} ₫</span>
                </div>
                <div className="flex justify-between items-center">
                  <span className="text-slate-400 dark:text-slate-400">Hình thức:</span>
                  <span className="font-medium text-slate-800 dark:text-slate-200">Quét mã VietQR</span>
                </div>
                <div className="flex justify-between items-center">
                  <span className="text-slate-400 dark:text-slate-400">Trạng thái:</span>
                  <span className="font-semibold text-amber-700 dark:text-amber-300">Chờ tiền về</span>
                </div>
              </div>

              <button
                type="button"
                onClick={handleClose}
                className="w-full primary-button py-3 text-center text-sm font-semibold cursor-pointer"
              >
                Đóng
              </button>
            </div>
          ) : (
            <>
              {/* Payment Card Banner */}
              <div className="relative rounded-[24px] overflow-hidden p-5 text-white shadow-[6px_6px_20px_rgba(15,23,42,0.18)] bg-gradient-to-br from-slate-900 via-slate-850 to-slate-950 border border-white/20">
                {/* Background ambient lighting */}
                <div className="absolute top-0 right-0 w-44 h-44 bg-gradient-to-br from-indigo-500/20 via-purple-500/15 to-transparent rounded-full blur-[35px] pointer-events-none" />
                <div className="absolute bottom-0 left-0 w-36 h-36 bg-emerald-500/10 rounded-full blur-[30px] pointer-events-none" />

                <div className="relative z-10 space-y-4">
                  <div className="flex items-center justify-between">
                    <div>
                      <span className="text-[10px] uppercase tracking-wider text-slate-400 font-medium block">Hóa đơn căn hộ</span>
                      <p className="font-bold text-sm text-white tracking-wide mt-1">{profile.room.roomNumber} - {profile.room.building}</p>
                    </div>
                    <span className="px-2 py-0.5 rounded-full text-[10px] font-bold bg-white/10 text-emerald-300 border border-white/15 font-num">
                      Hạn: {activeInvoice.dueDate}
                    </span>
                  </div>

                  <div>
                    <span className="text-[10px] text-slate-400 uppercase tracking-wider block">Price Total / Tổng thanh toán</span>
                    <div className="type-h1 text-white font-num font-bold tracking-tight mt-1 flex items-baseline gap-1">
                      {formatCurrency(amountDueOf(activeInvoice))}
                      <span className="text-sm font-normal text-slate-400">₫</span>
                    </div>
                  </div>

                  <div className="pt-2 border-t border-white/10 flex items-center justify-between text-[11px] text-slate-300">
                    <div>
                      <span className="text-[9px] uppercase tracking-wider text-slate-400 block">Người thụ hưởng</span>
                      <span className="font-medium text-white">{profile.name}</span>
                    </div>
                    <div className="text-right">
                      <span className="text-[9px] uppercase tracking-wider text-slate-400 block">Kỳ thanh toán</span>
                      <span className="font-mono text-white font-medium">T{activeInvoice.month}</span>
                    </div>
                  </div>
                </div>
              </div>

              {/* Payment Gate Closed Warning OR QR Payment Details */}
              {paymentGateStatus === 'STOP' ? (
                <div className="bg-amber-50 dark:bg-amber-950/40 border border-amber-200 dark:border-amber-800/60 rounded-2xl p-5 text-center space-y-3 duration-200">
                  <img
                    src="/lock.svg"
                    alt="Cổng thanh toán đang tạm đóng"
                    className="w-24 h-24 sm:w-28 sm:h-28 mx-auto mb-2 shrink-0 select-none pointer-events-none"
                  />
                  <div>
                    <h3 className="text-base font-bold text-slate-900 dark:text-white">
                      Cổng thanh toán đang tạm đóng
                    </h3>
                    <p className="text-xs text-slate-600 dark:text-slate-400 mt-1 max-w-sm mx-auto leading-relaxed">
                      Ban Quản Lý đang tạm khóa cổng thanh toán QR cho kỳ Tháng {activeInvoice.month}. Quý cư dân vui lòng không quét mã chuyển khoản trong thời gian này.
                    </p>
                  </div>

                  <div className="bg-white dark:bg-slate-900 rounded-xl p-3 border border-amber-200/60 dark:border-amber-900/40 text-left space-y-2 text-xs">
                    <div className="flex justify-between items-center">
                      <span className="text-slate-500">Ban Quản Lý:</span>
                      <span className="font-bold text-slate-900 dark:text-white">Bùi Trung Khải</span>
                    </div>
                    <div className="flex justify-between items-center">
                      <span className="text-slate-500">SĐT hỗ trợ:</span>
                      <button
                        type="button"
                        onClick={() => handleCopy(contactPhone, 'gate-modal-phone')}
                        className="font-bold font-num text-slate-900 dark:text-white hover:text-indigo-600 flex items-center gap-1 cursor-pointer"
                        title="Sao chép SĐT"
                      >
                        <span>{formatPhoneSpaced(contactPhone)}</span>
                        {copiedField === 'gate-modal-phone' ? (
                          <span className="text-[9px] text-emerald-600 font-bold bg-emerald-50 px-1 py-0 rounded">Đã chép</span>
                        ) : (
                          <Copy size={12} className="text-slate-400" />
                        )}
                      </button>
                    </div>
                  </div>

                  <div className="flex gap-2 pt-1">
                    <a
                      href={`https://zalo.me/${contactPhone}`}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="flex-1 py-3 rounded-xl bg-[#0068FF] hover:bg-[#0055d4] text-white text-xs font-bold flex items-center justify-center transition-all cursor-pointer"
                    >
                      Nhắn tin Zalo với Quản lý
                    </a>
                    <button
                      type="button"
                      onClick={handleClose}
                      className="px-4 py-3 rounded-xl bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-300 text-xs font-semibold hover:bg-slate-200 cursor-pointer"
                    >
                      Đóng
                    </button>
                  </div>
                </div>
              ) : (
                /* QR Payment Details */
                <div className="space-y-3 duration-200">
                  <div className="bg-slate-50/80 dark:bg-[#162032] border border-slate-200/80 dark:border-slate-800 rounded-2xl p-4 flex flex-col sm:flex-row items-center gap-4">

                    {/* QR Code Container */}
                    <div className="bg-white p-3 rounded-2xl shadow-sm border border-slate-200/90 dark:border-slate-700 shrink-0 text-center flex flex-col items-center">
                      {qrUrl ? (
                        <img
                          src={qrUrl}
                          alt="Mã VietQR MB Bank"
                          className="w-32 h-auto rounded-lg object-contain mx-auto"
                        />
                      ) : (
                        <div className="w-32 h-32 rounded-lg bg-slate-100 flex items-center justify-center text-xs text-slate-400">
                          Đang tạo mã QR...
                        </div>
                      )}
                      <span className="text-[10px] text-emerald-600 font-bold block mt-1">Mã VietQR MB Bank</span>
                      <div className="mt-2 flex flex-col gap-1 w-full">
                        <button
                          type="button"
                          onClick={() => qrUrl && saveQrToDevice(qrUrl, `VietQR_PhongLan_${transferContent}.png`)}
                          disabled={!qrUrl}
                          className="py-2 px-2 rounded-lg bg-black hover:bg-neutral-900 text-white text-[10px] font-semibold flex items-center justify-center gap-1 shadow-2xs transition-all cursor-pointer"
                        >
                          <ImageDown size={12} />
                          <span>Lưu ảnh QR</span>
                        </button>
                      </div>
                    </div>

                    {/* Bank Transfer Specs */}
                    <div className="flex-1 w-full space-y-2 text-xs">
                      <div>
                        <span className="text-slate-400 block text-[11px]">Ngân hàng thụ hưởng:</span>
                        <span className="font-semibold text-slate-800 dark:text-slate-200 text-[11px]">{bankName}</span>
                      </div>

                      <div className="flex items-center justify-between bg-white dark:bg-slate-800 px-3 py-2 rounded-xl border border-slate-200/90 dark:border-slate-700 shadow-2xs">
                        <div>
                          <span className="text-[9px] uppercase tracking-wider text-slate-400 block font-medium">Số tài khoản</span>
                          <span className="font-mono text-xs font-bold text-slate-900 dark:text-white">{bankAccount}</span>
                        </div>
                        <button
                          type="button"
                          onClick={() => handleCopy(bankAccount, 'account')}
                          className="text-slate-600 dark:text-slate-300 hover:text-slate-900 dark:hover:text-white px-2 py-1 rounded-md hover:bg-slate-100 dark:hover:bg-slate-700 transition-colors flex items-center gap-1 text-[11px] font-semibold cursor-pointer"
                        >
                          {copiedField === 'account' ? <Check size={14} className="text-emerald-600" /> : <Copy size={14} />}
                          <span>{copiedField === 'account' ? 'Đã chép' : 'Sao chép'}</span>
                        </button>
                      </div>

                      <div className="flex items-center justify-between bg-white dark:bg-slate-800 px-3 py-2 rounded-xl border border-slate-200/90 dark:border-slate-700 shadow-2xs">
                        <div>
                          <span className="text-[9px] uppercase tracking-wider text-slate-400 block font-medium">Nội dung CK</span>
                          <span className="font-mono text-xs font-bold text-indigo-600 dark:text-indigo-400">{transferContent || '…'}</span>
                        </div>
                        <button
                          type="button"
                          onClick={() => transferContent && handleCopy(transferContent, 'content')}
                          className="text-slate-600 dark:text-slate-300 hover:text-slate-900 dark:hover:text-white px-2 py-1 rounded-md hover:bg-slate-100 dark:hover:bg-slate-700 transition-colors flex items-center gap-1 text-[11px] font-semibold cursor-pointer"
                        >
                          {copiedField === 'content' ? <Check size={14} className="text-emerald-600" /> : <Copy size={14} />}
                          <span>{copiedField === 'content' ? 'Đã chép' : 'Sao chép'}</span>
                        </button>
                      </div>
                    </div>
                  </div>

                  {askingConfirm ? (
                    <div role="alertdialog" aria-label="Xác nhận đã chuyển khoản" className="rounded-2xl border border-amber-300/70 bg-amber-50 dark:bg-amber-950/40 dark:border-amber-700/60 p-4 space-y-3">
                      <p className="text-sm font-semibold text-amber-900 dark:text-amber-100">Bạn đã chuyển khoản xong chưa?</p>
                      <p className="text-xs text-amber-800 dark:text-amber-200">Chỉ bấm khi ngân hàng đã báo chuyển thành công. Hoá đơn sẽ ở trạng thái Chờ xác nhận cho tới khi tiền về.</p>
                      <div className="flex gap-2">
                        <button type="button" onClick={() => setAskingConfirm(false)} className="min-h-11 flex-1 rounded-xl border border-slate-300 dark:border-slate-600 text-sm font-semibold text-slate-700 dark:text-slate-200 cursor-pointer">Chưa chuyển</button>
                        <button type="button" onClick={handleConfirm} className="min-h-11 flex-1 primary-button text-sm font-bold cursor-pointer">Đã chuyển xong</button>
                      </div>
                    </div>
                  ) : (
                    <button
                      type="button"
                      onClick={() => setAskingConfirm(true)}
                      className="w-full primary-button py-4 text-sm flex items-center justify-center gap-2 shadow-sm font-bold cursor-pointer"
                    >
                      <ShieldCheck size={17} />
                      <span>Tôi đã chuyển khoản</span>
                    </button>
                  )}
                </div>
              )}

              {/* Exit Link */}
              <div className="text-center pt-1">
                <button
                  type="button"
                  onClick={handleClose}
                  className="text-xs text-slate-400 hover:text-slate-700 dark:hover:text-slate-200 font-medium py-1 px-3 rounded-lg hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors cursor-pointer"
                >
                  Hủy và quay lại
                </button>
              </div>
            </>
          )}

        </div>
      </div>

    </div>
  );
}
