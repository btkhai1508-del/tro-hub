-- Cư dân quên mật khẩu: Chủ trọ / Ban Quản Lý Trọ đặt lại mật khẩu tạm, cư dân phải đổi ngay khi đăng nhập.
-- 1 = phải đổi mật khẩu trước khi dùng app; đổi mật khẩu thành công thì về 0. Additive only.
-- The same statement is mirrored in TENANT_MIGRATIONS (0032) for landlords on their own store.
ALTER TABLE residents ADD COLUMN must_change_password INTEGER NOT NULL DEFAULT 0;
