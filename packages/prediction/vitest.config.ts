import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    testTimeout: 30_000,
    pool: "threads",
    name: "prediction",
    environment: "node",
    globals: true,
    exclude: ["dist/**", "node_modules/**"],
  },
});
