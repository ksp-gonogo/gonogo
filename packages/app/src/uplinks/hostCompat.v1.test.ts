// @vitest-environment node
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { checkUplinkCompat, type GonogoUplinkManifest } from "@ksp-gonogo/core";
import { CONTRACT_MAJOR, CONTRACT_MINOR } from "@ksp-gonogo/sitrep-sdk";
import { describe, expect, it } from "vitest";
import { hostCompat } from "./hostCompat";

/**
 * What the v1.0.0 tag's `compat-versions.ts` carries: the numbers a client
 * built against the 1.0.0 sdk and ui-kit writes into its manifest.
 */
const BUILT_AGAINST_1_0_0 = {
  apiVersion: "7.0.0",
  contractMajor: 52,
  contractMinor: 2,
};

const REPO_ROOT = join(import.meta.dirname, "..", "..", "..", "..");

const appVersion: string = JSON.parse(
  readFileSync(join(REPO_ROOT, "packages/app/package.json"), "utf8"),
).version;

const manifest: GonogoUplinkManifest = {
  id: "built-for-1-0-0",
  version: "1.0.0",
  minAppVersion: "1.0.0",
  integrity: "sha256-deadbeef",
  ...BUILT_AGAINST_1_0_0,
};

const host = {
  apiVersion: hostCompat.apiVersion,
  contractMajor: CONTRACT_MAJOR,
  contractMinor: CONTRACT_MINOR,
  appVersion,
};

interface LedgerFile {
  pending: { breaks: { key: string }[] };
}

/* A release carrying any of these moves the major, and the freeze that makes it empties the list. */
const pendingBreaks = (): { key: string }[] => {
  const ledger: LedgerFile = JSON.parse(
    readFileSync(
      join(REPO_ROOT, "mod/sitrep-sdk/extension-api.ledger.json"),
      "utf8",
    ),
  );
  return ledger.pending.breaks;
};

const major = (version: string) => Number(version.split(".")[0]);
const SHIPPED_MAJOR = major(BUILT_AGAINST_1_0_0.apiVersion);
const verdictAt = (apiVersion: string) =>
  checkUplinkCompat(manifest, { ...host, apiVersion }).verdict;

describe("an Uplink client built against the 1.0.0 sdk and ui-kit", () => {
  it("passes the host's compat gate only while the host's extension API major is the one 1.0.0 shipped", () => {
    expect(checkUplinkCompat(manifest, host).verdict === "refuse").toBe(
      major(host.apiVersion) !== SHIPPED_MAJOR,
    );
  });

  it("is refused by the 1.1 app, whose release moves the major for the surface it breaks", () => {
    const next = major(host.apiVersion) + (pendingBreaks().length > 0 ? 1 : 0);
    expect(verdictAt(`${next}.0.0`)).toBe("refuse");
  });
});
