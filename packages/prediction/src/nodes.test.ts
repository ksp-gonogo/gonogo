import { value } from "@ksp-gonogo/sitrep-sdk";
import { describe, expect, it } from "vitest";
import { stockAero } from "./aero/stock";
import { length } from "./math";
import { handOver } from "./pilot/handOver";
import { planPilot } from "./pilot/planPilot";
import type { Pilot, PilotCommand, PilotState } from "./providers";
import { simulate } from "./simulate";
import { munCraft } from "./test/fixtures";
import { remoteOf } from "./test/remotePilot";
import { stockSystem } from "./test/system";
import { keplerPaths } from "./testing/keplerPaths";
import type { PlanStep, PredictionInput } from "./types";

const KERBIN_MU = 3_531_600_000_000;
const UT = 77_560;
const RADIUS = 600_000 + 100_000;
/** The decoupler between the two stages of the fixture craft. */
const DECOUPLER = "3575096243";
const NODE: PlanStep = {
  id: "node:a",
  kind: "burn",
  inputs: {
    at: value("s", 600),
    prograde: value("m/s", 100),
    normal: value("m/s", 0),
    radial: value("m/s", 0),
  },
};

/** The fixture craft's upper stage alone, in a circular 100 km orbit of Kerbin, with one prograde node 600 s ahead. */
function inOrbit(): PredictionInput {
  const base = munCraft();
  const below = new Set<string>([DECOUPLER]);
  for (let grew = true; grew; ) {
    grew = false;
    for (const p of base.craft.parts)
      if (p.parentId && below.has(p.parentId) && !below.has(p.id)) {
        below.add(p.id);
        grew = true;
      }
  }
  return {
    ...base,
    craft: {
      ...base.craft,
      parts: base.craft.parts.filter((p) => !below.has(p.id)),
    },
    system: stockSystem(UT),
    start: {
      position: [RADIUS, 0, 0],
      velocity: [0, Math.sqrt(KERBIN_MU / RADIUS), 0],
      stage: 1,
    },
    plan: { steps: [NODE] },
  };
}

/* A pilot that decides each command from the state, keeps every state it is shown, and covers the node so core does not fly it. */
async function flown(
  decide: (s: PilotState) => PilotCommand,
  input: PredictionInput = inOrbit(),
  reached: Map<string, number> = new Map(),
) {
  const states: PilotState[] = [];
  const pilot: Pilot = {
    id: "watching",
    flownByHand: false,
    begin: () => ({
      covers: new Set(input.plan.steps.map((step) => step.id)),
      reached,
      events: [],
      error: undefined,
      get finished() {
        return (states.at(-1)?.t ?? 0) > 1_200;
      },
      step: (s) => {
        states.push(s);
        return decide(s);
      },
    }),
  };
  const run = await simulate(input, {
    paths: keplerPaths,
    aero: stockAero,
    pilot,
  });
  return { states, run };
}

/* Turns to the node's burn vector a minute ahead, then flies it from half a burn before it until the Δv it asks for is gone. */
const byBurnVector = (s: PilotState): PilotCommand => {
  const node = s.nodes?.[0];
  if (!node || length(node.burnVector) < 0.2)
    return { throttle: 0, holdFor: 10 };
  const accel = s.availableThrust / s.mass;
  const wait = node.at - s.t - length(node.burnVector) / accel / 2;
  if (wait > 60) return { throttle: 0, holdFor: 1 };
  const attitude = { kind: "direction", direction: node.burnVector } as const;
  if (wait > 0) return { throttle: 0, attitude };
  return {
    throttle: Math.min(1, length(node.burnVector) / accel / 0.5),
    attitude,
  };
};

