import react from "@vitejs/plugin-react";
import { defineConfig } from "vitest/config";

export default defineConfig({
  plugins: [react()],
  test: {
    environment: "happy-dom",
    include: ["src/client/**/*.test.{ts,tsx}"],
    setupFiles: ["./vitest.client.setup.ts"],
  },
});
