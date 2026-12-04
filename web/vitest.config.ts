import { fileURLToPath } from "node:url";
import { defineConfig, configDefaults } from "vitest/config";

export default defineConfig({
  resolve: {
    alias: {
      "@": fileURLToPath(new URL("./src", import.meta.url)),
      // Only the Node test runner needs this shim. Next.js enforces the real
      // server-only boundary in production and development builds.
      "server-only": fileURLToPath(new URL("./tests/server-only.ts", import.meta.url)),
    },
  },
  test: { environment: "node", clearMocks: true, exclude: [...configDefaults.exclude, "e2e/**"] },
});
