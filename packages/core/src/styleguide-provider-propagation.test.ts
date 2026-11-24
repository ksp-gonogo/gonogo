// @vitest-environment node
import { execFileSync } from "node:child_process";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  PROPAGATION_ALLOWED,
  PROPAGATION_DEBT,
} from "./provider-propagation.debt";
import {
  goneDebt,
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
      providerPropagationVerdict(RESULT, PROPAGATION_ALLOWED, PROPAGATION_DEBT),
    ).toBeNull();
  });

  it("holds no debt the tree has paid", () => {
    expect(goneDebt(RESULT, PROPAGATION_DEBT)).toEqual([]);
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
      PROPAGATION_DEBT,
    );
    expect(verdict).toContain("packages/prediction/src/planted.ts:2");
    expect(verdict).not.toContain(":3");
    expect(verdict).not.toContain(":4");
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
        PROPAGATION_DEBT,
      ),
    ).toMatch(/^BLIND/);
  });
});
