// @vitest-environment node
import { readdirSync, readFileSync, statSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import {
  ALLOWED,
  commandedButtonsIn,
  PLANTED,
  type SwitchFinding,
} from "./commanded-switch.scan";
import { scanScope } from "./scanScope";
import { styleguideScanRoots } from "./styleguideScanRoots";

/**
 * A game command that sets something on or off is drawn as a two-sided switch,
 * with both settings written on it and each side sending its own value. It is
 * never one button that sends the opposite of the state shown, nor a Start
 * button beside a Stop button. `commanded-switch.scan.ts` names each shape
 * refused.
 *
 * `ALLOWED_USES` holds the uses that stay, at their exact count and with the
 * reason. A file above its count, a file not listed and an entry above what
 * its file holds all fail, so the list only shrinks.
 */

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = join(HERE, "..", "..", "..");

const ALLOWED_USES: Record<string, { count: number; why: string }> = {
  "packages/components/src/ActionGroup/ActionGroupView.tsx": {
    count: 1,
    why: "a group with no command that sets it on or off, such as Stage, can only be toggled",
  },
  "packages/components/src/AdministrationBuilding/ShortForm.tsx": {
    count: 1,
    why: "taking and ending a strategy are two contracts, each with its own cost and confirmation",
  },
  "packages/components/src/CrewStatus/EvaKerbalRow.tsx": {
    count: 1,
    why: "the lamp is an icon toggle in the kerbal's title line",
  },
  "packages/components/src/PartPanels/GameWindowPanel.tsx": {
    count: 2,
    why: "a radio and a grid of radios send only the side chosen, so they have no off command",
  },
  "packages/components/src/WarpControl/WarpControlView.tsx": {
    count: 1,
    why: "pause is a play and pause icon toggle beside the warp rate",
  },
  "packages/components/src/WarpControl/styles.tsx": {
    count: 1,
    why: "draws one rung of the warp rates, a choice of several",
  },
  "packages/ui-kit/src/TinyEssentials.tsx": {
    count: 2,
    why: "draws the tiny control it is given, which this scan checks where it is described",
  },
};

/** Tests, type tests, stories and probes, none of which ship. */
const NOT_SHIPPED = /\.(test|test-d|stories|probe|d)\.tsx?$/;
const SKIPPED_DIRS = new Set([
  "node_modules",
  "dist",
  "__generated__",
  "__fixtures__",
]);

function walk(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    if (SKIPPED_DIRS.has(name)) return [];
    const full = join(dir, name);
    if (statSync(full).isDirectory()) return walk(full);
    return /\.tsx?$/.test(name) && !NOT_SHIPPED.test(name) ? [full] : [];
  });
}

function problemsOf(
  found: Map<string, SwitchFinding[]>,
  allowed: typeof ALLOWED_USES,
  covers: (rel: string) => boolean,
): string[] {
  const over = [...found].flatMap(([rel, findings]) =>
    findings.length > (allowed[rel]?.count ?? 0)
      ? findings.map((f) => `${rel}:${f.line}: ${f.rule}, ${f.why}`)
      : [],
  );
  const stale = Object.entries(allowed).flatMap(([rel, { count }]) => {
    const held = found.get(rel)?.length ?? 0;
    return covers(rel) && held < count
      ? [`${rel}: the list says ${count} and the file holds ${held}; lower it`]
      : [];
  });
  return [...over, ...stale];
}

const scope = scanScope();
const files = styleguideScanRoots(REPO_ROOT)
  .flatMap((root) => walk(join(REPO_ROOT, root)))
  .map((full) => relative(REPO_ROOT, full));

describe("a game command with an on and an off side is drawn as a switch", () => {
  it.each(Object.entries(PLANTED))("sees %s (BLIND otherwise)", (_, {
    rule,
    source,
  }) => {
    expect(commandedButtonsIn("plant.tsx", source).map((f) => f.rule)).toEqual([
      rule,
    ]);
  });

  it.each(Object.entries(ALLOWED))("leaves %s alone", (_, source) => {
    expect(commandedButtonsIn("plant.tsx", source)).toEqual([]);
  });

  it("finds none in the tree beyond the uses it lists", () => {
    /* A walk that reaches only a handful of files has stopped reaching the tree. */
    expect(files.length).toBeGreaterThan(500);
    const found = new Map<string, SwitchFinding[]>();
    for (const rel of files.filter(scope.covers)) {
      const source = readFileSync(join(REPO_ROOT, rel), "utf8");
      const findings = commandedButtonsIn(rel, source);
      if (findings.length > 0) found.set(rel, findings);
    }
    expect(
      problemsOf(found, ALLOWED_USES, scope.covers),
      "Draw a command that sets something on or off as <CommandedPaddle> from " +
        "@ksp-gonogo/ui-kit, a tiny one with the tiny control's paddle, a part " +
        "action with its switch, and a choice of several as a segmented control.",
    ).toEqual([]);
  });

  it("fails a file above its count, a file not listed and a stale entry", () => {
    const one: SwitchFinding = { line: 1, rule: "opposite pair", why: "x" };
    const found = new Map([
      ["a.tsx", [one, one]],
      ["b.tsx", [one]],
    ]);
    const allowed = {
      "a.tsx": { count: 1, why: "x" },
      "c.tsx": { count: 1, why: "x" },
    };
    const problems = problemsOf(found, allowed, () => true);
    expect(problems.map((p) => p.slice(0, 5))).toEqual([
      "a.tsx",
      "a.tsx",
      "b.tsx",
      "c.tsx",
    ]);
  });
});
