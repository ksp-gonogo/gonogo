// @vitest-environment node
import type { PredictionRun } from "@ksp-gonogo/prediction";
import { type PredictionControlRule, value } from "@ksp-gonogo/sitrep-sdk";
import { writeQuantity } from "@ksp-gonogo/ui-kit";
import { describe, expect, it } from "vitest";
import { controlBands, runStoppedBy } from "./controlBands";

const tonnes = (n: number) => writeQuantity(value("t", n), { decimals: 1 });

const rule: PredictionControlRule = {
  id: "control",
  units: [],
  words: {
    locked: "No control",
    axialOnly: "Axial only",
    overLimit: "{mass} against the {limit} the units hold",
    noUnits: "no unit left on the craft",
    outOfRange: "units only work near Earth",
    unpowered: "no charge reaches the units",
  },
};

const run = (controlBands: PredictionRun["controlBands"]) =>
  ({ controlBands }) as PredictionRun;

const band = (
  over: Partial<NonNullable<PredictionRun["controlBands"]>[number]> = {},
) => ({
  from: 0,
  to: 60,
  rule: "control",
  state: "locked" as const,
  cause: "over-limit" as const,
  mass: 12.4,
  limit: 9.8,
  ...over,
});

describe("the Timeline's bands for a craft a rule finds not controlled", () => {
  it("writes the state and the cause with the craft's mass and the limit, each with its unit, on the run's own clock", () => {
    expect(tonnes(12.4)).toMatch(/^12\.4\s*t$/);
    expect(
      controlBands(run([band({ from: 5, to: 65 })]), 1000, [rule]),
    ).toEqual([
      {
        startUt: 1005,
        endUt: 1065,
        label: `No control: ${tonnes(12.4)} against the ${tonnes(9.8)} the units hold`,
        tone: "no-go",
      },
    ]);
  });

  it("names what the rule leaves of the throttle after the state, for a rule that limits it, and only then", () => {
    const limited: PredictionControlRule = {
      ...rule,
      fullOrCutThrottle: true,
      words: { ...rule.words, fullOrCut: "throttle full or cut only" },
    };
    const [shown] = controlBands(run([band()]), 0, [limited]);
    expect(shown.label).toMatch(
      /^No control, throttle full or cut only: .* against the /,
    );
    const [plain] = controlBands(run([band()]), 0, [
      { ...limited, fullOrCutThrottle: undefined },
    ]);
    expect(plain.label).toMatch(/^No control: /);
  });

  it("says the throttle is held after the state, for a rule that holds it, and holds it over full or cut", () => {
    const held: PredictionControlRule = {
      ...rule,
      throttleHeld: true,
      fullOrCutThrottle: true,
      words: {
        ...rule.words,
        throttleHeld: "throttle held",
        fullOrCut: "throttle full or cut only",
      },
    };
    const [locked] = controlBands(run([band()]), 0, [held]);
    expect(locked.label).toMatch(/^No control, throttle held: .* against the /);
    const [axial] = controlBands(run([band({ state: "axial-only" })]), 0, [
      held,
    ]);
    expect(axial.label).toMatch(/^Axial only, throttle held: /);
  });

  it("writes the mass and the limit in one unit, the larger one's, where they are compared", () => {
    const [shown] = controlBands(run([band({ mass: 8.5, limit: 0.5 })]), 0, [
      rule,
    ]);
    expect(shown.label).toMatch(/8\.5\s*t against the 0\.5\s*t /);
    expect(shown.label).not.toMatch(/kg/);
  });

  it("calls a craft that can still move forward and reverse no-go, in the rule's words for it", () => {
    const [shown] = controlBands(run([band({ state: "axial-only" })]), 0, [
      rule,
    ]);
    expect(shown.label.startsWith("Axial only: ")).toBe(true);
    expect(shown.tone).toBe("no-go");
  });

  it.each([
    ["no-units", "No control: no unit left on the craft"],
    ["out-of-range", "No control: units only work near Earth"],
    ["unpowered", "No control: no charge reaches the units"],
  ] as const)("says %s in the rule's words", (cause, label) => {
    expect(controlBands(run([band({ cause })]), 0, [rule])[0].label).toBe(
      label,
    );
  });

  it("reads an unpowered cause the rule has no words for as no units", () => {
    const { unpowered: _, ...words } = rule.words;
    expect(
      controlBands(run([band({ cause: "unpowered" })]), 0, [
        { ...rule, words },
      ])[0].label,
    ).toBe("No control: no unit left on the craft");
  });

  it("leaves out a band whose rule is no longer given, and one with no length", () => {
    expect(controlBands(run([band({ rule: "gone" })]), 0, [rule])).toEqual([]);
    expect(controlBands(run([band({ to: 0 })]), 0, [rule])).toEqual([]);
  });

  it("shows nothing for a run with no bands", () => {
    expect(controlBands(run(undefined), 0, [rule])).toEqual([]);
  });
});

describe("the band a run ended on", () => {
  const stopped = (over: Partial<PredictionRun>) =>
    ({
      outcome: { kind: "flying", t: 1 },
      controlBands: [band({ from: 0, to: 1 })],
      error: "Controls are locked",
      ...over,
    }) as PredictionRun;
  const shown = (r: PredictionRun) => controlBands(r, 100, [rule]);

  it("is the band still open where the run stopped with a reason", () => {
    const run = stopped({});
    expect(runStoppedBy(run, 100, shown(run))?.startUt).toBe(100);
  });

  it("is none for a run that stopped with no reason, or whose band closed before it ended", () => {
    const quiet = stopped({ error: undefined });
    expect(runStoppedBy(quiet, 100, shown(quiet))).toBeUndefined();
    const later = stopped({ outcome: { kind: "flying", t: 50 } });
    expect(runStoppedBy(later, 100, shown(later))).toBeUndefined();
  });
});
