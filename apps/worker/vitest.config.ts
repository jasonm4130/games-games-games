import { cloudflareTest } from "@cloudflare/vitest-pool-workers";
import { defineConfig } from "vitest/config";

// Server tests run inside the Workers runtime (Miniflare). Client component/hook tests run in
// `vitest.client.config.ts` on `happy-dom`. We use a minimal local config rather than pointing at
// wrangler.jsonc, because the AI and Vectorize bindings are remote-only (`remote: true`).
export default defineConfig({
  plugins: [
    cloudflareTest({
      miniflare: {
        compatibilityDate: "2026-06-13",
        compatibilityFlags: ["nodejs_compat"],
      },
    }),
  ],
  test: {
    include: ["src/server/**/*.test.ts"],
  },
});
