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
const MUN = 2;
const MUN_RADIUS = 200_000;
const KERBIN_MU = 3_531_600_000_000;
const KERBIN_RADIUS = 600_000;
/** Halfway down Kerbin's air, where a return is aimed. */
const ENTRY = 35_000;

/** The run of `base` with every body pulling, and how close the path from one of its samples comes to a body's centre. */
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
  const system = SolarSystem.of(input);
  if (!system) throw new Error("no system");
  const lowest = (body: number, s: (typeof run.samples)[number]) =>
    bodies.closest(
      body,
      system.toGame({ pos: s.state.position, vel: s.state.velocity }),
      UT + s.t,
    ).radius;
  return { run, lowest };
}

/** How low the provider's path takes a craft over Kerbin once it has cut its burn home, from a circle `radius` metres from the centre and `degrees` round it. */
async function lowestAfterBurn(
  bodies: PullingBodies,
  radius: number,
  degrees: number,
) {
  const angle = (degrees * Math.PI) / 180;
  const speed = Math.sqrt(KERBIN_MU / radius);
  const base = inOrbit([
    { id: "home", kind: "land", inputs: { on: "Kerbin" } },
  ]);
  if (!base.start) throw new Error("no start");
  const { run, lowest } = await fly(
    {
      ...base,
      start: {
        ...base.start,
        position: [radius * Math.cos(angle), radius * Math.sin(angle), 0],
        velocity: [-speed * Math.sin(angle), speed * Math.cos(angle), 0],
      },
    },
    bodies,
  );
  const cut = run.events.find((e) => e.text === "Engines cut on the return");
  const after = run.samples.find((s) => cut && s.t >= cut.t);
  if (!after) throw new Error("no burn home");
  return lowest(KERBIN, after) - KERBIN_RADIUS;
}

describe("a burn home where every body pulls on the craft", () => {
  let bodies: PullingBodies;
  beforeAll(async () => {
    bodies = await PullingBodies.from(UT);
  });

  it.each([
    [4_000_000, 0],
    [8_000_000, 0],
    [8_000_000, 90],
    [8_000_000, 270],
  ])("from %d m out, %d degrees round, dips as far into the air as it is aimed", async (radius, degrees) => {
    const low = await lowestAfterBurn(bodies, radius, degrees);
    expect(Math.abs(low - ENTRY)).toBeLessThan(500);
  });

  it("is as steep at the Mun as it is aimed", async () => {
    const base = inOrbit([
      {
        id: "mun",
        kind: "transfer",
        inputs: { to: "Mun", arrivalPeriapsis: value("m", 500_000) },
      },
      {
        id: "orbit",
        kind: "reach-orbit",
        inputs: { body: "Mun", periapsis: value("m", 500_000) },
      },
      { id: "down", kind: "land", inputs: { on: "Mun" } },
    ]);
    const { run, lowest } = await fly(base, bodies);
    const lit = run.events.find((e) => e.text === "Deorbit burn at Mun");
    if (!lit) throw new Error("no deorbit burn");
    const paths = run.samples
      .filter((s) => s.t > lit.t + 5 && s.t < lit.t + 60)
      .map((s) => lowest(MUN, s));
    /* Aimed a quarter of the Mun's radius under its ground. */
    expect(Math.abs(Math.min(...paths) - (MUN_RADIUS * 3) / 4)).toBeLessThan(
      1_000,
    );
  });
});
