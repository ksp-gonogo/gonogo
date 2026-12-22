import { value } from "@ksp-gonogo/sitrep-sdk";
import { stockAero } from "./aero/stock";
import { SolarSystem } from "./conic";
import { loadEphemeris } from "./ephemeris";
import { planPilot } from "./pilot/planPilot";
import { simulate } from "./simulate";
import { inOrbit } from "./test/inOrbit";
import { PullingBodies } from "./test/pullingBodies";

const UT = 77_560;
const KERBIN = 1;
const MUN = 2;
const KERBIN_RADIUS = 600_000;
const MUN_RADIUS = 200_000;
/** Halfway down Kerbin's air, where a return is aimed. */
const ENTRY = 35_000;

/** A pass of the Mun at `altitude` metres that comes back to Kerbin with no burn, with how close the craft comes to each on the provider's path. */
async function passAndReturn(bodies: PullingBodies, altitude: number) {
  const base = inOrbit([
    {
      id: "mun",
      kind: "transfer",
      inputs: { to: "Mun", arrivalPeriapsis: value("m", altitude) },
    },
    { id: "home", kind: "land", inputs: { on: "Kerbin" } },
  ]);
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
  const arriving = run.samples.find((s) => s.body === "Mun");
  const back = run.samples.find(
    (s) => arriving && s.t > arriving.t && s.body === "Kerbin",
  );
  if (!arriving || !back) throw new Error("never passed the Mun");
  return {
    run,
    pass: lowest(MUN, arriving) - MUN_RADIUS,
    entry: lowest(KERBIN, back) - KERBIN_RADIUS,
  };
}

describe("a free return where every body pulls on the craft", () => {
  let bodies: PullingBodies;
  beforeAll(async () => {
    bodies = await PullingBodies.from(UT);
  });

  it.each([
    60_000, 200_000,
  ])("passes the Mun at %d m and comes back to the depth of air it is aimed for", async (altitude) => {
    const { run, pass, entry } = await passAndReturn(bodies, altitude);
    expect(Math.abs(pass - altitude)).toBeLessThan(1_000);
    expect(Math.abs(entry - ENTRY)).toBeLessThan(500);
    expect(run.events.map((e) => e.text)).not.toContain(
      "Return burn to Kerbin",
    );
  });
});
