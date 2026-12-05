import { defineConfig } from "vitest/config";
import { fileURLToPath } from "node:url";

export default defineConfig({
  resolve: {
    alias: { "cloudflare:workers": fileURLToPath(new URL("./test/stubs/cloudflare-workers.js", import.meta.url)) },
  },
  test: {
    include: ["test/unit/**/*.test.js", "test/integration/**/*.test.js"],
    environment: "node",
    testTimeout: 15000,
  },
});
