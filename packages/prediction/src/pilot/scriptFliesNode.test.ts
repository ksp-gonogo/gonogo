import { value } from "@ksp-gonogo/sitrep-sdk";
import { describe, expect, it } from "vitest";
import { stockAero } from "../aero/stock";
import { length } from "../math";
import type { Pilot, PilotRun, PilotState } from "../providers";
import { simulate } from "../simulate";
import { munCraft } from "../test/fixtures";
import { stockSystem } from "../test/system";
import { keplerPaths } from "../testing/keplerPaths";
import type { PlanStep } from "../types";
import { handOver } from "./handOver";
import { FIXED_DV_BURN, planPilot } from "./planPilot";

/** Seconds before a node a script lights: two, or half the burn, as the common node-executing script does. */
type Lead = (s: PilotState, left: number) => number;
const TWO_SECONDS: Lead = () => 2;
const HALF_THE_BURN: Lead = (s, left) =>
  left / (s.availableThrust / Math.max(s.mass, 1e-9)) / 2;

/**
 * A script flying alongside the plan that executes the next maneuver node
 * itself, as a node-executing script does: it points along the node and
 * burns at full throttle from `lead` seconds before the node until under
 * 1 m/s of the node is left, or what is left starts to rise again, then lets
 * go of both controls with that left. With `lateLooks`, it lights that many
 * looks after its start, for a script that takes the throttle a look after
 * the plan's own ignition.
 */
function nodeScript(
  log: string[],
  lead: Lead = TWO_SECONDS,
  lateLooks = 0,
): Pilot {
  return {
    id: "script",
    alongside: true,
    begin: (plan) => {
      const reached = new Map<string, number>();
      let done = false;
      let least = Number.POSITIVE_INFINITY;
      let lightsAt: number | undefined;
      let looksPast = 0;
      return {
        covers: new Set(
          plan.filter((s) => s.kind === "script").map((s) => s.id),
        ),
        reached,
        events: [],
        error: undefined,
        finished: false,
        step: (s: PilotState) => {
          if (s.step === "script" && !reached.has("script"))
            reached.set("script", s.t);
          const node = s.nodes?.[0];
          const left = node ? length(node.burnVector) : 0;
          if (node && lightsAt === undefined)
            lightsAt = node.at - lead(s, left);
          if (lightsAt !== undefined && s.t >= lightsAt) looksPast += 1;
          const lit = looksPast > lateLooks;
          if (
            node &&
            lit &&
            !done &&
            (left < 1 || (least < 25 && left > least + 0.5))
          ) {
            done = true;
            log.push(
              `done at ${s.t.toFixed(1)} with ${left.toFixed(2)} m/s left`,
            );
          }
          if (done || !node || !lit)
            return { throttle: 0, leaves: ["throttle", "attitude"] };
          least = Math.min(least, left);
          return {
            throttle: 1,
            attitude: { kind: "direction", direction: node.burnVector },
          };
        },
      } satisfies PilotRun;
    },
  };
}

describe("a maneuver node a script flies itself", () => {
  it.each([
    ["from two seconds before the node", TWO_SECONDS, 0],
    [
      "lighting the instant the plan would, half the burn before it",
      HALF_THE_BURN,
      0,
    ],
    ["lighting a look after the plan would", HALF_THE_BURN, 1],
  ])(
    "is not burned by the plan, with the script %s",
    async (_when, lead, lateLooks) => {
      const steps: PlanStep[] = [
        { id: "up", kind: "launch", inputs: { heading: value("°", 90) } },
        {
          id: "orbit",
          kind: "reach-orbit",
          inputs: { body: "Kerbin", periapsis: value("km", 80) },
        },
        { id: "script", kind: "script", inputs: {} },
        {
          id: "wait",
          kind: "wait",
          inputs: { until: "time elapsed", duration: value("s", 600) },
        },
        {
          id: "burn",
          kind: "burn",
          inputs: {
            at: value("s", 1500),
            prograde: value("m/s", 50),
            normal: value("m/s", 0),
            radial: value("m/s", 0),
          },
        },
        {
          id: "after",
          kind: "wait",
          inputs: { until: "time elapsed", duration: value("s", 600) },
        },
      ];
      const log: string[] = [];
      const base = munCraft();
      const system = stockSystem(77_560);
      const run = await simulate(
        { ...base, system, plan: { steps } },
        {
          paths: keplerPaths,
          aero: stockAero,
          pilot: handOver(
            nodeScript(log, lead, lateLooks),
            planPilot(base.body, system),
          ),
          maxTime: 2_400,
        },
      );
      const lit = run.events.filter(
        (e) => e.text === `${FIXED_DV_BURN} 1` && e.kind === "throttle",
      );
      /* The script lets go with some of the node left, as a node script does. */
      expect(log).toHaveLength(1);
      expect(lit).toEqual([]);
      expect(
        run.steps.find((s) => s.stepId === "after")?.reachedAt,
      ).toBeDefined();
    },
    240_000,
  );
});