describe("the plan's burns as manoeuvre nodes", () => {
  it("asks for the same Δv past its time of a pilot flown ahead as of one asked every step", async () => {
    const input = inOrbit();
    const script = (asked: Map<number, number>): Pilot => ({
      id: "script",
      begin: () => {
        let t = 0;
        return {
          covers: new Set([NODE.id]),
          reached: new Map(),
          events: [],
          error: undefined,
          get finished() {
            return t > 640;
          },
          step: (s) => {
            t = s.t;
            const node = s.nodes?.[0];
            if (node) asked.set(s.t, length(node.burnVector));
            return byBurnVector(s);
          },
        };
      },
    });
    const fly = async (ahead?: number) => {
      const asked = new Map<number, number>();
      const pilot = script(asked);
      await simulate(input, {
        paths: keplerPaths,
        aero: stockAero,
        pilot: ahead === undefined ? pilot : remoteOf(pilot, ahead).pilot,
      });
      return Math.min(...[...asked].filter(([t]) => t > 600).map(([, d]) => d));
    };
    const everyStep = await fly();
    expect(everyStep).toBeLessThan(0.5);
    for (const ahead of [0.5, 3]) {
      expect(await fly(ahead)).toBeCloseTo(everyStep, 1);
    }
  });

  it("gives a node its time and its whole Δv, along the craft's orbit, while nothing burns", async () => {
    const { states } = await flown(() => ({ throttle: 0, holdFor: 30 }));
    const before = states.filter((s) => s.t < 600);
    expect(before.length).toBeGreaterThan(3);
    for (const s of before) {
      const node = s.nodes?.[0];
      expect(node?.at).toBe(600);
      expect(node?.prograde).toBeCloseTo(100, 3);
      expect(node?.normal).toBeCloseTo(0, 3);
      expect(node?.radial).toBeCloseTo(0, 3);
      expect(length(node?.burnVector ?? [0, 0, 0])).toBeCloseTo(100, 3);
    }
  });

  it("keeps its whole Δv through a coast the pilot looks at every step of", async () => {
    const { states } = await flown(() => ({ throttle: 0 }));
    const before = states.filter((s) => s.t < 600);
    expect(before.length).toBeGreaterThan(1_000);
    const last = before.at(-1)?.nodes?.[0];
    expect(length(last?.burnVector ?? [0, 0, 0])).toBeCloseTo(100, 3);
  });

  it("asks for less as a script burns toward it, and flown by its burn vector reaches the orbit core's own burn reaches", async () => {
    const { states, run } = await flown(byBurnVector);
    const left = states.flatMap((s) =>
      s.nodes?.[0] ? [length(s.nodes[0].burnVector)] : [],
    );
    expect(Math.min(...left)).toBeLessThan(0.5);
    const core = await simulate(inOrbit(), {
      paths: keplerPaths,
      aero: stockAero,
      pilot: planPilot(inOrbit().body, inOrbit().system),
    });
    expect(run.outcome.kind).toBe(core.outcome.kind);
    if (run.outcome.kind === "orbit" && core.outcome.kind === "orbit")
      expect(run.outcome.apoapsis / core.outcome.apoapsis).toBeCloseTo(1, 2);
  });

  it("keeps the orbit a node aims for when the craft burns earlier, so the Δv it asks for changes", async () => {
    const { states } = await flown((s) =>
      s.t < 20
        ? { throttle: 1, attitude: { kind: "prograde", frame: "orbit" } }
        : { throttle: 0, holdFor: 30 },
    );
    const later = states.find((s) => s.t > 100 && s.t < 600)?.nodes?.[0];
    expect(later).toBeDefined();
    expect(Math.abs((later?.prograde ?? 100) - 100)).toBeGreaterThan(5);
  });

  it("makes no node while the craft is not yet on an orbit clear of the air", async () => {
    const base = inOrbit();
    /* Moving at 1 km/s at 100 km: a path that falls back into the air. */
    const falling = {
      ...base,
      start: {
        ...(base.start as NonNullable<PredictionInput["start"]>),
        velocity: [0, 1_000, 0] as const,
      },
    };
    const { states } = await flown(
      () => ({ throttle: 0, holdFor: 10 }),
      falling,
    );
    expect(states.length).toBeGreaterThan(3);
    expect(states.some((s) => s.nodes)).toBe(false);
  });

  it("makes a node only once the craft coasts in orbit, so a burn still raising the orbit does not bend what it aims for", async () => {
    const base = inOrbit();
    /* At the apoapsis of an orbit whose periapsis is 40 km, in the air. */
    const low = 640_000;
    const speed = Math.sqrt((KERBIN_MU * 2 * low) / (RADIUS * (RADIUS + low)));
    const rising = {
      ...base,
      start: {
        ...(base.start as NonNullable<PredictionInput["start"]>),
        velocity: [0, speed, 0] as const,
      },
    };
    const { states } = await flown(
      (s) =>
        s.t < 40
          ? { throttle: 1, attitude: { kind: "prograde", frame: "orbit" } }
          : { throttle: 0, holdFor: 10 },
      rising,
    );
    const withNodes = states.filter((s) => s.nodes);
    expect(withNodes.length).toBeGreaterThan(3);
    expect(withNodes[0].t).toBeGreaterThanOrEqual(40);
    for (const s of withNodes) {
      expect(s.nodes?.[0].prograde).toBeCloseTo(100, 1);
      expect(Math.abs(s.nodes?.[0].radial ?? 1)).toBeLessThan(0.1);
    }
  });

  it("makes a node only once the plan reaches its step", async () => {
    const before: PlanStep = { id: "first", kind: "coast", inputs: {} };
    const base = inOrbit();
    const reached = new Map<string, number>();
    const { states } = await flown(
      (s) => {
        if (s.t >= 120) reached.set("first", 120);
        return { throttle: 0, holdFor: 10 };
      },
      { ...base, plan: { steps: [before, NODE] } },
      reached,
    );
    expect(states.some((s) => s.t < 120 && s.nodes)).toBe(false);
    expect(states.some((s) => s.t > 130 && s.nodes)).toBe(true);
  });

  it("makes a node whose step follows an Action group step the run never reaches", async () => {
    const group: PlanStep = { id: "g", kind: "action-group", inputs: {} };
    const base = inOrbit();
    const { states } = await flown(() => ({ throttle: 0, holdFor: 10 }), {
      ...base,
      plan: { steps: [group, NODE] },
    });
    expect(states.some((s) => s.nodes)).toBe(true);
  });

  it("leaves a node a script flying alongside burns to the script, and burns nothing more once it lets go", async () => {
    const base = inOrbit();
    const script: PlanStep = { id: "script", kind: "script", inputs: {} };
    const input = { ...base, plan: { steps: [script, NODE] } };
    let done = false;
    const lead: Pilot = {
      id: "script",
      flownByHand: false,
      alongside: true,
      begin: () => ({
        covers: new Set(["script"]),
        reached: new Map([["script", 0]]),
        events: [],
        error: undefined,
        get finished() {
          return done;
        },
        step: (s) => {
          const command = byBurnVector(s);
          if (s.nodes?.[0] && length(s.nodes[0].burnVector) < 0.2 && s.t > 300)
            done = true;
          /* As node-exec.ks does, it holds the throttle, at nothing until its burn, from the moment there is a node until the node is flown. */
          return s.nodes?.[0] && !done
            ? { ...command, leaves: [] }
            : { ...command, leaves: ["throttle", "attitude"] };
        },
      }),
    };
    const core = planPilot(input.body, input.system);
    const together = await simulate(input, {
      paths: keplerPaths,
      aero: stockAero,
      pilot: handOver(lead, core),
    });
    const alone = await simulate(inOrbit(), {
      paths: keplerPaths,
      aero: stockAero,
      pilot: core,
    });

    expect(together.events.some((e) => /^Burn 1$/.test(e.text))).toBe(false);
    expect(
      together.steps.some(
        (step) => step.stepId === NODE.id && step.reachedAt !== undefined,
      ),
    ).toBe(true);
    if (together.outcome.kind === "orbit" && alone.outcome.kind === "orbit")
      expect(together.outcome.apoapsis / alone.outcome.apoapsis).toBeCloseTo(
        1,
        2,
      );
    else expect(together.outcome.kind).toBe(alone.outcome.kind);
  });
});
