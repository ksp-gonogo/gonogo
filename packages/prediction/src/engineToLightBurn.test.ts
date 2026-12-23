import { value } from "@ksp-gonogo/sitrep-sdk";
import { describe, expect, it } from "vitest";
import { stockAero } from "./aero/stock";
import { planPilot } from "./pilot/planPilot";
import { simulate } from "./simulate";
import { inOrbit } from "./test/inOrbit";
import { keplerPaths } from "./testing/keplerPaths";
import type { PlanStep, PredictionInput } from "./types";

const NODE_AT = 600;
const NODE: PlanStep = {
  id: "node:a",
  kind: "burn",
  inputs: {
    at: value("s", NODE_AT),
    prograde: value("m/s", 800),
    normal: value("m/s", 0),
    radial: value("m/s", 0),
  },
};
/** The craft with its engine lit, or with the stage that lights it still to fire. */
const staged = (input: PredictionInput, lit: boolean): PredictionInput => ({
  ...input,
  // biome-ignore lint/style/noNonNullAssertion: the fixture starts in flight
  start: { ...input.start!, stage: lit ? 1 : 2 },
});

async function flown(input: PredictionInput) {
  const run = await simulate(input, {
    paths: keplerPaths,
    aero: stockAero,
    pilot: planPilot(input.body, input.system),
  });
  const burning = run.samples.filter((s) => s.propulsion.currentThrust > 0);
  return { run, first: burning[0], last: burning.at(-1) };
}

describe("a burn whose engine is still to light", () => {
  it("is centred on its node as one with the engine lit is", async () => {
    const lit = await flown(staged(inOrbit([NODE]), true));
    const unlit = await flown(staged(inOrbit([NODE]), false));
    if (!lit.first || !unlit.first || !unlit.last) throw new Error("no burn");
    expect(Math.abs(unlit.first.t - lit.first.t)).toBeLessThan(0.1);
    expect((unlit.first.t + unlit.last.t) / 2).toBeLessThan(NODE_AT);
    expect(unlit.run.outcome).toMatchObject({ kind: "orbit" });
    const apoapsis = (o: typeof lit.run.outcome) =>
      o.kind === "orbit" ? o.apoapsis : Number.NaN;
    expect(
      Math.abs(apoapsis(unlit.run.outcome) - apoapsis(lit.run.outcome)),
    ).toBeLessThan(1_000);
  });

  it("fires the stage that lights it shortly before the burn, not when the node comes up", async () => {
    const far: PlanStep = {
      ...NODE,
      inputs: { ...NODE.inputs, at: value("s", 3_600) },
    };
    const lit = await flown(staged(inOrbit([far]), true));
    const unlit = await flown(staged(inOrbit([far]), false));
    if (!lit.first || !unlit.first) throw new Error("no burn");
    const stagedAt = unlit.run.events.find((e) => e.text === "Stage")?.t;
    expect(stagedAt).toBeGreaterThan(unlit.first.t - 60);
    expect(stagedAt).toBeLessThan(unlit.first.t);
    expect(Math.abs(unlit.first.t - lit.first.t)).toBeLessThan(0.1);
  });
});
