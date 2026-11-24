import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { value } from "@ksp-gonogo/sitrep-sdk";
import { stockAero } from "./aero/stock";
import { planPilot } from "./pilot/planPilot";
import type { Pilot } from "./providers";
import { simulate } from "./simulate";
import { recordedCraft, twoStageCraft } from "./test/fixtures";
import { splashPilot } from "./test/splashPilot";
import { twoStagePilot } from "./test/twoStagePilot";
import { keplerPaths } from "./testing/keplerPaths";
import type { PredictionInput, PredictionPlan, PredictionRun } from "./types";

/*
 * What the model gives for three flights, a row every ten seconds, held to
 * the figures on file. A change to where a value is worked out must leave
 * every one of them where it was. `UPDATE_CHARACTERISATION=1` writes the file
 * afresh, for a change that is meant to move them, and the formatter then
 * lays it out.
 */
const FILE = new URL("./__fixtures__/characterisation.json", import.meta.url);

type Rows = Record<string, number | string | null>[];

const finite = (n: number) => (Number.isFinite(n) ? n : null);

function rows(run: PredictionRun): Rows {
  const out: Rows = [];
  let next = 0;
  for (const s of run.samples) {
    if (s.t < next) continue;
    next = s.t + 10;
    out.push({
      t: s.t,
      altitude: s.flight.altitudeAsl,
      latitude: s.flight.latitude,
      longitude: s.flight.longitude,
      surfaceSpeed: s.flight.surfaceSpeed,
      orbitalSpeed: s.flight.orbitalSpeed,
      gForce: s.flight.gForce,
      q: s.flight.dynamicPressureKPa,
      mach: s.flight.mach,
      density: s.flight.atmDensity,
      temperature: s.flight.atmosphericTemperature ?? null,
      sma: s.orbit.sma,
      ecc: s.orbit.ecc,
      inc: s.orbit.inc,
      lan: s.orbit.lan,
      argPe: s.orbit.argPe,
      apoapsis: finite(s.orbit.apoapsis),
      periapsis: s.orbit.periapsis,
      mass: s.propulsion.totalMass,
      thrust: s.propulsion.currentThrust,
      heading: s.attitude.heading,
      pitch: s.attitude.pitch,
      dvVac: s.dv.summary.totalDvVac,
      dvActual: s.dv.summary.totalDvActual,
    });
  }
  out.push({
    apexT: run.apex.t,
    apex: run.apex.altitude,
    outcome: run.outcome.kind,
    endT: run.outcome.t,
    stages: run.stages.map((s) => s.t.toFixed(2)).join(","),
    steps: run.steps.map((s) => s.reachedAt?.toFixed(2) ?? "no").join(","),
    events: run.events.map((e) => `${e.t.toFixed(2)} ${e.text}`).join("; "),
  });
  return out;
}

const orbitPlan: PredictionPlan = {
  steps: [
    {
      id: "a",
      kind: "launch",
      inputs: { heading: value("°", 90), clearAltitude: value("m", 10_000) },
    },
    {
      id: "b",
      kind: "reach-orbit",
      inputs: { body: "Kerbin", periapsis: value("m", 80_000) },
    },
  ],
};

/* The two-stage craft with three times the upper tank's propellant and twice the lower's, which the plan's pilot can put in orbit. */
function orbiter(): Omit<PredictionInput, "plan"> {
  const craft = twoStageCraft();
  return {
    ...craft,
    craft: {
      ...craft.craft,
      parts: craft.craft.parts.map((p) => {
        const by =
          p.name === "fuelTankSmallFlat"
            ? 3
            : p.name === "fuelTank.long"
              ? 2
              : 1;
        return by === 1
          ? p
          : {
              ...p,
              resources: p.resources.map((r) => ({
                ...r,
                amount: r.amount * by,
                maxAmount: r.maxAmount * by,
              })),
            };
      }),
    },
  };
}

const FLIGHTS: Record<string, () => { input: PredictionInput; pilot: Pilot }> =
  {
    "scripted launch": () => ({
      input: { ...recordedCraft(), plan: { steps: [] } },
      pilot: splashPilot,
    }),
    "two stages": () => ({
      input: { ...twoStageCraft(), plan: { steps: [] } },
      pilot: twoStagePilot,
    }),
    "to orbit": () => {
      const craft = orbiter();
      return {
        input: { ...craft, plan: orbitPlan },
        pilot: planPilot(craft.body),
      };
    },
  };

describe("the model's figures for three flights", () => {
  const update = process.env.UPDATE_CHARACTERISATION === "1";
  const now: Record<string, Rows> = {};
  const flown: Record<string, PredictionRun> = {};

  beforeAll(async () => {
    for (const [name, make] of Object.entries(FLIGHTS)) {
      const { input, pilot } = make();
      flown[name] = await simulate(input, {
        paths: keplerPaths,
        aero: stockAero,
        pilot,
      });
      now[name] = rows(flown[name]);
    }
    if (update || !existsSync(FILE))
      writeFileSync(FILE, `${JSON.stringify(now)}\n`);
  }, 120_000);

  it.each(Object.keys(FLIGHTS))("%s is where it was", (name) => {
    const was: Record<string, Rows> = JSON.parse(readFileSync(FILE, "utf8"));
    expect(now[name]).toHaveLength(was[name].length);
    now[name].forEach((row, i) => {
      for (const [key, value] of Object.entries(row)) {
        const before = was[name][i][key];
        if (typeof value === "number" && typeof before === "number") {
          const scale = Math.max(1, Math.abs(before));
          expect(
            Math.abs(value - before) / scale,
            `${name} row ${i} ${key}: ${before} became ${value}`,
          ).toBeLessThan(1e-9);
        } else expect(value, `${name} row ${i} ${key}`).toEqual(before);
      }
    });
  });

  it("samples a flight that ends in orbit at its last moment, with the orbit it ends in", () => {
    const run = flown["to orbit"];
    const last = run.samples[run.samples.length - 1];
    expect(run.outcome.kind).toBe("orbit");
    expect(last.t).toBe(run.outcome.t);
    // The plan asks for 80 km: the last sample is past the end of the burn that made it, and clear of Kerbin's air.
    expect(last.orbit.periapsis).toBeGreaterThan(76_000);
    expect(last.propulsion.currentThrust).toBe(0);
  });
});