/**
 * A script that flies the next node as the common node script does: its
 * acceleration read once, a burn time from the node's Δv, the steering locked
 * to the node's burn vector from then on, the throttle opened half the burn
 * before the node and eased as the node closes, and let go once under 0.5 m/s
 * of the node is left or the burn's time has passed the node.
 */
function easingNodeScript(log: string[]): Pilot {
  return {
    id: "script",
    alongside: true,
    begin: (plan) => {
      const reached = new Map<string, number>();
      let acc: number | undefined;
      let burn = 0;
      let lit = false;
      let done = false;
      return {
        covers: new Set(
          plan.filter((s) => s.kind === "script").map((s) => s.id),
        ),
        reached,
        events: [],
        error: undefined,
        finished: false,
        step: (s: PilotState) => {
          if (s.step === "script" && !reached.has("script"))
            reached.set("script", s.t);
          const node = s.nodes?.[0];
          if (done || !node)
            return { throttle: 0, leaves: ["throttle", "attitude"] };
          const left = length(node.burnVector);
          const eta = node.at - s.t;
          acc ??= s.availableThrust / s.mass;
          if (burn === 0) burn = left / Math.max(acc, 0.001);
          if (!lit && eta <= burn / 2 + 1) lit = true;
          if (lit && (left < 0.5 || eta < -burn)) {
            done = true;
            log.push(left.toFixed(2));
            return { throttle: 0, leaves: ["throttle", "attitude"] };
          }
          return {
            throttle: lit ? Math.min(left / Math.max(acc, 0.001), 1) : 0,
            attitude: { kind: "direction", direction: node.burnVector },
          };
        },
      } satisfies PilotRun;
    },
  };
}

describe("a node a script flies after a long coast", () => {
  it("is flown along the node, for the node's Δv, as in the game", async () => {
    const steps: PlanStep[] = [
      { id: "up", kind: "launch", inputs: { heading: value("°", 90) } },
      {
        id: "orbit",
        kind: "reach-orbit",
        inputs: { body: "Kerbin", periapsis: value("km", 80) },
      },
      { id: "script", kind: "script", inputs: {} },
      {
        id: "wait",
        kind: "wait",
        inputs: { until: "time elapsed", duration: value("s", 600) },
      },
      {
        id: "burn",
        kind: "burn",
        inputs: {
          at: value("s", 1500),
          prograde: value("m/s", 50),
          normal: value("m/s", 0),
          radial: value("m/s", 0),
        },
      },
      {
        id: "after",
        kind: "wait",
        inputs: { until: "time elapsed", duration: value("s", 600) },
      },
    ];
    const log: string[] = [];
    const base = munCraft();
    const system = stockSystem(77_560);
    const run = await simulate(
      { ...base, system, plan: { steps } },
      {
        paths: keplerPaths,
        aero: stockAero,
        pilot: handOver(easingNodeScript(log), planPilot(base.body, system)),
        maxTime: 2_400,
      },
    );
    const at = (t: number) =>
      run.samples.reduce((b, x) =>
        Math.abs(x.t - t) < Math.abs(b.t - t) ? x : b,
      );
    const dvLeft = (t: number) => at(t).dv?.stages?.[0]?.dvVac ?? 0;
    /* In the game the same script flew a 50 m/s node to 0.49 m/s left, and the craft stayed in orbit. */
    expect(log).toHaveLength(1);
    expect(Number(log[0])).toBeLessThan(2);
    expect(dvLeft(1490) - dvLeft(1520)).toBeGreaterThan(45);
    expect(dvLeft(1490) - dvLeft(1520)).toBeLessThan(56);
    expect(at(2000).orbit?.periapsis).toBeGreaterThan(70_000);
  }, 240_000);
});
