# Kế hoạch Đợt 7 + Google Authenticator cho Developer (29/11/2026)

Nhánh: `work-batch` (đã gộp 2 commit docs mới của `worker-source-of-truth`; không reset vì `work-batch` đang chứa 23 commit đã có trên `main` mà `worker-source-of-truth` chưa có).
Migration mới: `0030` (file mới nhất hiện có là `0029_month_people_and_alerts.sql`).

## Hiện trạng (đã kiểm tra, không làm lại)
- Đăng nhập Worker đã có khoá sai 6 lần + "Bạn còn x lần" (`cloudflare/src/loginLimit.ts`, bảng `login_attempts`).
- Đăng ký công khai (`POST /api/auth/register` trên Worker) chỉ nhận phòng; danh sách phòng ở form là cố định (`DEFAULT_ROOM_NUMBERS`), không có ô Căn trọ → nhiều căn thì báo `HOUSE_REQUIRED`.
- Đã có `OfflineBanner` (Layout + AdminPortal), chữ cũ; chưa chặn thao tác ghi.
- Ô "Đang cập nhật dữ liệu…" nằm cạnh tiêu đề trong `AdminPortal.tsx` (~dòng 2360).
- Thư viện `qrcode` đã có sẵn, không cần thêm gói.

## Bảng / cột mới (migration 0030, chỉ viết file + test local, CHƯA áp dụng production)
D1 trung tâm:
- `staff_totp(staff_id PK, secret_enc, pending_enc, enabled_at, last_step, updated_at)` — khoá TOTP mã hoá AES-GCM, `last_step` chống dùng lại mã.
- `staff_recovery_codes(staff_id, code_hash, used_at, PK(staff_id, code_hash))` — 10 mã, lưu HMAC-SHA-256.

Kho của chủ trọ (cả hai backend: D1 trong 0030 và `TENANT_MIGRATIONS` cho kho riêng; thêm vào `TENANT_TABLES` + danh sách của test tĩnh):
- `registration_links(id, token_hash UNIQUE, house_id, room_id, created_by, created_at, expires_at, used_at, used_resident_id, revoked_at)`.

## Quyết định của người dùng (29/11)
- BỎ bước nhập SĐT chủ trọ. Ở chế độ worker, tab "Đăng ký mới" trên trang đăng nhập không còn form, chỉ ghi
  "Vui lòng liên hệ chủ trọ để được gửi link đăng ký." Cư dân chỉ đăng ký qua link. Chế độ Google Sheet giữ nguyên.
- Bố cục form mới (Họ tên + SĐT + Giới tính một dòng; Căn trọ + Số phòng dòng sau, khoá cứng) dùng cho trang đăng ký qua link.
- Link: chủ trọ tạo cho mọi căn của mình; quản lý chỉ căn mình quản lý. Nằm trong Quản lý tài khoản → Tạo tài khoản mới (chế độ Điền hộ / Tạo link).
- Đăng ký qua link vẫn CHỜ DUYỆT. Link lưu dạng băm (chỉ sao chép lúc vừa tạo; danh sách link đang mở có nút Thu hồi).
- Face ID / passkey: để đợt sau; đợt này làm mã 6 số TOTP. Giữ ngoại lệ thiếu TOTP_ENC_KEY (production đã có khoá nên vẫn bắt buộc).

## API mới (Worker)
- `POST /api/auth/register` công khai: giữ nguyên (Sheet mode dùng Express; worker mode frontend không còn gọi).
- `GET|POST /api/houses/:id/register-links`, `DELETE /api/houses/:id/register-links/:linkId` — chỉ chủ trọ / quản lý của căn.
- `GET /api/public/register-link/:token`, `POST /api/public/register-link/:token` — trả tên căn + phòng; đăng ký đúng phòng đó; đánh dấu đã dùng nguyên tử (`UPDATE … WHERE used_at IS NULL AND revoked_at IS NULL AND expires_at > now RETURNING`). Mã sai đếm theo IP.
  Mã link: `<ownerId>.<32 byte ngẫu nhiên base64url>`, chỉ lưu băm SHA-256, hạn 7 ngày, một link = một tài khoản.
- TOTP: `POST /api/auth/login` với Developer (khi có `TOTP_ENC_KEY`) không trả phiên mà trả `{mfa: 'setup'|'verify', challenge}` (challenge sống 5 phút, không dùng được cho API nào khác);
  `POST /api/auth/mfa/setup`, `POST /api/auth/mfa/enable` (trả phiên + 10 mã khôi phục, hiện một lần), `POST /api/auth/mfa/verify` (mã 6 số hoặc mã khôi phục);
  `POST /api/dev/staff/:id/mfa-reset` (Developer khác đặt lại; không tự đặt lại cho mình).
  Phiên Developer mang cờ `mfa`; `requireAuth` từ chối phiên Developer không có cờ → phiên Developer cũ hết hiệu lực khi deploy, phải đăng nhập lại.
  Sai mã tính như sai mật khẩu (`loginFailure`). TOTP RFC 6238 SHA-1/6 số/30 giây, ±1 bước; viết bằng Web Crypto. Khoá AES dẫn từ `env.TOTP_ENC_KEY` bằng HKDF nên mọi định dạng khoá đều dùng được.

## Frontend
- `LoginPage.tsx`: tab Đăng ký mới (worker) chỉ còn lời nhắn liên hệ chủ trọ; màn mã 6 số; màn thiết lập (QR, chuỗi khoá, mã xác nhận, bộ mã khôi phục); báo mất mạng + tự tải lại khi có mạng.
- Trang mới `/dang-ky/:token` (đăng ký qua link, căn/phòng khoá cứng).
- `AdminPortal.tsx` (grep, sửa cục bộ): Đăng ký mới có 2 chế độ (Điền hộ / Tạo link), không chữ giải thích; bỏ ô "Đang cập nhật"; lớp loading toàn trang (component mới `FullPageLoading`, có cả bottom bar, `prefers-reduced-motion`).
- `DeveloperPortal.tsx`: nút "Đặt lại 2 bước" cho Developer khác.
- `src/lib/api.ts` / `workerFetch`: ngoại tuyến thì chặn mọi request ghi (POST/PUT/PATCH/DELETE) và báo "Mất kết nối internet, vui lòng chờ chút!"; `OfflineBanner` đổi chữ thành "Đang ngoại tuyến".
- Chế độ Google Sheet không đổi.

## Kiểm thử
- `cloudflare/`: test TOTP (vector RFC 6238, ±1 bước, chống dùng lại, mã hoá/giải mã), luồng login Developer (setup → enable → verify, mã khôi phục dùng một lần, reset bởi Developer khác, API trả 401 trước khi xong mã), khoá khi sai nhiều lần, không có khoá thì đăng nhập như cũ; link đăng ký trên cả hai backend (hết hạn, dùng lại, thu hồi, sai quyền, sai căn, giới hạn IP); test không lộ bí mật (quét log `console`, body lỗi, bảng `audit_log`).
- `npm run lint`, `npm run test:lib`, `npm test` trong `cloudflare/`, `npm run build` rồi `git checkout app-config.json`.
- Ảnh Playwright 390px + 1280px: tab đăng ký (lời nhắn), trang đăng ký qua link, tạo link, loading toàn trang, mất kết nối, QR + mã 6 số.

## Commit theo nhóm
1. Migration 0030 + TOTP Worker + test. 2. Link đăng ký Worker + test. 3. Trang đăng ký qua link + tab đăng ký worker. 4. Admin: chế độ link + loading toàn trang. 5. Mất mạng. 6. Frontend TOTP + Developer reset.
