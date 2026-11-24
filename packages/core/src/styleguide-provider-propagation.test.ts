// @vitest-environment node
import { execFileSync } from "node:child_process";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  PROPAGATION_ALLOWED,
  PROPAGATION_DEBT,
  PROPAGATION_DEBT_DELAY_RECKONING,
} from "./provider-propagation.debt";
import {
  goneDebt,
  keplerSolversIn,
  propagationIn,
  providerPropagationVerdict,
  scanProviderPropagation,
} from "./provider-propagation.scan";

/**
 * Every propagation goes through the elected provider, its analytic answer as
 * much as its accurate one. Core moving an orbit through time itself is held
 * to the debt list. Planted sources are assembled at runtime so this file never
 * holds the calls it looks for.
 */

const RESULT = scanProviderPropagation();
const CALL = ["state", "On"].join("");
const STEP = ["try", "Solve"].join("");
const SINE = ["Math", "sin"].join(".");
const SINH = ["Math", "sinh"].join(".");
const ALL_DEBT = {
  ...PROPAGATION_DEBT,
  ...PROPAGATION_DEBT_DELAY_RECKONING,
};

describe("styleguide: core asks the elected provider to propagate", () => {
  it("reads the app's packages, the conic's own file among them", () => {
    console.info(
      `[provider-propagation] read ${RESULT.read.length} source files`,
    );
    expect(RESULT.read.length).toBeGreaterThan(500);
    expect(RESULT.read).toContain("packages/prediction/src/conic.ts");
    expect(RESULT.read).toContain(
      "packages/components/src/Rendezvous/geometry/kepler.ts",
    );

    // A second, independent listing: every app file that names the conic's state call must be among what the scan read.
    const named = execFileSync(
      "git",
      [
        "grep",
        "-l",
        CALL,
        "--",
        "packages/prediction/src",
        "packages/core/src",
        "packages/components/src",
        "packages/app/src",
      ],
      { cwd: join(import.meta.dirname, "..", "..", ".."), encoding: "utf8" },
    )
      .split("\n")
      .filter(
        (file) =>
          /\.tsx?$/.test(file) &&
          !/(\.test\.|\/test\/|\/testing\/|__fixtures__|\.scan\.ts$|\.debt\.ts$)/.test(
            file,
          ),
      );
    expect(named.length).toBeGreaterThan(3);
    const read = new Set(RESULT.read);
    for (const file of named) expect(read, file).toContain(file);
  });

  it("finds no propagation outside the allow-list and the debt list", () => {
    expect(
      providerPropagationVerdict(RESULT, PROPAGATION_ALLOWED, ALL_DEBT),
    ).toBeNull();
  });

  it("holds no debt the tree has paid", () => {
    expect(goneDebt(RESULT, ALL_DEBT)).toEqual([]);
  });

  it("keeps the two debt groups apart", () => {
    const both = Object.keys(PROPAGATION_DEBT).filter(
      (key) => key in PROPAGATION_DEBT_DELAY_RECKONING,
    );
    expect(both).toEqual([]);
  });

  it("reads the SDK's steppers and the Uplinks' client code", () => {
    expect(RESULT.read).toContain("mod/sitrep-sdk/src/spine/body-pose.ts");
    expect(
      RESULT.read.some((file) => /^mod\/[^/]+Uplink\/client\/src\//.test(file)),
    ).toBe(true);
  });

  it("fails on a planted propagation, whatever it is imported as", () => {
    const planted = {
      read: ["packages/prediction/src/planted.ts"],
      hits: propagationIn(
        [
          `import { ${CALL} as at } from "./conic";`,
          `const s = at(orbit, 100);`,
          `// ${CALL}(orbit, 100)`,
          `const t = "${CALL}(orbit, 100)";`,
        ].join("\n"),
        "packages/prediction/src/planted.ts",
      ),
    };
    const verdict = providerPropagationVerdict(
      planted,
      PROPAGATION_ALLOWED,
      ALL_DEBT,
    );
    expect(verdict).toContain("packages/prediction/src/planted.ts:2");
    expect(verdict).not.toContain(":3");
    expect(verdict).not.toContain(":4");
  });

  it("fails on a planted call of an SDK stepper, by any import", () => {
    const planted = [
      `import { ${STEP} } from "@ksp-gonogo/sitrep-sdk";`,
      `import { ${STEP} as step } from "./kepler-reckoning";`,
      `import * as sdk from "@ksp-gonogo/sitrep-client";`,
      `${STEP}(a, 1);`,
      `step(a, 1);`,
      `sdk.${STEP}(a, 1);`,
      `// ${STEP}(a, 1)`,
      `const t = "${STEP}(a, 1)";`,
    ].join("\n");
    const hits = propagationIn(planted, "packages/core/src/planted.ts");
    expect(hits.map((hit) => hit.line)).toEqual([4, 5, 6]);
    expect(
      providerPropagationVerdict(
        { read: ["x"], hits },
        PROPAGATION_ALLOWED,
        ALL_DEBT,
      ),
    ).toContain(`planted.ts:4,5,6 ${STEP}`);
  });

  it("fails on a planted private Kepler solver, whatever it is called", () => {
    const newton = [
      `function anything(m: number, e: number) {`,
      `  let x = m;`,
      `  for (let i = 0; i < 30; i++) x -= (x - e * ${SINE}(x) - m) / (1 - e * Math.cos(x));`,
      `  return x;`,
      `}`,
    ].join("\n");
    const hyperbolic = [
      `const other = (m: number, e: number) => {`,
      `  let h = m;`,
      `  while (Math.abs(h) > 1e-9) h -= (e * ${SINH}(h) - h - m) / (e * Math.cosh(h) - 1);`,
      `  return h;`,
      `};`,
    ].join("\n");
    const fixedPoint = [
      `function third(m: number, e: number) {`,
      `  let x = m;`,
      `  for (let i = 0; i < 30; i++) x = m + e * ${SINE}(x);`,
      `  return x;`,
      `}`,
    ].join("\n");
    expect(
      keplerSolversIn(newton, "packages/core/src/planted.ts").map((h) => h.key),
    ).toEqual(["packages/core/src/planted.ts#anything"]);
    expect(
      keplerSolversIn(hyperbolic, "packages/core/src/planted.ts").map(
        (h) => h.key,
      ),
    ).toEqual(["packages/core/src/planted.ts#other"]);
    expect(
      keplerSolversIn(fixedPoint, "packages/core/src/planted.ts").map(
        (h) => h.key,
      ),
    ).toEqual(["packages/core/src/planted.ts#third"]);
  });

  it("sees a named SDK wrapper called outside the SDK and not inside it", () => {
    const wrapper = ["solve", "Orbit"].join("");
    const source = [
      `import { ${wrapper} } from "@ksp-gonogo/sitrep-sdk";`,
      `${wrapper}(a, 1, 2);`,
    ].join("\n");
    expect(
      propagationIn(source, "packages/components/src/planted.ts").map(
        (hit) => hit.key,
      ),
    ).toEqual([`packages/components/src/planted.ts#${wrapper}`]);
    expect(
      propagationIn(source, "mod/sitrep-sdk/src/spine/planted.ts"),
    ).toEqual([]);
  });

  it("does not take a loop of sines for a Kepler solver", () => {
    const wave = [
      `function rings(n: number, r: number) {`,
      `  const out = [];`,
      `  for (let i = 0; i < n; i++) out.push(r * ${SINE}(i) - n);`,
      `  return out;`,
      `}`,
      `function once(m: number, e: number) {`,
      `  return m - e * ${SINE}(m);`,
      `}`,
    ].join("\n");
    expect(keplerSolversIn(wave, "packages/core/src/planted.ts")).toEqual([]);
  });

  it("finds nothing in a provider ask, analytic or accurate", () => {
    expect(
      propagationIn(
        [
          `import { FlightPaths } from "./flightPaths";`,
          `await paths.coast(from, until, true);`,
          `await paths.coast(from, until);`,
        ].join("\n"),
        "packages/prediction/src/planted.ts",
      ),
    ).toEqual([]);
  });

  it("fails as BLIND when it reads no files", () => {
    expect(
      providerPropagationVerdict(
        scanProviderPropagation(["missing.ts"]),
        PROPAGATION_ALLOWED,
        ALL_DEBT,
      ),
    ).toMatch(/^BLIND/);
  });
});
