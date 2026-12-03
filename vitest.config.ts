// Tests run inside the real Cloudflare Workers runtime (workerd) via the Cloudflare Vitest plugin.
// The database migrations are read here (in Node.js) and applied to a fresh local D1 before tests.
import { cloudflareTest, readD1Migrations } from "@cloudflare/vitest-plugin";
import { defineConfig } from "vitest/config";

export default defineConfig(async () => {
  const migrations = await readD1Migrations("./migrations");
  return {
    plugins: [
      cloudflareTest({
        wrangler: { configPath: "./wrangler.jsonc" },
        miniflare: {
          bindings: {
            TEST_MIGRATIONS: migrations,
            // Fake secrets for tests only (real ones live in Cloudflare).
            WHATSAPP_TOKEN: "test-token",
            WHATSAPP_APP_SECRET: "test-app-secret",
            WHATSAPP_VERIFY_TOKEN: "test-verify-token",
            COINGECKO_API_KEY: "test-cg-key",
            HELIUS_API_KEY: "test-helius-key",
            ANTHROPIC_API_KEY: "test-anthropic-key",
            SPEKO_API_KEY: "test-speko-key",
            ADMIN_TOKEN: "test-admin-token-for-unit-tests-only",
          },
        },
      }),
    ],
    test: { setupFiles: ["./test/apply-migrations.ts"] },
  };
});
