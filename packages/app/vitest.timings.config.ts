import { defineConfig, mergeConfig } from "vitest/config";
import base from "./vitest.config";

// Run by hand to time a prediction's spread, with SPREAD_OUT naming where the figures are written. `pnpm test` never includes it.
export default mergeConfig(
  base,
  defineConfig({
    test: {
      name: "app-timings",
      include: ["src/telemetry/predictionSpreadTimings.probe.tsx"],
    },
  }),
);
