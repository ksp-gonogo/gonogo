import { value } from "@ksp-gonogo/sitrep-sdk";
import { stockAero } from "./aero/stock";
import { SolarSystem } from "./conic";
import { loadEphemeris } from "./ephemeris";
import { planPilot } from "./pilot/planPilot";
import { simulate } from "./simulate";
import { inOrbit } from "./test/inOrbit";
import { PullingBodies } from "./test/pullingBodies";
import type { PredictionInput } from "./types";

const UT = 77_560;
const KERBIN = 1;
const KERBIN_MU = 3_531_600_000_000;
const KERBIN_RADIUS = 600_000;
/** The height of the top of Kerbin's air. */
const AIR = 70_000;
/** An apoapsis out where the Mun moves the periapsis by tens of kilometres an orbit. */
const HIGH = KERBIN_RADIUS + 9_000_000;
/** How far round its orbit the craft starts, a little before its apoapsis. */
const START = (178 * Math.PI) / 180;

/** A craft nearing the apoapsis of an orbit with a periapsis `low` metres up at `angle` degrees, with a small burn to make there. */
function grazing(low: number, angle: number): PredictionInput {
  const rp = KERBIN_RADIUS + low;
  const p = (2 * rp * HIGH) / (rp + HIGH);
  const e = (HIGH - rp) / (HIGH + rp);
  const r = p / (1 + e * Math.cos(START));
  const k = Math.sqrt(KERBIN_MU / p);
  const w = (angle * Math.PI) / 180;
  const turned = (x: number, y: number): [number, number, number] => [
    x * Math.cos(w) - y * Math.sin(w),
    x * Math.sin(w) + y * Math.cos(w),
    0,
  ];
  return {
    ...inOrbit([
      {
        id: "burn",
        kind: "burn",
        inputs: {
          moment: "apoapsis",
          prograde: value("m/s", 0),
          normal: value("m/s", 5),
          radial: value("m/s", 0),
        },
      },
    ]),
    start: {
      position: turned(r * Math.cos(START), r * Math.sin(START)),
      velocity: turned(-k * Math.sin(START), k * (e + Math.cos(START))),
      stage: 1,
    },
  };
}

async function fly(base: PredictionInput, bodies: PullingBodies) {
  if (!base.system) throw new Error("no system");
  const input = {
    ...base,
    system: { ...base.system, ephemeris: await loadEphemeris(base, bodies) },
  };
  const run = await simulate(input, {
    aero: stockAero,
    pilot: planPilot(input.body, input.system),
    paths: bodies,
  });
  const system = SolarSystem.of(input) as SolarSystem;
  const last = run.samples.at(-1);
  if (!last) throw new Error("no samples");
  const from = system.toGame({
    pos: last.state.position,
    vel: last.state.velocity,
  });
  /* The craft ends its run climbing or close to its apoapsis, so its next low point is looked for from past the top. */
  const over = bodies.furthest(KERBIN, from, UT + last.t).ut + 60;
  const next = bodies.closest(
    KERBIN,
    bodies.carry(from, UT + last.t, over),
    over,
  );
  return { run, last, nextLow: next.radius - KERBIN_RADIUS };
}

describe("whether an orbit stays clear of the air where every body pulls on the craft", () => {
  let bodies: PullingBodies;
  beforeAll(async () => {
    bodies = await PullingBodies.from(UT);
  });

  it("does not call a craft in orbit that the Mun is taking down into the air", async () => {
    const { run, last, nextLow } = await fly(grazing(90_000, 90), bodies);
    const said = `${run.outcome.kind} at ${last.t.toFixed(0)} s, next low ${nextLow.toFixed(0)} m`;
    expect(run.outcome.kind !== "orbit" || nextLow > AIR, said).toBe(true);
  });

  it("runs a drain that holds at every height of the last orbit to where it empties the store", async () => {
    /* A drain that needs height, set between the low point the bodies give the last orbit and the lower one its conic has. */
    const above = 450_000;
    const base = grazing(75_000, 0);
    const part = base.craft.parts.find((p) =>
      p.resources.some((r) => r.name === "ElectricCharge" && r.amount > 0),
    );
    if (!part) throw new Error("no store of charge");
    const drained: PredictionInput = {
      ...base,
      models: [
        {
          id: "high",
          gates: [
            { id: "high", label: "High", anyOf: [{ altitudeMin: above }] },
          ],
          resources: [
            {
              partId: part.id,
              resource: "ElectricCharge",
              perSecond: -0.0005,
              gate: "high",
            },
          ],
        },
      ],
    };
    const { run, last, nextLow } = await fly(drained, bodies);
    expect(run.outcome.kind).toBe("orbit");
    expect(last.orbit.periapsis).toBeLessThan(above);
    expect(nextLow).toBeGreaterThan(above);
    expect(run.unknown?.map((u) => u.resource) ?? []).not.toContain(
      "ElectricCharge",
    );
  });

  it("calls a craft in orbit that the Mun is taking clear of the air", async () => {
    const { run, last, nextLow } = await fly(grazing(66_000, 120), bodies);
    const said = `${run.outcome.kind} at ${last.t.toFixed(0)} s, next low ${nextLow.toFixed(0)} m`;
    expect(run.outcome.kind, said).toBe("orbit");
    expect(nextLow).toBeGreaterThan(AIR);
  });
});
