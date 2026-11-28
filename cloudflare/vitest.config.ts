/**
 * Tests run inside the Workers runtime (Miniflare) with the real wrangler.toml bindings and a
 * fresh local D1 that every migration in ./migrations is applied to. Secrets are test values.
 *   npm test
 */
import { cloudflareTest, readD1Migrations } from '@cloudflare/vitest-plugin';
import { defineConfig } from 'vitest/config';

export default defineConfig(async () => {
  const migrations = await readD1Migrations('./migrations');
  return {
    plugins: [
      cloudflareTest({
        wrangler: { configPath: './wrangler.toml' },
        miniflare: {
          r2Buckets: ['AVATARS'], // ảnh đại diện: đang tắt trong wrangler.toml, test vẫn chạy với một bucket giả
          bindings: {
            TEST_MIGRATIONS: migrations,
            JWT_SECRET: 'test-jwt-secret-only-for-vitest',
            TOTP_ENC_KEY: 'test-totp-key-only-for-vitest-not-real', // khoá giả; khoá thật đặt bằng dashboard Cloudflare
            CCCD_KEY: 'AAECAwQFBgcICQoLDA0ODxAREhMUFRYXGBkaGxwdHh8=', // 32 test bytes, base64
            SHEET_WRITES: 'off',
            ZALO_APP_SECRET: 'test-zalo-secret',
          },
        },
      }),
    ],
    test: { setupFiles: ['./test/apply-migrations.ts'] },
  };
});
