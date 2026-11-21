import { describe, expect, it } from "vitest";
import { FLIGHT_MATHS_DEBT } from "./one-home-modelling.debt";
import {
  gradeAgainstDebt,
  listSources,
  printReport,
  type SourceFile,
  scanRoot,
} from "./one-home-modelling.scan";
import { HOMES, scanFlightMaths } from "./one-home-reports";
import { ratchetRepoRoot } from "./ratchetBaseRef";

/**
 * One-home report 3: flight maths.
 *
 * Orbital elements, Kepler anomalies, gravity, vis-viva, atmosphere pressure
 * and Δv are computed in the shared maths and nowhere else. This lists every
 * module outside those homes that defines such a function or writes the
 * formula inline.
 *
 * Shared homes found in the tree (a module under one of these is never listed):
 * - `mod/sitrep-sdk/src/spine/`: `kepler.ts` (anomalies, state to elements,
 *   propagation), `orbit-patches.ts`, `orbit-trajectory.ts`, `propagation.ts`,
 *   `body-derivations.ts` (escape speed from a body's gravitational
 *   parameter), and their siblings in that directory
 * - `mod/sitrep-sdk/src/maths/`: the entry a worker can import without the
 *   rest of the sdk, where it exists
 * - `mod/sitrep-sdk/src/unit-system/`: standard gravity
 * - `packages/core/src/calc/`: the app's own transfer and body maths
 * - `packages/prediction/src/bodyTransfer.ts` and `lambert.ts`: the one transfer
 *   solver, which the Flight Plan and the Maneuver Planner both call
 * - `packages/prediction/src/solveLanding.ts`: the one landing burn solve, which
 *   Landing Status and the pilot both call
 *
 * Signals, any one of which lists a module:
 * - it defines a function or arrow whose name matches `NAME_PATTERNS`
 *   (elements, anomaly conversions, Kepler solves, vis-viva and orbital speed,
 *   gravity at a radius, atmosphere pressure, Δv and the rocket equation,
 *   period and apsides)
 * - it writes a gravitational-parameter formula inline: a `Math.sqrt` over an
 *   expression containing `mu` or `gravParameter`, or `Math.log` on the same
 *   line as standard gravity
 * - it carries a physical-constant literal (report 1), because a module that
 *   writes `g0` down is doing the maths
 *
 * A module that imports one of the homes still lists when it also defines the
 * function, and the line records whether it imports a home, since a module
 * that does both is the likeliest to be a second copy. Names that read a Topic
 * or format a figure (`use...`, `format...`, `render...`) are skipped, since
 * they present a value rather than compute it. Report only: a finding never
 * fails; the test fails as `BLIND` or on a broken scan.
 *
 * Scope: the shared source scope. Tests, fixtures and test-support
 * directories are skipped.
 */

const sources = listSources(scanRoot(ratchetRepoRoot()));
const report = gradeAgainstDebt(
  "one-home flight maths",
  scanFlightMaths(sources),
  FLIGHT_MATHS_DEBT,
  sources.length,
);
printReport(report);

describe("one-home report: flight maths", () => {
  it("read a believable number of source files", () => {
    expect(sources.length).toBeGreaterThan(1000);
  });

  it("finds every shared home it names", () => {
    for (const home of HOMES.filter(
      (re) => !re.test("mod/sitrep-sdk/src/maths/"),
    )) {
      expect(sources.some((s) => home.test(s.path))).toBe(true);
    }
  });

  it("carries a reason on every debt entry", () => {
    expect(report.unexplained).toEqual([]);
  });

  it("is not BLIND: sees each kind of planted second copy outside the homes", () => {
    const planted: SourceFile[] = [
      {
        path: "packages/planted/src/a.ts",
        text: "export function solveKeplerEquation(m: number, e: number) { return m + e; }",
      },
      {
        path: "packages/planted/src/b.ts",
        text: "export const speed = (mu: number, r: number) => Math.sqrt(mu / r);",
      },
      {
        path: "packages/planted/src/c.ts",
        text: "export const g = 9.80665;",
      },
      {
        path: "packages/planted/src/d.ts",
        text: "export const surfaceGravityAt = (r: number) => r;",
      },
    ];
    expect(scanFlightMaths(planted).map((f) => f.key)).toEqual(
      planted.map((p) => p.path),
    );
  });

  it("skips a module inside a home and a name that only formats", () => {
    const quiet: SourceFile[] = [
      {
        path: "mod/sitrep-sdk/src/spine/kepler.ts",
        text: "export function solveKepler() { return 1; }",
      },
      {
        path: "packages/planted/src/f.ts",
        text: "export const formatDeltaV = (v: number) => String(v);",
      },
    ];
    expect(scanFlightMaths(quiet)).toEqual([]);
  });
});
