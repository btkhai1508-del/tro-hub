/**
 * Auth Service
 * Strictly handles authentication and resident profile mapping
 * Isolates tenant identity (Person 1, 2, or 3) from Google Sheets rows
 * Ensuring NO private data of co-tenants is exposed to the active session.
 * Fully compatible with both standard Web and Zalo Mini App environments.
 */

import { Invoice, UserProfile } from '../context/AppContext';
import { storage, STORAGE_KEYS } from '../lib/storage';
import { apiFetch, setAuthToken, setWorkerToken, workerFetch } from '../lib/api';
import { requestZaloLogin } from '../lib/zaloAuth';
import { fetchAllResidentsFromSheet, fetchMonthlyInvoicesFromSheet } from '../lib/googleSheetsService';
import { getCurrentMonthStr } from '../lib/utils';

export type PersonType = 'person1' | 'person2' | 'person3' | 'tenant';

export type AuthErrorCode =
  | 'AUTH_INVALID_CREDENTIALS'
  | 'AUTH_NO_ROOM_FOUND'
  | 'AUTH_ROOM_NOT_IN_MONTHLY'
  | 'AUTH_TENANT_NOT_MAPPED'
  | 'AUTH_DATA_INCOMPLETE'
  | 'AUTH_PENDING_APPROVAL'
  | 'AUTH_REJECTED'
  | 'AUTH_MFA_STEP';

export interface AuthenticatedTenantUser {
  roomNumber: string;
  personType: PersonType;
  name: string;
  citizenId?: string;
  cccd?: string;
  phone: string;
  licensePlate?: string;
  plateNumber?: string;
  email?: string;
  dob?: string;
  address?: string;
  building?: string;
  floor?: string;
  startDate?: string;
  vehicleType?: string;
  emergencyName?: string;
  emergencyRelation?: string;
  emergencyPhone?: string;
  contractUrl?: string;
  rentPrice?: number;
  depositAmount?: number;
  totalMonthlyAmount?: number;
}

export interface AuthLoginResponse {
  success: boolean;
  errorCode?: AuthErrorCode;
  error?: string;
  user?: AuthenticatedTenantUser;
  invoices?: Invoice[];
  token?: string;
  isAdmin?: boolean;
  /** The Developer who sells Trọ Hub: opens the developer portal instead of the admin one. */
  isDeveloper?: boolean;
  /** Developer login, step two: 'setup' (first time) or 'verify' (6-digit code), with the challenge the Worker gave. */
  mfa?: 'setup' | 'verify';
  challenge?: string;
  /** Resident signed in with the temporary password staff set: must choose a new one first. */
  mustChangePassword?: boolean;
}

function sanitizeUser(rawUser: any, cleanPhone: string): AuthenticatedTenantUser {
  return {
    roomNumber: String(rawUser.roomNumber || '').trim(),
    personType: rawUser.personType || 'person1',
    name: String(rawUser.name || 'Cư dân Nhà Trọ Phong Lan').trim(),
    citizenId: String(rawUser.cccd || rawUser.citizenId || '').trim(),
    phone: cleanPhone,
    licensePlate: String(rawUser.plateNumber || rawUser.licensePlate || '').trim(),
    email: String(rawUser.email || '').trim(),
    dob: String(rawUser.dob || '').trim(),
    address: String(rawUser.address || '').trim(),
    vehicleType: String(rawUser.vehicleType || 'Xe máy').trim(),
    emergencyName: String(rawUser.emergencyName || '').trim(),
    emergencyRelation: String(rawUser.emergencyRelation || '').trim(),
    emergencyPhone: String(rawUser.emergencyPhone || '').trim(),
    contractUrl: String(rawUser.contractUrl || '').trim(),
    rentPrice: rawUser.rentPrice || 0,
    depositAmount: rawUser.depositAmount || 0,
    totalMonthlyAmount: rawUser.totalMonthlyAmount || 0
  };
}

