import { describe, expect, it } from "vitest";
import { stockAero } from "./aero/stock";
import { airAt } from "./body";
import { SolarSystem } from "./conic";
import type { CoastSource } from "./flightPaths";
import { length } from "./math";
import type { Pilot } from "./providers";
import { simulate } from "./simulate";
import { stateOnCoast } from "./suppliedCoast";
import { munCraft } from "./test/fixtures";
import { stockSystem } from "./test/system";
import { keplerPaths } from "./testing/keplerPaths";
import type { PredictionInput, SuppliedCoast } from "./types";

const KERBIN_MU = 3_531_600_000_000;
const KERBIN_RADIUS = 600_000;
const AIR_TOP = 70_000;
const UT = 77_560;
/** The decoupler between the two stages of the fixture craft. */
const DECOUPLER = "3575096243";

/** The fixture craft's upper stage alone, coasting about Kerbin from `position` at `velocity`, with nothing in its plan. */
function coasting(
  position: readonly [number, number, number],
  velocity: readonly [number, number, number],
): PredictionInput {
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
    start: { position, velocity, stage: 1 },
    plan: { steps: [] },
  };
}

/** A pilot that hands the coast over and is not asked again before `until`, in run seconds. */
const handsOver = (until: number): Pilot => ({
  id: "hands-over",
  flownByHand: false,
  begin: () => ({
    covers: new Set<string>(),
    reached: new Map(),
    events: [],
    error: undefined,
    finished: false,
    step: () => ({ throttle: 0, holdFor: until }),
  }),
});

/** Flies `input` on the stand-in Kepler provider, keeping every path it answered as the run reads it. */
async function flown(input: PredictionInput, until: number) {
  const system = SolarSystem.of(input);
  if (!system) throw new Error("the fixture has no solar system");
  const answered: SuppliedCoast[] = [];
  const recording: CoastSource = {
    paths: async (asks) => {
      const replies = await keplerPaths.paths(asks);
      asks.forEach((ask, i) => {
        const reply = replies?.[i];
        if (!reply || reply.kind === "refused") return;
        answered.push({
          t: ask.ut - system.ut,
          body: input.body.name,
          states: reply.states.map((s) => ({
            t: s.ut - system.ut,
            ...system.fromGame({ pos: s.pos, vel: s.vel }),
          })),
        });
      });
      return replies;
    },
  };
  const run = await simulate(input, {
    paths: recording,
    aero: stockAero,
    pilot: handsOver(until),
  });
  return { run, answered };
}

const inAir = (altitude: number) =>
  airAt(munCraft().body, altitude).density > 0;

/** The largest double below `x`, for a positive `x`. */
function before(x: number): number {
  const view = new DataView(new ArrayBuffer(8));
  view.setFloat64(0, x);
  view.setBigUint64(0, view.getBigUint64(0) - 1n);
  return view.getFloat64(0);
}

/** A position and velocity at `radius`, falling, on the orbit with periapsis and apoapsis radii `rp` and `ra`. */
function onOrbit(radius: number, rp: number, ra: number) {
  const a = (rp + ra) / 2;
  const e = (ra - rp) / (ra + rp);
  const h = Math.sqrt(KERBIN_MU * a * (1 - e * e));
  const speed = Math.sqrt(KERBIN_MU * (2 / radius - 1 / a));
  const across = h / radius;
  const down = Math.sqrt(speed * speed - across * across);
  return {
    position: [radius, 0, 0] as const,
    velocity: [-down, across, 0] as const,
  };
}

describe("a coast that comes down into the air", () => {
  it("meets the air at the first moment its path is in air, the moment before it being vacuum", async () => {
    const { position, velocity } = onOrbit(
      KERBIN_RADIUS + 100_000,
      KERBIN_RADIUS + 20_000,
      KERBIN_RADIUS + 120_000,
    );
    const { run, answered } = await flown(coasting(position, velocity), 1e9);
    const first = run.samples.find((s) => (s.flight?.atmDensity ?? 0) > 0);
    expect(first).toBeDefined();
    const t = first?.t ?? Number.NaN;
    const path = answered
      .filter((p) => p.t <= t && (p.states.at(-1)?.t ?? -1) >= t)
      .at(-1);
    expect(path).toBeDefined();
    if (!path) return;
    const altitudeAt = (at: number) =>
      length(stateOnCoast(path, at)?.pos ?? [0, 0, 0]) - KERBIN_RADIUS;
    expect(inAir(altitudeAt(t))).toBe(true);
    expect(inAir(altitudeAt(before(t)))).toBe(false);
    expect(first?.flight?.altitudeAsl).toBeLessThan(AIR_TOP);
  });

  it("flies a pass that dips into the air for a moment between two looks", async () => {
    const rp = KERBIN_RADIUS + AIR_TOP - 0.05;
    const ra = KERBIN_RADIUS + 300_000;
    const { position, velocity } = onOrbit(KERBIN_RADIUS + 100_000, rp, ra);
    const { run } = await flown(coasting(position, velocity), 1e9);
    /* One period from a start falling towards the periapsis holds that periapsis and no other. */
    const period = 2 * Math.PI * Math.sqrt(((rp + ra) / 2) ** 3 / KERBIN_MU);
    const firstPass = run.samples.filter((s) => s.t < period);
    const inTheAir = firstPass.filter((s) => (s.flight?.atmDensity ?? 0) > 0);
    expect(inTheAir.length).toBeGreaterThan(0);
    const out = inTheAir.at(-1)?.t ?? Number.POSITIVE_INFINITY;
    expect(
      firstPass.some(
        (s) => s.t > out && (s.flight?.altitudeAsl ?? 0) >= AIR_TOP,
      ),
    ).toBe(true);
    expect(run.outcome.kind).not.toBe("impact");
  });
});
