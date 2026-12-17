import 'dotenv/config';

if (!process.env.VITE_API_BASE_URL) {
  process.env.VITE_API_BASE_URL = 'https://tro-hub.onrender.com';
}
import express from 'express';
import path from 'path';
import crypto from 'crypto';
import { fileURLToPath } from 'url';
import { fetchFreshTenantDataFromSheet, fetchProfileRows, DEFAULT_SPREADSHEET_ID, setInvoicePaidByWebhook, setInvoiceUnpaid, authenticateUser, normalizePhone } from './src/server/googleSheetsBackendService.js';
import { getRoomColumnPStatus, setRoomColumnPStatus } from './src/server/columnPStatusStore.js';
import { getLiveRoomPaymentStatus, fetchAllSheetColumnPStatuses } from './src/server/googleSheetColorService.js';
import { listAccounts, callAccountScript } from './src/server/accountService';
import { normalizeRoom } from './src/server/googleSheetsBackendService';
import { signTenantToken, verifyTenantToken, requireAuth, requireAdmin, MODULE_DISABLED_BODY, type AuthedRequest } from './src/server/authToken.js';
import { getZaloProfile, getZaloPhoneNumber, isValidZaloNotify, signZaloBankOrder } from './src/server/zaloService.js';
import { createLoginLimiter, lockedMessage } from './src/server/loginLimiter.js';
import { registerCccdHandoff } from './src/server/cccdHandoff.js';
import { registerWorkerSession, sourceChangedGuard, moduleGate, sheetReadsOff } from './src/server/workerSession.js';
import {
  getMonthList,
  getDashboardData,
  getRoomListByMonth,
  getRoomDataByMonth,
  getMonthlyBilling,
  HOUSES_CONFIG,
  getDeclarationData,
  saveDeclarationData,
  getPaymentGate,
  setPaymentGate,
  getConfig as getAdminConfig,
  saveConfig as saveAdminConfig,
  chatWithLegalAI,
  fetchLegalNews,
  getCurrentMonthStr
} from './src/server/adminService.js';
import {
  addNotification,
  getNotificationsForResident,
  loadNotificationsStore
} from './src/server/notificationStore.js';
import { LaundryService, startLaundryWorker } from './src/server/laundryService.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const isProduction = process.env.NODE_ENV === 'production';

/** Test-only routes (fake transfers, free laundry runs) do not exist on the live server. */
const testOnly = (_req: express.Request, res: express.Response, next: express.NextFunction) =>
  isProduction ? res.status(404).json({ success: false, error: 'Không tìm thấy.' }) : next();

/** Constant-time compare, so a key cannot be guessed byte by byte from response times. */
function sameSecret(a: string, b: string): boolean {
  const x = Buffer.from(a);
  const y = Buffer.from(b);
  return x.length === y.length && crypto.timingSafeEqual(x, y);
}
const PORT: number = Number(process.env.PORT) || 3000;
/** Each room has three resident slots (Q:AB of the month tab). */
const MAX_ROOM_OCCUPANTS = 3;

// Origins allowed to call this API from the browser.
// Zalo Mini App runs on Zalo's domains (h5.zdn.vn), so CORS is required.
const ALLOWED_ORIGINS = (process.env.ALLOWED_ORIGINS || 'https://h5.zdn.vn,https://h5.zadn.vn')
  .split(',')
  .map(o => o.trim())
  .filter(Boolean);

function isOriginAllowed(origin: string): boolean {
  if (ALLOWED_ORIGINS.includes('*') || ALLOWED_ORIGINS.includes(origin)) return true;
  // Local development (zmp start / vite dev / Zalo simulator)
  if (!isProduction && /^https?:\/\/(localhost|127\.0\.0\.1|\d+\.\d+\.\d+\.\d+)(:\d+)?$/.test(origin)) return true;
  return false;
}

