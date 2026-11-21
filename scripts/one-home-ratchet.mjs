#!/usr/bin/env node
/**
 * Runs the ratchet over repeated calculations in the prediction and core
 * planning (`packages/core/src/one-home-planning-ratchet.test.ts`).
 *
 * Usage:
 *   pnpm one-home-ratchet                            check against the debt list
 *   pnpm one-home-ratchet --update --only <substring>  remove matching entries whose finding has gone
 *
 * An update without `--only` is refused, and no update ever adds an entry.
 */
import { spawnSync } from "node:child_process";

const args = process.argv.slice(2);
const update = args.includes("--update");
const at = args.indexOf("--only");
const only = at >= 0 ? args[at + 1] : undefined;

if (update && !only) {
  console.error(
    "one-home-ratchet: --update needs --only <substring>, so one run cannot rewrite entries it was not asked about",
  );
  process.exit(2);
}

const result = spawnSync(
  "pnpm",
  [
    "--filter",
    "@ksp-gonogo/core",
    "exec",
    "vitest",
    "run",
    "--config",
    "vitest.scans.config.ts",
    "src/one-home-planning-ratchet.test.ts",
  ],
  {
    stdio: "inherit",
    env: {
      ...process.env,
      ...(update ? { ONE_HOME_UPDATE_ONLY: only } : {}),
    },
  },
);
process.exit(result.status ?? 1);
