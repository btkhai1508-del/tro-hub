-- Đợt 7. Additive only: nothing existing is changed or dropped.

-- 1) Developer two-step login (TOTP). Central tables: staff lives in the central D1 only.
--    secret_enc: AES-GCM ciphertext of the TOTP secret (key derived from the TOTP_ENC_KEY secret), never clear text.
--    pending_enc: a secret shown as QR but not yet confirmed with a 6-digit code (setup in progress).
--    last_step: the last 30-second step accepted, so a code works once.
CREATE TABLE IF NOT EXISTS staff_totp (
  staff_id INTEGER PRIMARY KEY REFERENCES staff(id) ON DELETE CASCADE,
  secret_enc TEXT,
  pending_enc TEXT,
  enabled_at INTEGER,
  last_step INTEGER,
  updated_at INTEGER NOT NULL
);

-- One-time recovery codes, stored as HMAC-SHA-256 (keyed from TOTP_ENC_KEY). used_at set = spent.
CREATE TABLE IF NOT EXISTS staff_recovery_codes (
  staff_id INTEGER NOT NULL REFERENCES staff(id) ON DELETE CASCADE,
  code_hash TEXT NOT NULL,
  used_at INTEGER,
  PRIMARY KEY (staff_id, code_hash)
);

-- 2) Registration links (landlord's store; this copy serves landlords whose store is the shared D1,
--    the per-landlord Durable Object gets the same table from TENANT_MIGRATIONS).
--    Only the SHA-256 of the token is kept; one link = one room = one account, valid 7 days.
CREATE TABLE IF NOT EXISTS registration_links (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  token_hash TEXT NOT NULL UNIQUE,
  house_id TEXT NOT NULL REFERENCES houses(id),
  room_id INTEGER NOT NULL REFERENCES rooms(id),
  created_by TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL,
  used_at INTEGER,
  used_resident_id INTEGER,
  revoked_at INTEGER
);
CREATE INDEX IF NOT EXISTS registration_links_house ON registration_links(house_id, created_at);
