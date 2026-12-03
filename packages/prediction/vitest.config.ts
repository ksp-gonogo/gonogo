import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    // Tests here fly real predictions, and a CI runner can take several times a quiet machine's time.
    testTimeout: 90_000,
    hookTimeout: 90_000,
    pool: "threads",
    name: "prediction",
    environment: "node",
    globals: true,
    exclude: ["dist/**", "node_modules/**"],
  },
});
