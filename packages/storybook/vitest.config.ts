import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    name: "storybook",
    environment: "node",
    include: ["scripts/**/*.test.ts"],
    // As core has it: a busy runner can hold a slow model test past the 5 s default.
    testTimeout: 90_000,
  },
});
