-- Thông tin pháp lý của hộ kinh doanh nhà trọ (Developer nhập). Additive only: nothing existing is changed or dropped.
-- Ngày lưu dạng YYYY-MM-DD. Không có CCCD ở đây. The same statements are mirrored in TENANT_MIGRATIONS (0031).
ALTER TABLE houses ADD COLUMN business_name TEXT;       -- tên hộ kinh doanh
ALTER TABLE houses ADD COLUMN tax_code TEXT;            -- mã số thuế = mã số hộ kinh doanh
ALTER TABLE houses ADD COLUMN reg_cert_no TEXT;         -- số Giấy chứng nhận đăng ký hộ kinh doanh
ALTER TABLE houses ADD COLUMN reg_cert_date TEXT;
ALTER TABLE houses ADD COLUMN reg_cert_place TEXT;      -- nơi cấp
ALTER TABLE houses ADD COLUMN business_line TEXT;       -- ngành nghề
ALTER TABLE houses ADD COLUMN security_cert_no TEXT;    -- giấy chứng nhận đủ điều kiện an ninh trật tự
ALTER TABLE houses ADD COLUMN security_cert_date TEXT;
ALTER TABLE houses ADD COLUMN fire_doc_no TEXT;         -- giấy tờ phòng cháy chữa cháy
ALTER TABLE houses ADD COLUMN fire_doc_date TEXT;
ALTER TABLE houses ADD COLUMN legal_note TEXT;
