// @vitest-environment node

import { readFileSync } from "node:fs";
import { planPilot, simulate } from "@ksp-gonogo/prediction";
import { keplerSource } from "@ksp-gonogo/prediction/testing";
import { value } from "@ksp-gonogo/sitrep-sdk";
import { describe, expect, it } from "vitest";
import { predictionInput } from "./editorAdapter";

const recorded = JSON.parse(
  readFileSync(
    new URL("./__fixtures__/v2-rss-editor.json", import.meta.url),
    "utf8",
  ),
);

/** The air's push as a constant drag area in square metres, so the engine, mass and Isp figures are weighed on their own. */
const dragArea = (area: number) => ({
  id: "constant-drag-area",
  configure: () => ({
    loads: (flow: { velocity: [number, number, number]; density: number }) => {
      const [x, y, z] = flow.velocity;
      const speed = Math.hypot(x, y, z);
      const drag = (0.5 * flow.density * speed * speed * area) / 1000;
      return {
        force:
          speed > 0
            ? [-(x / speed) * drag, -(y / speed) * drag, -(z / speed) * drag]
            : [0, 0, 0],
        torque: [0, 0, 0],
      };
    },
  }),
});

/*
 * The recorded V-2 (RSS Earth): 12.372 t with its launch clamp gone,
 * 3.619 t dry, 8.803 t of ethanol, liquid oxygen and peroxide, one engine of
 * 284.68 kN in vacuum at 242 s, falling to 203 s at sea level. At the engine's
 * 119.96 kg/s the propellant lasts 73.4 s. Integrated by hand straight up on a
 * 7.16 km scale-height atmosphere with no drag: burnout 52.8 km at 2.10 km/s
 * and an apogee of 289 km; with a 0.6 m2 drag area, 48 km at 1.94 km/s and 247 km.
 */
/* Three kerbals as a real game weighs them in a pod, with what their suits carry, in tonnes. */
const CREW = 0.2544;

/** The recorded craft with `aboard` tonnes of crew in its root part, as the editor sends a crewed one. */
const crewed = (aboard: number) => ({
  craft: {
    ...recorded.craft,
    mass: recorded.craft.mass + aboard,
    dryMass: recorded.craft.dryMass + aboard,
  },
  parts: {
    ...recorded.parts,
    parts: recorded.parts.parts.map((p: { id: string; dryMass: number }) =>
      p.id === recorded.physics.rootPartId
        ? { ...p, dryMass: p.dryMass + aboard }
        : p,
    ),
  },
});

describe("a recorded rocket against the rocket equation", () => {
  const fly = async (area: number, aboard = 0) => {
    const steps = [
      {
        id: "s1",
        kind: "launch",
        inputs: { heading: value("°", 90), clearAltitude: value("m", 500_000) },
        intents: [],
      },
    ] as never;
    const { craft, parts } = crewed(aboard);
    const input = predictionInput(
      craft,
      parts,
      recorded.physics,
      recorded.launch,
      { radius: 6_371_000, mu: 3.986004418e14, rotationPeriod: 86_164 },
      steps,
    );
    if (typeof input === "string") throw new Error(input);
    const base = planPilot(input.body, input.system);
    /* Straight up the whole way, as the hand figures fly it. */
    const pilot = {
      ...base,
      begin: (...args: Parameters<typeof base.begin>) => {
        const run = base.begin(...args);
        const up = Object.create(run);
        up.step = (state: Parameters<typeof run.step>[0]) => {
          const point = (c: Awaited<ReturnType<typeof run.step>>) => ({
            ...c,
            attitude: { kind: "heading" as const, heading: 90, pitch: 90 },
          });
          const answer = run.step(state);
          return answer instanceof Promise ? answer.then(point) : point(answer);
        };
        return up;
      },
    };
    const run = await simulate(input, {
      paths: keplerSource,
      aero: dragArea(area) as never,
      pilot: pilot as never,
    });
    const burnout = run.samples.find(
      (s) => s.t > 5 && s.propulsion.currentThrust === 0,
    );
    return { input, run, burnout };
  };

  it("burns the V-2's propellant in the 73 s its engine's flow gives, and reaches the speed and height the rocket equation gives with no drag", async () => {
    const { run, burnout } = await fly(0);
    expect(burnout?.t).toBeGreaterThan(71);
    expect(burnout?.t).toBeLessThan(74);
    expect(burnout?.flight.surfaceSpeed).toBeGreaterThan(2098 * 0.92);
    expect(burnout?.flight.surfaceSpeed).toBeLessThan(2098 * 1.04);
    expect((run.apex?.altitude ?? 0) / 1000).toBeGreaterThan(289 * 0.85);
    expect((run.apex?.altitude ?? 0) / 1000).toBeLessThan(289 * 1.05);
  }, 120_000);

  it("is heavier by its crew and burns out slower by what the rocket equation takes for that weight", async () => {
    const bare = await fly(0);
    const manned = await fly(0, CREW);
    const weigh = (x: typeof bare) =>
      x.input.craft.parts.reduce(
        (sum, p) =>
          sum +
          p.dryMass +
          p.resources.reduce((s, r) => s + r.amount * r.density, 0),
        0,
      );
    expect(weigh(manned) - weigh(bare)).toBeCloseTo(CREW, 6);
    /* About 2.3 km/s of exhaust speed on mass ratios of 3.42 empty and 3.26 crewed is about 110 m/s. */
    const lost =
      (bare.burnout?.flight.surfaceSpeed ?? 0) -
      (manned.burnout?.flight.surfaceSpeed ?? 0);
    expect(lost).toBeGreaterThan(70);
    expect(lost).toBeLessThan(140);
  }, 120_000);

  it("falls by about what the hand figures give for a 0.6 m2 drag area, a V-2's own", async () => {
    const { run } = await fly(0.6);
    expect((run.apex?.altitude ?? 0) / 1000).toBeGreaterThan(247 * 0.8);
    expect((run.apex?.altitude ?? 0) / 1000).toBeLessThan(247 * 1.05);
  }, 120_000);
});
