import { fileURLToPath } from "node:url";
import { defineConfig } from "vitest/config";

const here = fileURLToPath(new URL(".", import.meta.url));

/**
 * The run of `scanner-drain.probe.ts`, which flies plans through the models of
 * a `gonogo-uplinks` checkout named by `GONOGO_UPLINKS`. It is never part of
 * `pnpm test`.
 */
export default defineConfig({
  root: fileURLToPath(new URL("../../packages/core", import.meta.url)),
  /* The Uplinks' sources use the app's own copy of what the app provides to an Uplink at run time. */
  resolve: {
    dedupe: [
      "@ksp-gonogo/prediction",
      "@ksp-gonogo/sitrep-sdk",
      "@ksp-gonogo/ui-kit",
      "styled-components",
      "react",
    ],
  },
  server: { fs: { strict: false } },
  test: {
    name: "scanner-drain",
    environment: "node",
    dir: here,
    include: ["**/*.probe.ts"],
    testTimeout: 300_000,
    server: { deps: { inline: [/@ksp-gonogo/, /styled-components/] } },
  },
});