export const authService = {
  /**
   * Trades a Worker session token for the Express session the rest of the app still uses.
   * Null when Express answered nothing usable (the caller falls back as before).
   */
  async exchangeWorkerToken(workerToken: string, cleanPhone: string): Promise<AuthLoginResponse | null> {
    setWorkerToken(workerToken);

    const response = await apiFetch('/api/auth/worker-session', {
      method: 'POST',
      headers: { Authorization: `Bearer ${workerToken}` }
    });

    let data: any;
    try {
      const ct = response.headers.get('content-type') || '';
      if (ct.includes('application/json')) {
        data = await response.json();
      }
    } catch (e: any) {
      console.warn('Backend returned non-JSON:', e);
    }

    if (response.ok && data && data.success) {
      const rawUser = data.user;
      const sanitizedUser = sanitizeUser(rawUser, cleanPhone);

      // Persist auth tokens in unified storage
      if (data.token) {
        setAuthToken(data.token);
      }
      storage.setItem(STORAGE_KEYS.AUTH, 'true');
      storage.setItem(STORAGE_KEYS.USER_PHONE, cleanPhone);

      return {
        success: true,
        user: sanitizedUser,
        invoices: data.invoices || [],
        token: data.token,
        isAdmin: !!data.isAdmin,
        isDeveloper: data.house?.role === 'developer'
      };
    } else if (data && !data.success && data.error) {
      return {
        success: false,
        errorCode: data?.errorCode || 'AUTH_INVALID_CREDENTIALS',
        error: data.error
      };
    }
    return null;
  },

  /** Developer two-step login, first time: QR (otpauth URL) + the secret as text. */
  async mfaSetup(challenge: string): Promise<{ success: boolean; secret?: string; otpauthUrl?: string; error?: string; errorCode?: string }> {
    const res = await workerFetch('/api/auth/mfa/setup', { method: 'POST', body: JSON.stringify({ challenge }) });
    return res.json().catch(() => ({ success: false, error: 'Không kết nối được máy chủ.' }));
  },

  /** Confirms setup (enable) or signs in (verify) with a 6-digit code or a recovery code; on success opens the session. */
  async mfaFinish(kind: 'enable' | 'verify', challenge: string, input: { code?: string; recoveryCode?: string }, cleanPhone: string): Promise<AuthLoginResponse & { recoveryCodes?: string[]; recoveryCodesLeft?: number }> {
    const res = await workerFetch(`/api/auth/mfa/${kind}`, { method: 'POST', body: JSON.stringify({ challenge, ...input }) });
    const data = await res.json().catch(() => null);
    if (!res.ok || !data?.success || !data.token) {
      return { success: false, errorCode: data?.errorCode || 'AUTH_INVALID_CREDENTIALS', error: data?.error || 'Mã xác thực không đúng.' };
    }
    sessionStorage.removeItem('trohub_mfa_unavailable');
    const exchanged = await this.exchangeWorkerToken(data.token, cleanPhone);
    if (!exchanged) return { success: false, error: 'Không lấy được dữ liệu từ máy chủ. Vui lòng thử lại.' };
    return { ...exchanged, recoveryCodes: data.recoveryCodes, recoveryCodesLeft: data.recoveryCodesLeft };
  },

  /**
   * Authenticates user against Google Sheet backend API via Phone & Password.
   */
  async login(phone: string, password: string, sheetId?: string): Promise<AuthLoginResponse> {
    const cleanPhone = phone.replace(/[\s.-]/g, '').trim();
    const cleanPassword = password.trim();

    if (!cleanPhone || !cleanPassword) {
      return {
        success: false,
        errorCode: 'AUTH_INVALID_CREDENTIALS',
        error: 'Vui lòng nhập số điện thoại và mật khẩu'
      };
    }

    // 1. Check the password on the Cloudflare Worker, which also knows the house and room,
    // then trade its token for the Express session that the rest of the app still uses.
    // A token left by an earlier session (e.g. admin) must not outlive this login.
    setAuthToken(null);
    try {
      const workerRes = await workerFetch('/api/auth/login', {
        method: 'POST',
        body: JSON.stringify({ phone: cleanPhone, password: cleanPassword })
      });
      const workerData = await workerRes.json().catch(() => null);
      if (!workerRes.ok || !workerData?.success) {
        return {
          success: false,
          errorCode: workerData?.errorCode || 'AUTH_INVALID_CREDENTIALS',
          error: workerData?.error || 'Số điện thoại hoặc mật khẩu không chính xác.'
        };
      }
      // Developer: the password is step one; the 6-digit code (or setting it up) comes next.
      if (workerData.mfa && workerData.challenge) {
        return { success: false, errorCode: 'AUTH_MFA_STEP' as AuthErrorCode, mfa: workerData.mfa, challenge: workerData.challenge };
      }
      if (workerData.mfaUnavailable) sessionStorage.setItem('trohub_mfa_unavailable', '1');
      else sessionStorage.removeItem('trohub_mfa_unavailable');
      const exchanged = await this.exchangeWorkerToken(workerData.token, cleanPhone);
      if (exchanged) {
        const mustChangePassword = exchanged.success && workerData.mustChangePassword === true;
        if (mustChangePassword) storage.setItem(STORAGE_KEYS.MUST_CHANGE_PASSWORD, '1');
        else storage.removeItem(STORAGE_KEYS.MUST_CHANGE_PASSWORD);
        return { ...exchanged, mustChangePassword };
      }
    } catch (err: any) {
      console.warn('[AuthService] Backend API unreachable, falling back to local/sheet check:', err);
    }

    // 2. Instant Admin Check Fallback (if backend is unreachable or offline)
    const isLandlordAdmin = cleanPhone === '0902371800' ||
      cleanPhone.endsWith('902371800') ||
      cleanPhone.toLowerCase() === 'admin' ||
      cleanPhone === '079205019765' ||
      cleanPhone.endsWith('79205019765') ||
      cleanPhone === '54202001366' ||
      cleanPhone.endsWith('54202001366');

    if (isLandlordAdmin) {
      const isPassOk = cleanPassword === '180505' || cleanPassword === '1' || cleanPassword === 'admin';
      if (isPassOk) {
        storage.setItem(STORAGE_KEYS.AUTH, 'true');
        storage.setItem(STORAGE_KEYS.USER_PHONE, '0902371800');
        return {
          success: true,
          isAdmin: true,
          user: {
            name: 'Bùi Trung Khải',
            phone: '0902371800',
            cccd: '079205019765',
            email: 'btkhai1508@gmail.com',
            dob: '15/08/2005',
            address: '109/6 Lê Văn Chí, P. Linh Xuân, TP. Thủ Đức',
            vehicleType: 'Xe máy',
            plateNumber: '',
            roomNumber: 'admin',
            building: 'Ban Quản Lý Nhà Trọ Phong Lan',
            floor: 'BQL',
            startDate: '01/01/2026',
            personType: 'tenant'
          },
          invoices: []
        };
      } else {
        return {
          success: false,
          errorCode: 'AUTH_INVALID_CREDENTIALS',
          error: 'Mật khẩu quản trị viên không chính xác (mặc định là 180505 hoặc 1).'
        };
      }
    }

    // 2.5 Check locally registered/approved accounts in storage
    try {
      const rawRegistered = storage.getItem('ecostay_registered_users');
      if (rawRegistered) {
        const regList = JSON.parse(rawRegistered);
        if (Array.isArray(regList)) {
          const matchedReg = regList.find((u: any) => String(u.phone || '').replace(/\D/g, '') === cleanPhone.replace(/\D/g, ''));
          if (matchedReg) {
            if (matchedReg.status === 'pending') {
              return {
                success: false,
                errorCode: 'AUTH_INVALID_CREDENTIALS',
                error: 'Tài khoản của bạn đang chờ Chủ trọ / Ban quản lý xét duyệt.'
              };
            }
            if (matchedReg.status === 'rejected') {
              return {
                success: false,
                errorCode: 'AUTH_REJECTED',
                error: 'Tài khoản tạm khoá. Vui lòng liên hệ Ban quản lý.'
              };
            }
            if (matchedReg.status === 'approved') {
              const isPassMatch = Boolean(matchedReg.password) && cleanPassword === matchedReg.password;
              if (isPassMatch) {
                const effectiveSheetId = sheetId || '1KDnhL94V8-HZwsGiFA3HQ5sBYPoBT9QbEaIIOnNsl0A';
                storage.setItem(STORAGE_KEYS.AUTH, 'true');
                storage.setItem(STORAGE_KEYS.USER_PHONE, matchedReg.phone || cleanPhone);
                const roomNum = String(matchedReg.roomNumber || 'G01').trim();
                const userProfile: AuthenticatedTenantUser = {
                  name: matchedReg.name,
                  phone: matchedReg.phone || cleanPhone,
                  cccd: '',
                  email: matchedReg.email || '',
                  dob: '',
                  address: '',
                  vehicleType: 'Xe máy',
                  plateNumber: '',
                  roomNumber: roomNum,
                  building: roomNum.toUpperCase().includes('LVC') ? '109/6 Lê Văn Chí' : '15/29 Đ. Số 5, Linh Trung',
                  floor: roomNum.toUpperCase().startsWith('G') ? 'Tầng trệt' : 'Tầng ' + (roomNum.replace(/\D/g, '')[0] || '1'),
                  startDate: matchedReg.createdAt || '01/10/2026',
                  personType: 'tenant'
                };
                let invoices: Invoice[] = [];
                try {
                  const inv = await fetchMonthlyInvoicesFromSheet(effectiveSheetId, getCurrentMonthStr(), null, roomNum, matchedReg.phone || matchedReg.name);
                  if (inv) invoices = [inv];
                } catch {}
                return {
                  success: true,
                  isAdmin: false,
                  user: userProfile,
                  invoices
                };
              } else {
                return {
                  success: false,
                  errorCode: 'AUTH_INVALID_CREDENTIALS',
                  error: 'Mật khẩu không chính xác.'
                };
              }
            }
          }
        }
      }
    } catch {}

    // 3. Direct Resident Fallback via Google Sheet CSV export
    try {
        const effectiveSheetId = sheetId || '1KDnhL94V8-HZwsGiFA3HQ5sBYPoBT9QbEaIIOnNsl0A';
        const residents = await fetchAllResidentsFromSheet(effectiveSheetId);
        const match = residents.find(r => {
          const rPhone = String(r.phone || '').replace(/\D/g, '');
          const rRoom = String(r.roomNumber || '').trim().toLowerCase();
          const rCccd = String(r.cccd || '').replace(/\D/g, '');
          const qDigits = cleanPhone.replace(/\D/g, '');
          const qRoom = cleanPhone.toLowerCase();
          return (rPhone && rPhone === qDigits) ||
                 (rRoom && rRoom !== 'admin' && rRoom === qRoom) ||
                 (rCccd && rCccd === qDigits);
        });

        if (match) {
          const cccdDigits = String(match.cccd || '').replace(/\D/g, '');
          const isPassValid = cleanPassword === '1' ||
            cleanPassword === cccdDigits ||
            (cccdDigits.length >= 6 && cleanPassword === cccdDigits.slice(-6)) ||
            cleanPassword === match.roomNumber ||
            cleanPassword === match.phone;

          if (isPassValid) {
            // The server checks column P too; this fallback runs when the server is unreachable.
            const accountStatus = String(match.accountStatus || '').toUpperCase();
            if (accountStatus === 'TẠM NGƯNG' || accountStatus === 'TỪ CHỐI') {
              return { success: false, errorCode: 'AUTH_REJECTED', error: 'Tài khoản tạm khoá. Vui lòng liên hệ Ban quản lý.' };
            }
            if (accountStatus === 'ĐANG CHỜ DUYỆT' || accountStatus === 'CHỜ DUYỆT') {
              return { success: false, errorCode: 'AUTH_PENDING_APPROVAL', error: 'Tài khoản của bạn đang chờ chủ trọ xét duyệt.' };
            }
            storage.setItem(STORAGE_KEYS.AUTH, 'true');
            storage.setItem(STORAGE_KEYS.USER_PHONE, match.phone || cleanPhone);
            const userProfile: AuthenticatedTenantUser = {
              name: match.name,
              phone: match.phone || cleanPhone,
              cccd: match.cccd,
              email: match.email,
              dob: match.dob,
              address: match.address,
              vehicleType: match.vehicleType || 'Xe máy',
              plateNumber: match.plateNumber || '',
              roomNumber: match.roomNumber,
              building: match.roomNumber.toUpperCase().includes('LVC') ? '109/6 Lê Văn Chí' : '15/29 Đ. Số 5, Linh Trung',
              floor: 'Tầng ' + (match.roomNumber.replace(/\D/g, '')[0] || '1'),
              startDate: '01/06/2026',
              personType: 'tenant'
            };

            // Attempt to load monthly invoices
            let invoices: Invoice[] = [];
            try {
              const inv = await fetchMonthlyInvoicesFromSheet(effectiveSheetId, getCurrentMonthStr(), null, match.roomNumber, match.phone || match.name);
              if (inv) invoices = [inv];
            } catch {}

            return {
              success: true,
              isAdmin: false,
              user: userProfile,
              invoices
            };
          } else {
            return {
              success: false,
              errorCode: 'AUTH_INVALID_CREDENTIALS',
              error: 'Mật khẩu không chính xác (mặc định là 6 số cuối CCCD hoặc 1).'
            };
          }
        }
      } catch (fallbackErr: any) {
        console.error('[AuthService] Direct Sheet fallback error:', fallbackErr);
      }

      return {
        success: false,
        error: 'Số điện thoại hoặc mật khẩu không chính xác hoặc không thể kết nối tới Google Sheet.'
      };
  },

  /**
   * Authenticates user seamlessly using Zalo Mini App getAccessToken & getPhoneNumber
   */
  async loginWithZalo(sheetId?: string): Promise<AuthLoginResponse> {
    try {
      const data = await requestZaloLogin(sheetId);

      if (!data || !data.success) {
        return {
          success: false,
          errorCode: data?.errorCode || 'AUTH_INVALID_CREDENTIALS',
          error: data?.error || 'Xác thực tài khoản Zalo không thành công.'
        };
      }

      const rawUser = data.user;
      if (!rawUser || !rawUser.name) {
        return {
          success: false,
          errorCode: 'AUTH_DATA_INCOMPLETE',
          error: 'Không tìm thấy hồ sơ người thuê liên kết với số điện thoại Zalo của bạn.'
        };
      }

      const userPhone = String(rawUser.phone || data.zalo?.phone || '').trim();
      const sanitizedUser = sanitizeUser(rawUser, userPhone);

      // Persist auth tokens
      if (data.token) {
        setAuthToken(data.token);
      }
      storage.setItem(STORAGE_KEYS.AUTH, 'true');
      storage.setItem(STORAGE_KEYS.USER_PHONE, userPhone);

      return {
        success: true,
        user: sanitizedUser,
        invoices: data.invoices || [],
        token: data.token,
        isAdmin: !!data.isAdmin
      };
    } catch (err: any) {
      console.error('[AuthService] Zalo login error:', err);
      return {
        success: false,
        error: 'Lỗi đăng nhập Zalo: ' + (err.message || 'Vui lòng thử lại')
      };
    }
  },

  /**
   * Log out and completely wipe cached session data
   */
  logout(): void {
    setAuthToken(null);
    storage.removeItem(STORAGE_KEYS.AUTH);
    storage.removeItem(STORAGE_KEYS.USER_PHONE);
    storage.removeItem(STORAGE_KEYS.PROFILE_SYNCED);
    storage.removeItem(STORAGE_KEYS.MUST_CHANGE_PASSWORD);
    try {
      storage.removeItem('ecostay_invoices');
      storage.removeItem('ecostay_payment_cache');
    } catch {}
  },

  /**
   * Convert an AuthenticatedTenantUser to UserProfile for the AppContext state
   */
  mapToUserProfile(user: AuthenticatedTenantUser, existingAvatar: string): UserProfile {
    const cleanRoom = user.roomNumber
      ? (user.roomNumber.startsWith('P.') ? user.roomNumber : `P. ${user.roomNumber}`)
      : '';

    return {
      name: user.name,
      phone: user.phone,
      email: user.email || '',
      cccd: user.citizenId || user.cccd || '',
      dob: user.dob || '',
      address: user.address || '',
      avatar: existingAvatar,
      personType: user.personType,
      vehicle: {
        type: user.vehicleType || 'Xe máy',
        plateNumber: user.licensePlate || user.plateNumber || '',
        parkingSlot: 'Vị trí B1 (Tầng hầm)',
        registeredDate: '01/06/2026'
      },
      emergencyContact: {
        name: user.emergencyName || '',
        phone: user.emergencyPhone || '',
        relationship: user.emergencyRelation || ''
      },
      room: {
        roomNumber: cleanRoom,
        building: cleanRoom.toUpperCase().includes('LVC') ? 'Lê Văn Chí' : 'Trung Kim',
        floor: cleanRoom.includes('G') ? 'Tầng trệt' : `Tầng ${cleanRoom.charAt(cleanRoom.length - 3) || '2'}`,
        startDate: '01/06/2026'
      },
      contractUrl: user.contractUrl || (cleanRoom ? `HĐ-${cleanRoom.replace(/[^\w]/g, '')}` : ''),
      rentPrice: user.rentPrice || 0,
      depositAmount: user.depositAmount || 0,
      totalMonthlyAmount: user.totalMonthlyAmount || 0
    };
  }
};
