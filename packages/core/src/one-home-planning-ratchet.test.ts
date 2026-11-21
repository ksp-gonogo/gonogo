import { readFileSync, writeFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import {
  contractTypeNames,
  type Finding,
  listSources,
  type SourceFile,
  scanRoot,
} from "./one-home-modelling.scan";
import {
  scanConstants,
  scanFlightMaths,
  scanTopicValues,
} from "./one-home-reports";
import { ratchetRepoRoot } from "./ratchetBaseRef";

/**
 * Ratchet over the one-home reports for the prediction and core planning: a
 * physical constant, a flight calculation or a loosely built Topic value in
 * either that `one-home-planning.debt.json` does not name fails. The list only
 * shrinks. An entry whose finding has gone fails until it is removed with
 * `pnpm one-home-ratchet --update --only <substring>`, and nothing adds to it.
 */

const DEBT_FILE = new URL("./one-home-planning.debt.json", import.meta.url);
const debt: Record<string, string> = JSON.parse(
  readFileSync(DEBT_FILE, "utf8"),
);

const IN_SCOPE = /^packages\/(?:prediction\/src|core\/src\/planning)\//;

function findings(
  plain: readonly SourceFile[],
  withSupport: readonly SourceFile[],
  contract: ReadonlySet<string>,
): Finding[] {
  const named = (report: string, found: readonly Finding[]) =>
    found
      .filter((f) => IN_SCOPE.test(f.key))
      .map((f) => ({ ...f, key: `${report}:${f.key}` }));
  const all = [
    ...named("constants", scanConstants(plain)),
    ...named("maths", scanFlightMaths(plain)),
    ...named("topics", scanTopicValues(withSupport, contract)),
  ];
  return [...new Map(all.map((f) => [f.key, f])).values()];
}

const root = scanRoot(ratchetRepoRoot());
const plain = listSources(root);
const withSupport = listSources(root, { includeTestSupport: true });
const contract = contractTypeNames(root);
const found = findings(plain, withSupport, contract);
const keys = new Set(found.map((f) => f.key));

const only = process.env.ONE_HOME_UPDATE_ONLY;
if (only) {
  for (const key of Object.keys(debt)) {
    if (key.includes(only) && !keys.has(key)) delete debt[key];
  }
  writeFileSync(DEBT_FILE, `${JSON.stringify(debt, null, 2)}\n`);
}

describe("repeated calculations in the prediction and core planning", () => {
  it("is not BLIND: fails on a planted second copy from each report", () => {
    const planted: SourceFile[] = [
      {
        path: "packages/prediction/src/planted-constant.ts",
        text: "export const pressure = 101.325;",
      },
      {
        path: "packages/core/src/planning/planted-maths.ts",
        text: "export const speed = (mu: number, r: number) => Math.sqrt(mu / r);",
      },
      {
        path: "packages/core/src/planning/plantedFeeder.ts",
        text: 'export const frame = () => ({ type: "stream-data", payload: {} as Partial<object> });',
      },
    ];
    const seen = findings(planted, planted, contract).map((f) => f.key);
    expect(seen).toContain(
      "constants:packages/prediction/src/planted-constant.ts#p0",
    );
    expect(seen).toContain("maths:packages/core/src/planning/planted-maths.ts");
    expect(seen).toContain(
      "topics:packages/core/src/planning/plantedFeeder.ts",
    );
  });

  it("ignores a repeated calculation outside its scope", () => {
    const outside: SourceFile = {
      path: "packages/components/src/Planted/index.ts",
      text: "export const pressure = 101.325;",
    };
    expect(findings([outside], [outside], contract)).toEqual([]);
  });

  it("has a one-line reason on every entry", () => {
    const unexplained = Object.entries(debt)
      .filter(([, note]) => !note.trim() || note.includes("\n"))
      .map(([key]) => key);
    expect(unexplained).toEqual([]);
  });

  it("finds nothing the debt list does not name", () => {
    const added = found
      .filter((f) => !(f.key in debt))
      .map((f) => `${f.where}: ${f.detail}`);
    expect(
      added,
      "Use the shared maths, or the one home of this figure, instead of a second copy",
    ).toEqual([]);
  });

  it("names nothing that has gone", () => {
    const gone = Object.keys(debt).filter((key) => !keys.has(key));
    expect(
      gone,
      "Remove each with: pnpm one-home-ratchet --update --only <substring>",
    ).toEqual([]);
  });
});
