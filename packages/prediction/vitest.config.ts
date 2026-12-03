import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    // Tests here fly real predictions, and CI runner speed varies by about 1.5x.
    testTimeout: 90_000,
    pool: "threads",
    name: "prediction",
    environment: "node",
    globals: true,
    exclude: ["dist/**", "node_modules/**"],
  },
});
