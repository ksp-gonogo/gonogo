import { value } from "@ksp-gonogo/sitrep-sdk";
import { stockAero } from "./aero/stock";
import { SolarSystem } from "./conic";
import { loadEphemeris } from "./ephemeris";
import type { PathSource } from "./flightPaths";
import { length, sub, ZERO } from "./math";
import { planPilot } from "./pilot/planPilot";
import { simulate } from "./simulate";
import { inOrbit } from "./test/inOrbit";
import { PullingBodies } from "./test/pullingBodies";
import type { PlanStep } from "./types";

const UT = 77_560;
const MUN = 2;
const MUN_RADIUS = 200_000;
/** Metres a stock arrival is flown within of the periapsis asked for. */
const TOLERANCE = 500;

const transfer = (altitude: number): PlanStep => ({
  id: "mun",
  kind: "transfer",
  inputs: { to: "Mun", arrivalPeriapsis: value("m", altitude) },
});
const orbit = (altitude: number): PlanStep => ({
  id: "orbit",
  kind: "reach-orbit",
  inputs: { body: "Mun", periapsis: value("m", altitude) },
});

/** `bodies`, with every coast stopped once it is within `reach` metres of the Mun's centre. */
function stoppingShort(bodies: PullingBodies, reach: number): PathSource {
  return {
    bodies: bodies.bodies,
    paths: async (asks) =>
      (await bodies.paths(asks)).map((answer, n) => {
        if (answer.kind !== "integrated" || asks[n].burn) return answer;
        const near = answer.states.findIndex(({ ut, pos }) => {
          const mun =
            answer.centreBodyIndex === MUN ? ZERO : bodies.place(MUN, ut).pos;
          return length(sub(pos, mun)) < reach;
        });
        return near < 0
          ? answer
          : { ...answer, states: answer.states.slice(0, Math.max(near, 1)) };
      }),
  };
}

/** Flies `steps` from a parking orbit of Kerbin, with where the craft would come closest to the Mun if nothing more were burned after it entered the Mun's sphere of influence. */
async function fly(
  source: PathSource,
  bodies: PullingBodies,
  steps: PlanStep[],
) {
  const base = inOrbit(steps);
  if (!base.system) throw new Error("no system");
  const input = {
    ...base,
    system: { ...base.system, ephemeris: await loadEphemeris(base, source) },
  };
  const run = await simulate(input, {
    aero: stockAero,
    pilot: planPilot(input.body, input.system),
    paths: source,
  });
  const entry = run.samples.find((s) => s.body === "Mun");
  if (!entry) throw new Error("never reached the Mun");
  const system = SolarSystem.of(input);
  if (!system) throw new Error("no system");
  const flown = bodies.closest(
    MUN,
    system.toGame({ pos: entry.state.position, vel: entry.state.velocity }),
    UT + entry.t,
  );
  return {
    run,
    flown: { t: flown.ut - UT, altitude: flown.radius - MUN_RADIUS },
  };
}

describe("an arrival where every body pulls on the craft", () => {
  let bodies: PullingBodies;
  beforeAll(async () => {
    bodies = await PullingBodies.from(UT);
  });

  it.each([
    15_000, 60_000, 200_000, 500_000,
  ])("passes the Mun at the %d m asked for, and says so", async (asked) => {
    const { run, flown } = await fly(bodies, bodies, [transfer(asked)]);
    const { arrival } = run;
    expect(Math.abs((arrival?.periapsis ?? 0) - flown.altitude)).toBeLessThan(
      TOLERANCE,
    );
    expect(Math.abs((arrival?.t ?? 0) - flown.t)).toBeLessThan(1);
    expect(Math.abs(flown.altitude - asked)).toBeLessThan(TOLERANCE);
  });

  it("captures at the periapsis it flies", async () => {
    const { run } = await fly(bodies, bodies, [
      transfer(60_000),
      orbit(60_000),
    ]);
    const { outcome } = run;
    if (outcome.kind !== "orbit") throw new Error(outcome.kind);
    expect(Math.abs(outcome.periapsis - 60_000)).toBeLessThan(3_000);
    expect(Math.abs(outcome.apoapsis - 60_000)).toBeLessThan(3_000);
  });

  it.each([
    ["passing by", [transfer(15_000)]],
    ["capturing", [transfer(15_000), orbit(15_000)]],
  ])("states no arrival when %s on a path that stops before the periapsis", async (_, steps) => {
    const { run } = await fly(stoppingShort(bodies, 900_000), bodies, steps);
    expect(run.arrival).toBeUndefined();
    expect(run.outcome.kind).toBe("flying");
    expect(run.error).toBe("The game's path ends here.");
  });
});
