import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  conceptViolations,
  type DeclaredStep,
  declaredSteps,
} from "./concept-check";
import { CONCEPTS } from "./concepts";
import {
  listSources,
  type SourceFile,
  scanRoot,
} from "./one-home-modelling.scan";
import { ratchetRepoRoot } from "./ratchetBaseRef";

/**
 * A plan step that represents something a widget handles shares that widget's
 * one implementation. Core steps must say what they represent or that nothing
 * owns them. There is no debt list.
 */

const root = scanRoot(ratchetRepoRoot());
const sources = listSources(root);
const stepSource = readFileSync(
  join(root, "packages/components/src/FlightPlan/coreSteps.ts"),
  "utf8",
);
const steps = declaredSteps(stepSource);

const without = (path: string, name: string): SourceFile[] =>
  sources.map((s) =>
    s.path === path ? { ...s, text: s.text.replaceAll(name, "renamed") } : s,
  );

describe("plan steps and the concepts they represent", () => {
  it("reads every core step", () => {
    expect(steps.length).toBeGreaterThanOrEqual(12);
  });

  it("has every concept represented by a core step", () => {
    const used = new Set(
      steps.flatMap((s) =>
        s.represents && "concept" in s.represents ? [s.represents.concept] : [],
      ),
    );
    expect(CONCEPTS.map((c) => c.id).filter((id) => !used.has(id))).toEqual([]);
  });

  it("finds no step, widget or implementation out of line", () => {
    expect(conceptViolations(CONCEPTS, steps, sources)).toEqual([]);
  });

  describe("is not BLIND", () => {
    it("sees a core step that declares nothing", () => {
      const bare: DeclaredStep[] = [...steps, { key: "planted" }];
      expect(conceptViolations(CONCEPTS, bare, sources)).toContain(
        "core step planted declares no concept or owning widget",
      );
    });

    it("sees a step naming the wrong owner", () => {
      const wrong: DeclaredStep[] = [
        ...steps,
        {
          key: "planted",
          represents: { concept: "landing", widget: "maneuver-planner" },
        },
      ];
      expect(conceptViolations(CONCEPTS, wrong, sources).join("\n")).toContain(
        "the table says landing-status",
      );
    });

    it("sees a caller that stops using the implementation", () => {
      const pilot = "packages/prediction/src/pilot/planPilot.ts";
      expect(
        conceptViolations(CONCEPTS, steps, without(pilot, "solveSuicideBurn")),
      ).toContain(`landing: ${pilot} no longer imports solveSuicideBurn`);
    });

    it("sees a second solver", () => {
      const planted: SourceFile = {
        path: "packages/components/src/Planted/index.ts",
        text: "export function planMoonTransfer() { return 1; }",
      };
      expect(
        conceptViolations(CONCEPTS, steps, [...sources, planted]),
      ).toContain(
        "transfer: packages/components/src/Planted/index.ts defines a second planMoonTransfer",
      );
    });

    it("sees an implementation that no longer exports its solve", () => {
      const home = "packages/prediction/src/balance.ts";
      expect(
        conceptViolations(CONCEPTS, steps, without(home, "balanceOf")),
      ).toContain(
        "take-off-balance: its implementation no longer exports balanceOf",
      );
    });
  });

  it("does not hold an Uplink's step to the core list", () => {
    expect(
      declaredSteps("UPLINK.registerContribution({ compute: () => [] });"),
    ).toEqual([]);
  });
});