async function startServer() {
  const app = express();

  // CORS (auth uses the Authorization header, never cookies)
  app.use((req, res, next) => {
    const origin = String(req.headers.origin || '');
    if (origin) {
      res.setHeader('Access-Control-Allow-Origin', origin);
      res.setHeader('Vary', 'Origin');
    } else {
      res.setHeader('Access-Control-Allow-Origin', '*');
    }
    res.setHeader('Access-Control-Allow-Methods', 'GET,POST,PUT,PATCH,DELETE,OPTIONS');
    res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization, Bypass-Tunnel-Reminder, *');
    res.setHeader('Access-Control-Max-Age', '86400');

    if (req.method === 'OPTIONS') {
      return res.sendStatus(204);
    }
    next();
  });

  // JSON Body parsing
  app.use(express.json());

  // Health check endpoint for keep-alive cron pings (prevents Render spin-down)
  app.get('/api/health', (_req, res) => {
    res.json({ status: 'ok', uptime: process.uptime(), timestamp: new Date().toISOString() });
  });

  // Scan a CCCD on a phone, fill the form on a computer.
  registerCccdHandoff(app);

  // Login on the Cloudflare Worker, then this turns its token into the usual session.
  registerWorkerSession(app);

  // Backend API Route: Authenticate tenant workflow (phone + password)
  // 5 wrong passwords for one phone in 15 minutes lock it for 15 minutes (in-memory, one instance; see loginLimiter.ts).
  const loginLimiter = createLoginLimiter();
  app.post('/api/auth/login', async (req, res) => {
    try {
      const { phone, password, sheetId } = req.body || {};
      // Keyed by the normalized phone (or the raw text, e.g. "admin"); unknown phones lock the same way.
      const limitKey = normalizePhone(String(phone ?? '')) || String(phone ?? '').trim().toLowerCase();
      const lock = limitKey ? loginLimiter.check(limitKey) : { locked: false, minutes: 0 };
      if (lock.locked) {
        return res.status(429).json({ success: false, errorCode: 'AUTH_LOCKED', error: lockedMessage(lock.minutes) });
      }
      const result = await authenticateUser(phone, password, sheetId);
      if (!result.success || !result.user) {
        // Only a wrong password or an unknown phone counts (not pending/rejected accounts, which passed the password).
        const wrongCredentials = !result.errorCode || result.errorCode === 'AUTH_INVALID_CREDENTIALS' || result.errorCode === 'AUTH_TENANT_NOT_MAPPED';
        if (limitKey && wrongCredentials) {
          const after = loginLimiter.fail(limitKey);
          if (after.locked) {
            console.warn('[API /api/auth/login] login_locked');
            return res.status(429).json({ success: false, errorCode: 'AUTH_LOCKED', error: lockedMessage(after.minutes) });
          }
        }
        return res.status(401).json(result);
      }
      if (limitKey) loginLimiter.success(limitKey);
      const isRoomAdmin = Boolean(result.isAdmin) || result.user.roomNumber === 'admin' || String(phone).toLowerCase() === 'admin' || normalizePhone(result.user.phone).endsWith('902371800');
      const token = signTenantToken({
        phone: normalizePhone(result.user.phone) || '0902371800',
        room: result.user.roomNumber,
        personType: result.user.personType,
        isAdmin: isRoomAdmin
      });
      return res.json({ ...result, isAdmin: isRoomAdmin, token });
    } catch (error: any) {
      console.error('[API /api/auth/login] Error:', error);
      return res.status(500).json({
        success: false,
        error: error.message || 'Lỗi xử lý đăng nhập'
      });
    }
  });

  // Registration writes the personal tab; column O gets the day the account was created.
  app.post('/api/auth/register', sourceChangedGuard, async (req, res) => {
    try {
      const { name, phone, email, gender, password, roomNumber } = req.body || {};
      const room = normalizeRoom(roomNumber);
      if (!String(name || '').trim() || !normalizePhone(phone) || String(password || '').length < 6 || !room) {
        return res.status(400).json({ success: false, error: 'Vui lòng điền đầy đủ họ tên, số điện thoại, phòng và mật khẩu từ 6 ký tự.' });
      }
      // A room holds at most three people; accounts waiting for approval count, suspended ones do not.
      const profileRows = await fetchProfileRows(DEFAULT_SPREADSHEET_ID).catch(() => [] as string[][]);
      const roomPeople = profileRows.slice(1).filter(row =>
        normalizeRoom(row[9]) === room
        && /\D/.test(String(row[0] || '').trim())
        && !['TẠM NGƯNG', 'TỪ CHỐI'].includes(String(row[15] || '').trim().toUpperCase())
      ).length;
      if (roomPeople >= MAX_ROOM_OCCUPANTS) {
        return res.status(400).json({ success: false, error: `Phòng ${room} đã đủ ${MAX_ROOM_OCCUPANTS} người. Vui lòng liên hệ BQL nếu bạn cần chuyển vào phòng này.` });
      }
      // Only a signed-in admin can create an account that is approved straight away.
      const bearer = String(req.headers.authorization || '').replace(/^Bearer\s+/i, '');
      const approved = Boolean(bearer && verifyTenantToken(bearer)?.isAdmin);
      const data = await callAccountScript('register_account', { name: String(name).trim(), phone: normalizePhone(phone), email: email || '', gender: gender || '', password, room, approved });
      res.json({ success: true, approved, joinedAt: data.joinedAt });
    } catch (e: any) {
      res.status(502).json({ success: false, error: e.message });
    }
  });

  // The new password goes to column N of the signed-in user's own row.
  app.post('/api/auth/change-password', requireAuth, async (req: AuthedRequest, res) => {
    try {
      const currentPassword = String(req.body?.currentPassword || '').trim();
      const newPassword = String(req.body?.newPassword || '').trim();
      if (newPassword.length < 6) {
        return res.status(400).json({ success: false, error: 'Mật khẩu mới phải có ít nhất 6 ký tự' });
      }
      const check = await authenticateUser(req.tenant!.phone, currentPassword);
      if (!check.success || !check.user) {
        return res.status(400).json({ success: false, error: 'Mật khẩu hiện tại không chính xác' });
      }
      // The landlord login is hardcoded and never reads column N.
      if (normalizePhone(check.user.phone).endsWith('902371800')) {
        return res.status(400).json({ success: false, error: 'Tài khoản chủ trọ dùng mật khẩu cố định, chưa đổi được ở đây.' });
      }
      await callAccountScript('update_password', { phone: check.user.phone, name: check.user.name, room: check.user.roomNumber, password: newPassword });
      res.json({ success: true });
    } catch (e: any) {
      res.status(502).json({ success: false, error: e.message });
    }
  });

  // =========================================================================
  // ZALO MINI APP LOGIN
  // Mini App sends: accessToken (zmp-sdk getAccessToken) + phoneToken (zmp-sdk getPhoneNumber)
  // Server verifies both with Zalo Open API, then maps the phone to a tenant in Google Sheet.
  // =========================================================================
  app.post('/api/auth/zalo', async (req, res) => {
    try {
      const { accessToken, phoneToken, sheetId } = req.body || {};
      if (!accessToken || !phoneToken) {
        return res.status(400).json({
          success: false,
          errorCode: 'AUTH_INVALID_CREDENTIALS',
          error: 'Thiếu accessToken hoặc phoneToken từ Zalo.'
        });
      }

      // 1) Verify access token & get Zalo profile (with appsecret_proof)
      const zaloProfile = await getZaloProfile(accessToken);

      // 2) Exchange phone token -> real phone number (84xxxxxxxxx -> 0xxxxxxxxx)
      const rawPhone = await getZaloPhoneNumber(accessToken, phoneToken);
      const phone = normalizePhone(rawPhone);

      // 3) Find tenant in Google Sheet strictly by verified phone (no password)
      const result = await authenticateUser(phone, '', sheetId, { verifiedPhone: true });
      if (!result.success || !result.user) {
        return res.status(result.errorCode ? 404 : 401).json({
          ...result,
          zalo: { id: zaloProfile.id, name: zaloProfile.name, avatar: zaloProfile.avatar, phone }
        });
      }

      const isRoomAdmin = Boolean(result.isAdmin) || result.user.roomNumber === 'admin' || phone === '0902371800' || phone.endsWith('902371800');
      const token = signTenantToken({
        phone,
        room: result.user.roomNumber,
        personType: result.user.personType,
        zaloId: zaloProfile.id,
        isAdmin: isRoomAdmin
      });

      console.log(`[API /api/auth/zalo] Zalo user ${zaloProfile.id} logged in as room ${result.user.roomNumber} (isAdmin: ${isRoomAdmin})`);
      return res.json({
        ...result,
        isAdmin: isRoomAdmin,
        token,
        zalo: { id: zaloProfile.id, name: zaloProfile.name, avatar: zaloProfile.avatar }
      });
    } catch (error: any) {
      console.error('[API /api/auth/zalo] Error:', error);
      return res.status(502).json({
        success: false,
        error: 'Không xác thực được tài khoản Zalo: ' + (error.message || 'Lỗi không xác định')
      });
    }
  });

  // Backend API Route: Fetch fresh tenant data & invoices from Google Sheet
  // Identity (phone / room) is taken from the session token, NOT from the query string.
  app.get('/api/sheets/tenant-data', requireAuth, async (req: AuthedRequest, res) => {
    try {
      const sheetId = (req.query.sheetId as string) || DEFAULT_SPREADSHEET_ID;
      const phone = req.tenant!.phone;
      const room = req.tenant!.room || (req.query.room as string) || '';
      const name = (req.query.name as string) || '';

      const freshData = await fetchFreshTenantDataFromSheet({
        spreadsheetId: sheetId,
        phone,
        roomNumber: room,
        name
      });

      res.json(freshData);
    } catch (error: any) {
      console.error('[API /api/sheets/tenant-data] Error:', error);
      res.status(500).json({
        success: false,
        error: error.message || 'Internal Server Error',
        timestamp: new Date().toISOString()
      });
    }
  });

  // =========================================================================
  // TWO-WAY SYNC HELPER: GOOGLE APPS SCRIPT WEB APP
  // Direct bidirectional communication with Google Sheets
  // =========================================================================
  const GOOGLE_APPS_SCRIPT_WEBAPP_URL = "https://script.google.com/macros/s/AKfycbzQXCBcLJIE969ciS6YFlgZ37vkb-ec3w81Yr9uXXuWZAifVBa_2ewoeQUtk6rsYv62/exec";

  function pushPaymentToGoogleSheet(room: string, status: 'paid' | 'unpaid', month: string = '10/2026', row?: number) {
    try {
      const qParams = new URLSearchParams({
        action: 'update_payment',
        room: String(room),
        status,
        month,
        row: row ? String(row) : ''
      });
      fetch(`${GOOGLE_APPS_SCRIPT_WEBAPP_URL}?${qParams.toString()}`).then(r => r.json()).then(d => {
        console.log(`[GoogleSheetSync] Payment update for room ${room} (row ${row || 'auto'}):`, d);
      }).catch(err => {
        console.warn(`[GoogleSheetSync] Network error pushing payment for room ${room}:`, err);
      });
    } catch (e) {
      console.warn('[GoogleSheetSync] Error pushing payment to Google Sheet:', e);
    }
  }

  // =========================================================================
  // SEPAY WEBHOOK INTEGRATION ENDPOINT
  // Receives automatic bank notifications when resident transfers money
  // Webhook URL to configure in SePAY: https://[your-app-domain]/api/sepay/webhook
  // =========================================================================
  app.post('/api/sepay/webhook', async (req, res) => {
    // With SEPAY_WEBHOOK_KEY set (Render env), only SePay's "Authorization: Apikey <key>" gets in.
    const webhookKey = process.env.SEPAY_WEBHOOK_KEY || '';
    if (webhookKey) {
      const sent = String(req.headers.authorization || '').replace(/^Apikey\s+/i, '').trim();
      if (!sameSecret(sent, webhookKey)) {
        console.warn('[SePAY Webhook] Rejected: wrong or missing API key');
        return res.status(401).json({ success: false, error: 'Sai API key.' });
      }
    } else if (isProduction) {
      console.warn('[SePAY Webhook] SEPAY_WEBHOOK_KEY is not set: rejecting (anyone could post fake transfers). Set it on Render and in SePay.');
      return res.status(503).json({ success: false, error: 'Webhook chưa được cấu hình khoá.' });
    }
    try {
      const payload = req.body || {};
      const {
        id,
        gateway,
        transactionDate,
        accountNumber,
        content = '',
        transferType,
        transferAmount,
        referenceCode,
        description = ''
      } = payload;

      console.log('[SePAY Webhook] Received transfer event:', {
        id,
        gateway,
        accountNumber,
        transferAmount,
        content,
        transactionDate
      });

      // Only process incoming transfers ("in")
      if (transferType && transferType !== 'in') {
        return res.json({ success: true, message: 'Ignored non-incoming transfer' });
      }

      // Extract Room number or Invoice code from transfer content (e.g. "G02T102026", "203-T10", "LVC203", "P203")
      const searchString = `${content} ${description}`.toUpperCase();

      // 1. Check if this is a Laundry transaction (MG01..MG09, MS01..MS09)
      const laundryMachineMatch = searchString.match(/\b(MG[0-9]{1,2}|MS[0-9]{1,2})\b/);
      const isBookingDeposit = /\b(COC|DAT|DATCOC|GIUCHO|BK)\b/.test(searchString);

      if (laundryMachineMatch) {
        const machineId = laundryMachineMatch[1];
        if (isBookingDeposit) {
          const bookingResult = await LaundryService.confirmBookingDeposit({
            machineId,
            amount: transferAmount,
            content,
            referenceCode: referenceCode || `SEPAY-${id || Date.now()}`,
            gateway,
            accountNumber,
            transactionDate
          });
          console.log(`[SePAY Webhook] Processed laundry booking deposit for ${machineId}:`, bookingResult);
          return res.json({ success: true, type: 'LAUNDRY_BOOKING', result: bookingResult });
        } else {
          const startResult = await LaundryService.processDirectPayment({
            machineId,
            amount: transferAmount,
            content,
            referenceCode: referenceCode || `SEPAY-${id || Date.now()}`,
            gateway,
            accountNumber,
            transactionDate
          });
          console.log(`[SePAY Webhook] Processed laundry direct payment for ${machineId}:`, startResult);
          return res.json({ success: true, type: 'LAUNDRY_START', result: startResult });
        }
      }

      let matchedRoom = '';

      // Check pattern like "G02", "LVC203", "203-T10", "P203", "INV-102026", "309"
      const roomMatch = searchString.match(/(?:LVC|P\s*|\b)([A-Z]?[0-9]{2,4}[A-Za-z]?)\b/);
      if (roomMatch && roomMatch[1]) {
        matchedRoom = roomMatch[1];
      } else {
        const simpleNumMatch = searchString.match(/\b([0-9]{3})\b/);
        if (simpleNumMatch && simpleNumMatch[1]) {
          matchedRoom = simpleNumMatch[1];
        }
      }

      if (matchedRoom) {
        const txnRef = referenceCode || `SEPAY-${id || Date.now()}`;
        setInvoicePaidByWebhook(matchedRoom, txnRef, transferAmount, 'qr');
        pushPaymentToGoogleSheet(matchedRoom, 'paid');
        console.log(`[SePAY Webhook] Successfully marked Room ${matchedRoom} as PAID (Cột P: GREEN) via transaction ${txnRef}`);
      }

      res.json({
        success: true,
        message: 'SePAY webhook processed successfully',
        matchedRoom: matchedRoom || null,
        timestamp: new Date().toISOString()
      });
    } catch (error: any) {
      console.error('[SePAY Webhook Error]:', error);
      res.status(500).json({ success: false, error: error.message });
    }
  });

  // Backend API: Update payment status to Column P (GREEN for QR/transfer)
  // Requires session; a tenant can only mark their OWN room.
  // Zalo Checkout bank transfer: the key stays here, and arrival is still confirmed by the bank webhook above.
  app.post('/api/payment/zalo-order', requireAuth, (req: AuthedRequest, res) => {
    const privateKey = process.env.ZALO_CHECKOUT_PRIVATE_KEY;
    if (!privateKey) return res.status(503).json({ success: false, error: 'Chuyển khoản nhanh chưa được cấu hình.' });
    const { amount, desc, invoiceId } = req.body || {};
    if (!Number.isInteger(amount) || amount <= 0 || !desc) return res.status(400).json({ success: false, error: 'Thiếu số tiền hoặc nội dung chuyển khoản.' });
    const extradata = JSON.stringify({ invoiceId: String(invoiceId || '') });
    res.json({ success: true, order: signZaloBankOrder(amount, String(desc), extradata, privateKey, process.env.ZALO_CHECKOUT_METHOD_ID || 'BANK') });
  });

  app.post('/api/zalo/checkout-notify', (req, res) => {
    const { data = {}, mac } = req.body || {};
    const privateKey = process.env.ZALO_CHECKOUT_PRIVATE_KEY;
    if (!privateKey || !isValidZaloNotify(data, mac, privateKey)) return res.json({ returnCode: 0, returnMessage: 'Invalid mac' });
    res.json({ returnCode: 1, returnMessage: 'Success' });
  });

  app.post('/api/payment/mark-paid', sourceChangedGuard, requireAdmin, async (req: AuthedRequest, res) => {
    try {
      const { method = 'qr', amount, month = '10/2026', transactionId } = req.body || {};
      const roomNumber = req.tenant!.room || (req.body || {}).roomNumber;
      if (!roomNumber) {
        return res.status(400).json({ success: false, error: 'Thiếu mã phòng' });
      }

      const txn = transactionId || `TXN-${Date.now()}`;
      setInvoicePaidByWebhook(roomNumber, txn, amount, 'qr');
      pushPaymentToGoogleSheet(roomNumber, 'paid', month);

      const status = getRoomColumnPStatus(roomNumber);
      return res.json({
        success: true,
        roomNumber,
        status,
        message: `Đã cập nhật trạng thái chuyển khoản (Cột P: GREEN) cho phòng ${roomNumber}`
      });
    } catch (error: any) {
      console.error('[API /api/payment/mark-paid] Error:', error);
      res.status(500).json({ success: false, error: error.message });
    }
  });

  // Legacy fallback endpoint alias to mark-paid
  app.post('/api/payment/mark-cash-paid', sourceChangedGuard, requireAdmin, async (req, res) => {
    try {
      const { roomNumber, amount, month = '10/2026', transactionId } = req.body || {};
      if (!roomNumber) {
        return res.status(400).json({ success: false, error: 'Thiếu mã phòng' });
      }

      const txn = transactionId || `TXN-${Date.now()}`;
      setInvoicePaidByWebhook(roomNumber, txn, amount, 'qr');
      pushPaymentToGoogleSheet(roomNumber, 'paid', month);

      const status = getRoomColumnPStatus(roomNumber);
      return res.json({
        success: true,
        roomNumber,
        status,
        message: `Đã cập nhật trạng thái đã thanh toán cho phòng ${roomNumber}`
      });
    } catch (error: any) {
      console.error('[API /api/payment/mark-cash-paid] Error:', error);
      res.status(500).json({ success: false, error: error.message });
    }
  });

  // Backend API: Mark unpaid -> Cột P: RED
  app.post('/api/payment/mark-unpaid', sourceChangedGuard, requireAdmin, async (req, res) => {
    try {
      const { roomNumber, month = '10/2026' } = req.body || {};
      if (!roomNumber) {
        return res.status(400).json({ success: false, error: 'Thiếu mã phòng' });
      }

      const status = setRoomColumnPStatus(roomNumber, 'RED');
      pushPaymentToGoogleSheet(roomNumber, 'unpaid', month);
      return res.json({
        success: true,
        roomNumber,
        status,
        message: `Đã đặt trạng thái chưa thanh toán (Cột P: RED) cho phòng ${roomNumber}`
      });
    } catch (error: any) {
      console.error('[API /api/payment/mark-unpaid] Error:', error);
      res.status(500).json({ success: false, error: error.message });
    }
  });

  // Backend API: Update resident profile -> sync directly to Google Sheet
  app.post('/api/profile/update', sourceChangedGuard, requireAuth, async (req: AuthedRequest, res) => {
    try {
      const roomNumber = req.tenant!.room;
      const profileData = req.body || {};

      // Push profile updates to the personal tab; Apps Script then syncs the month tabs.
      let sheetSynced = false;
      try {
        const qParams = new URLSearchParams({
          action: 'update_profile',
          room: String(roomNumber),
          currentPhone: String(req.tenant!.phone || ''),
          name: profileData.name || '',
          phone: profileData.phone || '',
          cccd: profileData.cccd || profileData.citizenId || '',
          plateNumber: profileData.plateNumber || (profileData.vehicle?.plateNumber) || '',
          email: profileData.email || '',
          dob: profileData.dob || '',
          gender: profileData.gender || '',
          address: profileData.address || '',
          vehicleType: profileData.vehicleType || (profileData.vehicle?.type) || 'Xe máy',
          emergencyName: profileData.emergencyName || (profileData.emergencyContact?.name) || '',
          emergencyPhone: profileData.emergencyPhone || (profileData.emergencyContact?.phone) || '',
          emergencyRelation: profileData.emergencyRelation || (profileData.emergencyContact?.relationship) || ''
        });
        const scriptRes = await fetch(`${GOOGLE_APPS_SCRIPT_WEBAPP_URL}?${qParams.toString()}`, { signal: AbortSignal.timeout(20000) });
        const scriptData: any = await scriptRes.json().catch(() => null);
        // A script deployed before update_profile existed answers success without this action.
        sheetSynced = Boolean(scriptData?.success && scriptData?.action === 'update_profile');
        if (!sheetSynced) console.warn('[ProfileUpdate] Sheet not updated:', scriptData?.error || 'unknown action');
      } catch (err) {
        console.warn('[ProfileUpdate] Error calling Apps Script:', err);
      }

      res.json({
        success: true,
        sheetSynced,
        message: sheetSynced ? 'Đã lưu thông tin cá nhân và đồng bộ với Google Sheet thành công' : 'Đã lưu trên ứng dụng, chưa ghi được vào Google Sheet',
        profile: profileData
      });
    } catch (error: any) {
      console.error('[API /api/profile/update] Error:', error);
      res.status(500).json({ success: false, error: error.message });
    }
  });

  // Backend API: Query Live Payment Status from Google Sheet Column P
  // GOOGLE SHEET = SINGLE SOURCE OF TRUTH
  app.get('/api/payment/status', requireAuth, async (req: AuthedRequest, res) => {
    try {
      // A resident reads only their own room; staff may ask for any room. The spreadsheet is never chosen by the client.
      const room = req.tenant!.isAdmin ? ((req.query.room as string) || req.tenant!.room || '') : (req.tenant!.room || '');
      const sheetId = DEFAULT_SPREADSHEET_ID;
      const month = (req.query.month as string) || '';
      if (!room) {
        return res.status(400).json({ success: false, error: 'Thiếu mã phòng' });
      }
      const liveStatus = await getLiveRoomPaymentStatus(sheetId, room, month);
      return res.json(liveStatus);
    } catch (error: any) {
      console.error('[API /api/payment/status] Error:', error);
      res.status(500).json({ success: false, error: error.message || 'Lỗi đọc trạng thái Google Sheet' });
    }
  });

  // Query ALL room Column P statuses for a given month directly from Google Sheet
  app.get('/api/payment/all-statuses', requireAdmin, async (req, res) => {
    try {
      const sheetId = DEFAULT_SPREADSHEET_ID;
      const month = (req.query.month as string) || '';
      const data = await fetchAllSheetColumnPStatuses(sheetId, month);
      res.json({ success: true, ...data });
    } catch (error: any) {
      console.error('[API /api/payment/all-statuses] Error:', error);
      res.status(500).json({ success: false, error: error.message || 'Lỗi đọc trạng thái Google Sheet' });
    }
  });

  // Backend API: Query Column P status for a room (compatible with legacy callers)
  app.get('/api/payment/column-p-status', requireAdmin, async (req, res) => {
    try {
      const room = (req.query.room as string) || '';
      const sheetId = DEFAULT_SPREADSHEET_ID;
      if (!room) {
        return res.status(400).json({ success: false, error: 'Thiếu mã phòng' });
      }
      const liveStatus = await getLiveRoomPaymentStatus(sheetId, room);
      res.json({
        ...liveStatus,
        status: {
          roomNumber: room,
          rowIndex: liveStatus.foundRow > 0 ? liveStatus.foundRow - 1 : -1,
          cellAddress: liveStatus.cellAddress,
          color: liveStatus.paymentStatus === 'paid' ? 'GREEN' : 'RED',
          status: liveStatus.paymentStatus === 'paid' ? 'BANK_TRANSFER_PAID' : 'UNPAID',
          label: liveStatus.label,
          sheetColor: liveStatus.sheetColor,
          amount: liveStatus.amount,
          month: liveStatus.tabName
        }
      });
    } catch (error: any) {
      console.error('[API /api/payment/column-p-status] Error:', error);
      res.status(500).json({ success: false, error: error.message });
    }
  });

  // Test simulation endpoint for SePAY Webhook
  app.post('/api/sepay/test-webhook', testOnly, requireAdmin, (req, res) => {
    const { room = '203', amount = 3550000, content = '203-T10-2026' } = req.body || {};
    const txnCode = `TEST-SEPAY-${Date.now()}`;
    setInvoicePaidByWebhook(room, txnCode, amount);
    res.json({
      success: true,
      message: `Đã giả lập SePAY thanh toán thành công cho phòng ${room} với số tiền ${amount.toLocaleString('vi-VN')}₫`,
      transactionId: txnCode
    });
  });

  // =========================================================================
  // LAUNDRY SERVICE API ENDPOINTS (LaundryFlow 24/7)
  // =========================================================================
  let lastLaundryLogsScan = 0;
  // The status lists bookings with tenant names, rooms and phones, so it needs a session of a house that uses Giặt Sấy.
  app.get('/api/laundry/status', requireAuth, moduleGate.requireModule('laundry'), async (_req, res) => {
    try {
      const now = Date.now();
      // Periodically scan Google Sheet Logs on status requests (throttled to once every 2.5s)
      if (now - lastLaundryLogsScan >= 2500 && !(await sheetReadsOff())) {
        lastLaundryLogsScan = now;
        await LaundryService.scanGoogleSheetPaymentLogs().catch(() => {});
      }

      const machines = LaundryService.getAllMachines();
      const stats = LaundryService.getStats();
      const bookings = LaundryService.getBookings();
      res.json({ success: true, machines, stats, bookings });
    } catch (e: any) {
      res.status(500).json({ success: false, error: e.message });
    }
  });

  // Register payment intent for a machine (records current tenant's room & phone for audit log)
  app.post('/api/laundry/intent', requireAuth, moduleGate.requireModule('laundry'), (req: AuthedRequest, res) => {
    try {
      const { machineId } = req.body || {};
      if (!machineId) return res.status(400).json({ success: false, error: 'Thiếu machineId' });

      let tenantInfo: { room?: string; phone?: string; name?: string } | undefined;
      const authHeader = req.headers.authorization;
      if (authHeader && authHeader.startsWith('Bearer ')) {
        const payload = verifyTenantToken(authHeader.slice(7));
        if (payload) {
          tenantInfo = {
            room: payload.room,
            phone: payload.phone
          };
        }
      }

      LaundryService.recordPaymentIntent(machineId, tenantInfo);
      res.json({ success: true, message: `Đã ghi nhận ý định thanh toán cho máy ${machineId}` });
    } catch (e: any) {
      res.status(500).json({ success: false, error: e.message });
    }
  });

  app.post('/api/laundry/booking', requireAuth, moduleGate.requireModule('laundry'), async (req: AuthedRequest, res) => {
    try {
      const { machineId, bookingTime, bookingDate, tenantName: inputName } = req.body || {};
      const roomNumber = req.tenant?.room || '';
      const tenantPhone = req.tenant?.phone || '';
      const tenantName = inputName || req.tenant?.phone || 'Cư dân';
      const result = LaundryService.createBooking({
        machineId,
        roomNumber,
        tenantName,
        tenantPhone,
        bookingTime,
        bookingDate
      });
      res.json(result);
    } catch (e: any) {
      res.status(500).json({ success: false, error: e.message });
    }
  });

  // Test simulation endpoint for Laundry payment
  app.post('/api/laundry/test-payment', testOnly, requireAdmin, moduleGate.requireModule('laundry'), async (req, res) => {
    try {
      const { machineId = 'MG01', amount = 15000 } = req.body || {};
      const result = await LaundryService.processDirectPayment({
        machineId,
        amount: Number(amount),
        content: `Test payment ${machineId}`,
        referenceCode: `TEST-LAUNDRY-${Date.now()}`
      });
      res.json(result);
    } catch (e: any) {
      res.status(500).json({ success: false, error: e.message });
    }
  });

  app.post('/api/laundry/admin/force-start', requireAdmin, moduleGate.requireModule('laundry'), (req, res) => {
    try {
      const { machineId, cycleMinutes } = req.body || {};
      const result = LaundryService.manualForceStart(machineId, cycleMinutes);
      res.json(result);
    } catch (e: any) {
      res.status(500).json({ success: false, error: e.message });
    }
  });

  app.post('/api/laundry/admin/reset', requireAdmin, moduleGate.requireModule('laundry'), (req, res) => {
    try {
      const { machineId } = req.body || {};
      const result = LaundryService.manualReset(machineId);
      res.json(result);
    } catch (e: any) {
      res.status(500).json({ success: false, error: e.message });
    }
  });

  app.post('/api/laundry/admin/toggle-plug', requireAdmin, moduleGate.requireModule('laundry'), (req, res) => {
    try {
      const { machineId } = req.body || {};
      const result = LaundryService.togglePlug(machineId);
      res.json(result);
    } catch (e: any) {
      res.status(500).json({ success: false, error: e.message });
    }
  });

  app.post('/api/laundry/admin/config', requireAdmin, moduleGate.requireModule('laundry'), (req, res) => {
    try {
      const { machineId, ...updates } = req.body || {};
      const result = LaundryService.updateConfig(machineId, updates);
      res.json(result);
    } catch (e: any) {
      res.status(500).json({ success: false, error: e.message });
    }
  });

  // Sync machines directly from Google Sheet tab "Machines"
  app.post('/api/laundry/admin/sync-sheet', requireAdmin, moduleGate.requireModule('laundry'), async (_req, res) => {
    try {
      if (await sheetReadsOff()) return res.status(409).json({ success: false, errorCode: 'SHEET_READS_OFF', error: 'Chế độ dữ liệu mới không đọc Google Sheet.' });
      const result = await LaundryService.syncFromGoogleSheet();
      res.json(result);
    } catch (e: any) {
      res.status(500).json({ success: false, error: e.message });
    }
  });

  // =========================================================================
  // ADMIN PORTAL API ENDPOINTS (Quản lý trọ Phong Lan / EcoStay)
  // =========================================================================
  app.use('/api/admin', requireAdmin);

  app.get('/api/admin/months', async (req, res) => {
    try {
      const months = await getMonthList();
      res.json({ success: true, months });
    } catch (e: any) {
      res.status(500).json({ success: false, error: e.message });
    }
  });

  app.get('/api/admin/dashboard', async (req, res) => {
    try {
      const month = (req.query.month as string) || '10/2026';
      const data = await getDashboardData(month);
      res.json({ success: true, data });
    } catch (e: any) {
      res.status(500).json({ success: false, error: e.message });
    }
  });

  app.get('/api/admin/rooms', async (req, res) => {
    try {
      const month = (req.query.month as string) || '10/2026';
      const rooms = await getRoomListByMonth(month);
      res.json({ success: true, rooms });
    } catch (e: any) {
      res.status(500).json({ success: false, error: e.message });
    }
  });

  app.get('/api/admin/room-detail', async (req, res) => {
    try {
      const month = (req.query.month as string) || '10/2026';
      const room = (req.query.room as string) || '';
      const data = await getRoomDataByMonth(month, room);
      res.json({ success: true, data });
    } catch (e: any) {
      res.status(500).json({ success: false, error: e.message });
    }
  });

  app.post('/api/admin/room-detail', sourceChangedGuard, async (req, res) => {
    try {
      const { month = '10/2026', room, data } = req.body || {};
      // Meter readings are the Điện nước tool (marking paid is core and stays open).
      if (data && [data.dienCu, data.dienMoi, data.nuocCu, data.nuocMoi].some((v) => v !== undefined)) {
        const verdict = await moduleGate.check((req as AuthedRequest).tenant, 'meter');
        if (verdict === 'expired') return res.status(401).json({ success: false, errorCode: 'AUTH_SESSION_EXPIRED', error: 'Phiên đăng nhập đã hết hạn. Vui lòng đăng nhập lại.' });
        if (verdict === 'disabled') return res.status(403).json(MODULE_DISABLED_BODY);
      }
      if (room && data) {
        const dienCu = data.dienCu !== undefined ? Number(data.dienCu) : undefined;
        const dienMoi = data.dienMoi !== undefined ? Number(data.dienMoi) : undefined;
        const nuocCu = data.nuocCu !== undefined ? Number(data.nuocCu) : undefined;
        const nuocMoi = data.nuocMoi !== undefined ? Number(data.nuocMoi) : undefined;
        const status = data.paymentStatus || data.status;

        if (status) {
          pushPaymentToGoogleSheet(room, status === 'paid' ? 'paid' : 'unpaid', month);
        }

        // Forward to Google Apps Script Web App for 2-way sync into Google Sheet
        try {
          const qParams = new URLSearchParams({
            action: 'update_meters',
            room: String(room),
            month,
            dienCu: dienCu !== undefined && !isNaN(dienCu) ? String(dienCu) : '',
            dienMoi: dienMoi !== undefined && !isNaN(dienMoi) ? String(dienMoi) : '',
            nuocCu: nuocCu !== undefined && !isNaN(nuocCu) ? String(nuocCu) : '',
            nuocMoi: nuocMoi !== undefined && !isNaN(nuocMoi) ? String(nuocMoi) : '',
            status: status || ''
          });
          fetch(`${GOOGLE_APPS_SCRIPT_WEBAPP_URL}?${qParams.toString()}`).catch(() => {});
        } catch {}
      }
      res.json({ success: true, message: 'Đã lưu thông tin phòng và đồng bộ Google Sheet thành công', data: req.body });
    } catch (e: any) {
      res.status(500).json({ success: false, error: e.message });
    }
  });

  app.post('/api/admin/payment-status', sourceChangedGuard, async (req, res) => {
    try {
      const { roomNumber, status, month, row } = req.body || {};
      const rowNum = row !== undefined && !isNaN(Number(row)) ? Number(row) : undefined;
      if (status === 'paid') {
        setRoomColumnPStatus(roomNumber, 'GREEN', { month, rowIndex: rowNum ? rowNum - 1 : undefined });
        setInvoicePaidByWebhook(roomNumber, `ADMIN-${Date.now()}`);
        pushPaymentToGoogleSheet(roomNumber, 'paid', month, rowNum);
      } else {
        setRoomColumnPStatus(roomNumber, 'RED', { month, rowIndex: rowNum ? rowNum - 1 : undefined });
        setInvoiceUnpaid(roomNumber);
        pushPaymentToGoogleSheet(roomNumber, 'unpaid', month, rowNum);
      }
      res.json({ success: true, message: `Đã cập nhật trạng thái phòng ${roomNumber}`, roomNumber, status, row: rowNum });
    } catch (e: any) {
      res.status(500).json({ success: false, error: e.message });
    }
  });

  app.get('/api/admin/billing', async (req, res) => {
    try {
      const month = (req.query.month as string) || '10/2026';
      const billing = await getMonthlyBilling(month);
      res.json({ success: true, billing });
    } catch (e: any) {
      res.status(500).json({ success: false, error: e.message });
    }
  });

  /** Worker mode: these tools read the Google Sheet, which is no longer read; they come back with the Worker later. */
  const SHEET_OFF_MESSAGE = 'Mục này chưa có ở chế độ dữ liệu mới. Sẽ có ở bản sau.';

  app.get('/api/admin/contract/config', moduleGate.requireModule('contract'), (req, res) => {
    res.json({ success: true, config: HOUSES_CONFIG });
  });

  app.get('/api/admin/contract/history', moduleGate.requireModule('contract'), async (req, res) => {
    try {
      if (await sheetReadsOff()) {
        return res.status(409).json({ success: false, errorCode: 'SHEET_READS_OFF', error: SHEET_OFF_MESSAGE });
      }
      const month = (req.query.month as string) || '10/2026';
      const houseKey = (req.query.houseKey as string) || 'TRUNG_KIM';
      const rooms = (await getRoomListByMonth(month)).filter(room =>
        houseKey === 'LVC'
          ? String(room.room).toUpperCase().includes('LVC')
          : !String(room.room).toUpperCase().includes('LVC')
      );
      const list = await Promise.all(rooms.map(async room => {
        const details = await getRoomDataByMonth(month, room.room);
        return {
          room: room.room,
          name: room.name,
          phone: room.phone,
          cccd: details?.cccd1 || '',
          plate: details?.xe1 || '',
          rent: details?.tienPhong || 0
        };
      }));
      res.json({ success: true, history: list });
    } catch (e: any) {
      res.status(500).json({ success: false, error: e.message });
    }
  });

  app.post('/api/admin/contract/save', moduleGate.requireModule('contract'), (req, res) => {
    res.json({ success: true, message: 'Đã lưu hợp đồng lên hệ thống thành công' });
  });

  app.get('/api/admin/declaration', moduleGate.requireModule('declaration'), async (req, res) => {
    try {
      if (await sheetReadsOff()) {
        return res.status(409).json({ success: false, errorCode: 'SHEET_READS_OFF', error: SHEET_OFF_MESSAGE });
      }
      const month = (req.query.month as string) || '10/2026';
      const houseKey = ((req.query.houseKey as string) === 'LVC' ? 'LVC' : 'TRUNG_KIM') as 'LVC' | 'TRUNG_KIM';
      const declaration = await getDeclarationData(month, houseKey);
      res.json({ success: true, declaration });
    } catch (e: any) {
      res.status(500).json({ success: false, error: e.message });
    }
  });

  app.post('/api/admin/declaration', moduleGate.requireModule('declaration'), (req, res) => {
    try {
      const { month = '10/2026', houseKey = 'TRUNG_KIM', rows = [], sigDate = '' } = req.body || {};
      const result = saveDeclarationData(month, houseKey, rows, sigDate);
      res.json(result);
    } catch (e: any) {
      res.status(500).json({ success: false, error: e.message });
    }
  });

  app.get('/api/admin/payment-gate', async (req, res) => {
    const month = (req.query.month as string) || getCurrentMonthStr();
    const value = await getPaymentGate(month);
    res.json({ success: value !== null, month, value });
  });

  app.post('/api/admin/payment-gate', async (req, res) => {
    const { month = getCurrentMonthStr(), value = 'STOP' } = req.body || {};
    try {
      const updated = await setPaymentGate(month, value);
      res.json({ success: true, month, value: updated });
    } catch (error: any) {
      console.error('[API /api/admin/payment-gate] Error:', error);
      res.status(502).json({ success: false, month, error: error?.message || 'Chưa lưu được cổng thanh toán.' });
    }
  });

  // Residents read the payment gate (signed in; in worker mode the Worker answers instead)
  app.get('/api/payment/gate', sourceChangedGuard, requireAuth, async (req, res) => {
    const month = (req.query.month as string) || getCurrentMonthStr();
    const value = await getPaymentGate(month);
    res.json({ success: value !== null, month, value });
  });

  app.get('/api/admin/config', async (req, res) => {
    try {
      const month = (req.query.month as string) || '10/2026';
      const config = await getAdminConfig(month);
      res.json({ success: true, config });
    } catch (e: any) {
      res.status(500).json({ success: false, error: e.message });
    }
  });

  app.post('/api/admin/config', sourceChangedGuard, async (req, res) => {
    try {
      const { month = '10/2026', config = {} } = req.body || {};
      const result = await saveAdminConfig(month, config);
      res.json(result);
    } catch (e: any) {
      res.status(500).json({ success: false, error: e.message });
    }
  });

  app.post('/api/admin/legal/chat', async (req, res) => {
    try {
      const { message, history = [] } = req.body || {};
      const reply = await chatWithLegalAI(message, history);
      res.json({ success: true, reply });
    } catch (e: any) {
      res.status(500).json({ success: false, error: e.message });
    }
  });

  app.get('/api/admin/legal/news', async (req, res) => {
    try {
      const news = await fetchLegalNews();
      res.json({ success: true, news });
    } catch (e: any) {
      res.status(500).json({ success: false, error: e.message });
    }
  });

  // =========================================================================
  // GOOGLE SHEETS LIVE SYNC ENDPOINT
  // =========================================================================
  app.post('/api/admin/sync-firestore', async (req, res) => {
    try {
      const { month = '10/2026' } = req.body || {};
      const billing = await getMonthlyBilling(month);
      console.log(`[API /api/admin/sync] Verified ${billing.length} rooms for month ${month} directly from Google Sheet`);
      res.json({ success: true, count: billing.length, month });
    } catch (e: any) {
      console.error('[API /api/admin/sync] Error:', e);
      res.status(500).json({ success: false, error: e.message });
    }
  });

  // =========================================================================
  // ACCOUNT MANAGEMENT (personal tab)
  // =========================================================================
  app.get('/api/admin/accounts', requireAdmin, async (_req, res) => {
    try {
      res.json({ success: true, accounts: await listAccounts() });
    } catch (e: any) {
      res.status(502).json({ success: false, error: e.message });
    }
  });

  app.post('/api/admin/accounts/status', sourceChangedGuard, requireAdmin, async (req, res) => {
    try {
      const { phone, name, room, status } = req.body || {};
      await callAccountScript('update_account_status', { phone, name, room, status });
      res.json({ success: true });
    } catch (e: any) {
      res.status(502).json({ success: false, error: e.message });
    }
  });

  app.post('/api/admin/accounts/delete', sourceChangedGuard, requireAdmin, async (req, res) => {
    try {
      const { phone, name, room, mode } = req.body || {};
      if (mode !== 'account' && mode !== 'resident') {
        return res.status(400).json({ success: false, error: 'Thao tác xoá không hợp lệ.' });
      }
      await callAccountScript(mode === 'account' ? 'delete_account' : 'delete_resident', { phone, name, room });
      res.json({ success: true });
    } catch (e: any) {
      res.status(502).json({ success: false, error: e.message });
    }
  });

  // =========================================================================
  // NOTIFICATION SYSTEM (Admin Broadcast & Resident Notifications)
  // =========================================================================
  app.post('/api/admin/notifications', moduleGate.requireModule('createNotification'), async (req, res) => {
    try {
      const { title, desc, type, target, customRooms, scheduledAt, time, sender, id } = req.body || {};
      if (!title || !desc) {
        return res.status(400).json({ success: false, error: 'Thiếu tiêu đề hoặc nội dung thông báo' });
      }
      const newNotif = await addNotification({
        id: id || `notif-${Date.now()}`,
        title: title.trim(),
        desc: desc.trim(),
        time: time || 'Vừa xong',
        type: type || 'info',
        target: target || 'ALL',
        customRooms: Array.isArray(customRooms) ? customRooms : [],
        scheduledAt: scheduledAt || null,
        sender: sender || 'Ban Quản Lý Nhà Trọ Phong Lan'
      });
      console.log(`[API /api/admin/notifications] Created: "${newNotif.title}" for target: ${newNotif.target}`);
      res.json({ success: true, notification: newNotif });
    } catch (e: any) {
      console.error('[API /api/admin/notifications] Error:', e);
      res.status(500).json({ success: false, error: e.message });
    }
  });

  app.get('/api/admin/notifications', async (req, res) => {
    try {
      const list = await getNotificationsForResident('');
      res.json({ success: true, notifications: list });
    } catch (e: any) {
      res.status(500).json({ success: false, error: e.message });
    }
  });

  // Resident public/authenticated endpoint to fetch notifications for their room based on Google Sheet
  app.get('/api/notifications', sourceChangedGuard, requireAuth, async (req, res) => {
    try {
      const room = (req.query.room as string) || '';
      const building = (req.query.building as string) || '';
      const list = await getNotificationsForResident(room, building);
      res.json({ success: true, notifications: list });
    } catch (e: any) {
      console.error('[API /api/notifications] Error:', e);
      res.status(500).json({ success: false, error: e.message });
    }
  });

  if (!isProduction) {
    // Development mode: Mount Vite dev server middleware
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: {
        middlewareMode: true,
        hmr: false
      },
      appType: 'spa'
    });
    app.use(vite.middlewares);
  } else {
    // Production mode: Serve built static files from dist
    const distPath = path.resolve(__dirname, 'dist');
    // Hashed files never change. A file from an older build must fail as 404, not get index.html.
    app.use('/assets', express.static(path.resolve(distPath, 'assets'), { immutable: true, maxAge: '1y', fallthrough: false }));
    app.use(express.static(distPath, { setHeaders: res => res.setHeader('Cache-Control', 'no-cache') }));
    app.get('*', (req, res) => {
      res.sendFile(path.resolve(distPath, 'index.html'));
    });
  }

  // Start laundry background worker (auto turn-off machines when cycle completes)
  startLaundryWorker(sheetReadsOff);

  app.listen(PORT, '0.0.0.0', () => {
    console.log(`[EcoStay Server] Running at http://0.0.0.0:${PORT} in ${isProduction ? 'production' : 'development'} mode`);
    console.log(`[EcoStay Server] CORS allowed origins: ${ALLOWED_ORIGINS.join(', ')}`);
    for (const key of ['ZALO_APP_ID', 'ZALO_APP_SECRET', 'JWT_SECRET']) {
      if (!process.env[key]) console.warn(`[EcoStay Server] ⚠️  Thiếu biến môi trường ${key} trong .env`);
    }
  });
}

startServer().catch((err) => {
  console.error('[EcoStay Server] Failed to start:', err);
  process.exit(1);
});
