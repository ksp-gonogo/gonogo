// @vitest-environment node
import { execFileSync } from "node:child_process";
import { dirname, join, relative } from "node:path";
import { beforeAll, describe, expect, it } from "vitest";
import { ALLOWED_CONICS } from "./conic-in-engine.allowed";
import {
  BY_HAND,
  CONIC_HELPERS,
  type ConicUse,
  differences,
  ENGINE_FOLDERS,
  type EngineScan,
  inEngine,
  REPO_ROOT,
  scanEngine,
  scanPlanted,
} from "./conic-in-engine.scan";

/**
 * The engine asks the propagation provider where a craft will be. A two-body
 * orbit worked out inside the engine is right only while the game flies conics,
 * so every one is listed in `conic-in-engine.allowed.ts` with the reason it may
 * stay, and one that is not listed fails.
 */

const PLANT = "packages/prediction/src/planted-conic.ts";

/** Floors under the engine's own counts, so a folder that has moved or a program that resolves nothing cannot read as a clean engine. */
const MIN_FILES = 100;
const MIN_RESOLVED = 60_000;

function from(module: string): string {
  const path = relative(
    dirname(join(REPO_ROOT, PLANT)),
    join(REPO_ROOT, module),
  );
  return path.startsWith(".") ? path : `./${path}`;
}

const planted = (source: string): ConicUse[] =>
  scanPlanted("packages/prediction", PLANT, source);

const used = (uses: readonly ConicUse[]) =>
  uses.map((u) => `${u.inside}: ${u.helper}`);

/** One call of every helper, each in a function of its own. */
const EVERY_HELPER = [
  ...CONIC_HELPERS.map(
    (h, i) => `import { ${h.name} as helper${i} } from "${from(h.module)}";`,
  ),
  ...CONIC_HELPERS.map(
    (_, i) =>
      `export function calls${i}(...a: any[]) { return (helper${i} as any)(...a); }`,
  ),
].join("\n");

let ENGINE: EngineScan;
let EVERY: ConicUse[];

beforeAll(() => {
  ENGINE = scanEngine();
  EVERY = planted(EVERY_HELPER);
}, 300_000);

describe("two-body orbits inside the prediction engine", () => {
  it("BLIND check: sees a call to every helper it looks for", () => {
    expect(
      used(EVERY),
      "BLIND: the scan missed a helper it was shown, so a clean engine means nothing",
    ).toEqual(CONIC_HELPERS.map((h, i) => `calls${i}: ${h.name}`));
  });

  it("BLIND check: sees a helper passed on, renamed, or brought in through a package", () => {
    expect(
      used(
        planted(`
          import * as conic from "${from("packages/prediction/src/conic")}";
          import { stateOn } from "${from("packages/prediction/src/conic")}";
          import { solveAnomalies as sums } from "@ksp-gonogo/sitrep-sdk";
          export const through = () => conic.timeToPeriapsis as unknown;
          export const passed = (at: unknown[]) => at.map(stateOn as never);
          export const held = () => ({ stateOn });
          export const packaged = () => sums as unknown;
        `),
      ),
    ).toEqual([
      "through: timeToPeriapsis",
      "passed: stateOn",
      "held: stateOn",
      "packaged: solveAnomalies",
    ]);
  });

  it("BLIND check: sees the same maths written out", () => {
    expect(
      used(
        planted(`
          export const period = (sma: number, mu: number) => 2 * Math.PI * Math.sqrt(sma ** 3 / mu);
          export const motion = (sma: number, mu: number) => Math.sqrt(mu / Math.abs(sma) ** 3);
          export const byProduct = (a: number, mu: number) => Math.sqrt((a * a * a) / mu);
          export const open = (e: number, f: number) => e * Math.sinh(f) - f;
          export const fall = (mu: number, r: number) => -mu / (r * r);
          export const plain = (a: number, b: number) => Math.sqrt(a * a + b * b) / 2;
        `),
      ),
    ).toEqual([
      `period: ${BY_HAND.period}`,
      `motion: ${BY_HAND.period}`,
      `byProduct: ${BY_HAND.period}`,
      `open: ${BY_HAND.hyperbolic}`,
      `fall: ${BY_HAND.gravity}`,
    ]);
  });

  it("allows asking the provider, for its analytic answer too", () => {
    const paths = from("mod/sitrep-sdk/src/spine/path-source-state");
    expect(
      planted(`
        import type { PathSource } from "${paths}";
        export const asked = (source: PathSource, ask: any) =>
          source.paths([{ ...ask, analytic: true }, ask]);
        export const bodies = (source: any) => source.bodies({ answer: "analytic" });
      `),
    ).toEqual([]);
  });

  it("fails on a use nobody listed, and on an entry whose use is gone", () => {
    const [one] = EVERY;
    expect(differences([one], [])).toHaveLength(1);
    expect(differences([], ALLOWED_CONICS.slice(0, 1))).toHaveLength(1);
    const listed = { ...one, uses: 1, why: "planted" };
    expect(differences([one], [listed])).toEqual([]);
    expect(differences([one, one], [listed])).toHaveLength(1);
  });

  it("reads every file of the engine git tracks", () => {
    const tracked = execFileSync("git", ["ls-files", ...ENGINE_FOLDERS], {
      cwd: REPO_ROOT,
      encoding: "utf8",
    })
      .split("\n")
      .filter((file) => /\.tsx?$/.test(file) && inEngine(file));
    expect(tracked.length).toBeGreaterThan(MIN_FILES);
    expect(tracked.filter((file) => !ENGINE.files.includes(file))).toEqual([]);
    expect(ENGINE.resolved).toBeGreaterThan(MIN_RESOLVED);
  });

  it("finds no two-body orbit that is not listed with a reason", () => {
    expect(differences(ENGINE.uses, ALLOWED_CONICS)).toEqual([]);
    for (const entry of ALLOWED_CONICS)
      expect(entry.why, `${entry.file} ${entry.inside}`).not.toBe("");
  });
});
