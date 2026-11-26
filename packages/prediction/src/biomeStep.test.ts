import { type PredictionModel, value } from "@ksp-gonogo/sitrep-sdk";
import { stockAero } from "./aero/stock";
import type { BiomeMap } from "./biomeMap";
import { ModelRun } from "./models";
import { planPilot } from "./pilot/planPilot";
import { simulate } from "./simulate";
import { munCraft } from "./test/fixtures";
import { stockSystem } from "./test/system";
import { keplerPaths } from "./testing/keplerPaths";
import type { PredictionInput } from "./types";

const KERBIN_MU = 3_531_600_000_000;
const UT = 77_560;
const ORBIT_RADIUS = 600_000 + 100_000;
const DECOUPLER = "3575096243";
const PROBE = munCraft().craft.parts[0].id;

/** The fixture craft's upper stage alone in a circular 100 km orbit of Kerbin, flying a wait. */
function inOrbit(seconds: number): PredictionInput {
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
      position: [ORBIT_RADIUS, 0, 0],
      velocity: [0, Math.sqrt(KERBIN_MU / ORBIT_RADIUS), 0],
      stage: 1,
    },
    plan: {
      steps: [
        {
          id: "w",
          kind: "wait-time",
          inputs: { duration: value("s", seconds) },
        },
      ],
    },
  };
}

/** A map whose western half of longitudes is "West" and eastern half "East", in the game's own layout. */
const halves: BiomeMap = {
  width: 4,
  height: 2,
  bytesPerPixel: 3,
  exactSearch: false,
  nonExactThreshold: -1,
  neighborColorThresh: 1 / 128,
  attributes: [
    { name: "West", color: [1, 0, 0, 1] },
    { name: "East", color: [0, 0, 1, 1] },
  ],
  palette: Uint8Array.from([255, 0, 0, 255, 0, 0, 255, 255]),
  pixels: Uint8Array.from([0, 0, 1, 1, 0, 0, 1, 1]),
};

const perBiome: PredictionModel = {
  id: "experiment",
  stores: [
    { resource: "data.West", capacity: 1e6 },
    { resource: "data.East", capacity: 1e6 },
  ],
  processes: [
    {
      partId: PROBE,
      inputs: {},
      outputs: { "data.{biome}": 1 },
    },
  ],
};

const fly = (input: PredictionInput) =>
  simulate(input, {
    aero: stockAero,
    pilot: planPilot(input.body, input.system, []),
    paths: keplerPaths,
  });

describe("a flight over a body whose biome map is known", () => {
  it("fills the store of each biome the path crosses, as long as it is over it", async () => {
    const run = await fly({
      ...inOrbit(1_700),
      models: [perBiome],
      biomeMaps: { Kerbin: halves },
    });
    const last = run.resources?.at(-1)?.amounts;
    const west = last?.["data.West"]?.current ?? 0;
    const east = last?.["data.East"]?.current ?? 0;
    expect(west).toBeGreaterThan(100);
    expect(east).toBeGreaterThan(100);
    expect(west + east).toBeGreaterThan(1_500);
  });

  it("names as not known only stores that exist, where an experiment of another body also records by biome", async () => {
    const twoBodies: PredictionModel = {
      id: "experiments",
      stores: [
        { resource: "kerbin.West", capacity: 1e6, label: "Scan data in West" },
        { resource: "kerbin.East", capacity: 1e6, label: "Scan data in East" },
        {
          resource: "mun.Midlands",
          capacity: 1e6,
          label: "Scan data in Midlands",
        },
      ],
      gates: [
        { id: "at-kerbin", label: "Scan", anyOf: [{ bodyIn: ["Kerbin"] }] },
        { id: "at-mun", label: "Scan", anyOf: [{ bodyIn: ["Mun"] }] },
      ],
      processes: [
        /* An antenna whose draw was not read, which leaves the charge not known. */
        {
          partId: PROBE,
          inputs: { ElectricCharge: 0 },
          outputs: {},
          notKnownWhile: [],
        },
        {
          partId: PROBE,
          inputs: { ElectricCharge: 0.01 },
          outputs: { "kerbin.{biome}": 1 },
          gate: "at-kerbin",
        },
        {
          partId: PROBE,
          inputs: { ElectricCharge: 0.01 },
          outputs: { "mun.{biome}": 1 },
          gate: "at-mun",
        },
      ],
    };
    const run = await fly({
      ...inOrbit(1_700),
      models: [twoBodies],
      biomeMaps: { Kerbin: halves },
    });
    const notKnown = (run.unknown ?? []).map((u) => u.resource).sort();
    expect(notKnown).toContain("ElectricCharge");
    expect(notKnown).toContain("kerbin.West");
    /* Kerbin's biome under the craft names no store of the Mun's experiment. */
    expect(notKnown.filter((r) => r.startsWith("mun."))).toEqual([]);
  });

  it("names as not known, where the place stops being followed, only held stores a process could fill where the craft is, each by its label", () => {
    const run = new ModelRun(
      [
        {
          id: "experiments",
          stores: [
            {
              resource: "kerbin.West",
              capacity: 1e6,
              label: "Scan data in Kerbin West",
            },
            {
              resource: "mun.Midlands",
              capacity: 1e6,
              label: "Scan data in Mun Midlands",
            },
            {
              resource: "ground.West",
              capacity: 1e6,
              label: "Soil data in Kerbin West",
            },
          ],
          gates: [
            { id: "at-kerbin", label: "Scan", anyOf: [{ bodyIn: ["Kerbin"] }] },
            { id: "at-mun", label: "Scan", anyOf: [{ bodyIn: ["Mun"] }] },
            {
              id: "on-kerbin",
              label: "Soil",
              anyOf: [{ bodyIn: ["Kerbin"], landed: true }],
            },
          ],
          processes: [
            {
              partId: PROBE,
              inputs: { ElectricCharge: 0.01 },
              outputs: { "kerbin.{biome}": 1 },
              gate: "at-kerbin",
            },
            {
              partId: PROBE,
              inputs: { ElectricCharge: 0.01 },
              outputs: { "mun.{biome}": 1 },
              gate: "at-mun",
            },
            {
              partId: PROBE,
              inputs: { ElectricCharge: 0.01 },
              outputs: { "ground.{biome}": 1 },
              gate: "on-kerbin",
            },
          ],
        },
      ],
      munCraft().craft.parts,
      undefined,
    );
    const following = run.followingPlace(true, {
      body: "Kerbin",
      landed: false,
    });
    expect(following.sort()).toEqual(["ElectricCharge", "kerbin.West"]);
    run.forget(following, 100);
    expect(run.events.map((e) => e.text).sort()).toEqual([
      "ElectricCharge not known",
      "Scan data in Kerbin West not known",
    ]);
    /* On the ground the landed store can change too. */
    expect(
      run.followingPlace(true, { body: "Kerbin", landed: true }).sort(),
    ).toEqual(["ElectricCharge", "ground.West", "kerbin.West"]);
  });

  it("knows no biome where the body has no map, so nothing is stored and the stores are not known", async () => {
    const run = await fly({
      ...inOrbit(300),
      models: [perBiome],
      biomeMaps: { Kerbin: null },
    });
    const last = run.resources?.at(-1)?.amounts;
    expect(last?.["data.West"]?.current ?? 0).toBe(0);
    expect(last?.["data.East"]?.current ?? 0).toBe(0);
  });

  it("gives a step a biome only in a cell the operator knows, and none where nothing is known", async () => {
    const stored = async (known: PredictionInput["biomeKnown"]) => {
      const run = await fly({
        ...inOrbit(1_700),
        models: [perBiome],
        biomeMaps: { Kerbin: halves },
        ...(known ? { biomeKnown: known } : {}),
      });
      const last = run.resources?.at(-1)?.amounts;
      return (
        (last?.["data.West"]?.current ?? 0) +
        (last?.["data.East"]?.current ?? 0)
      );
    };
    const half = {
      width: 360,
      height: 180,
      cells: Uint8Array.from({ length: 360 * 180 }, (_, i) =>
        i % 360 < 180 ? 1 : 0,
      ),
    };
    const free = await stored(undefined);
    const partly = await stored({ Kerbin: half });
    expect(await stored({ Kerbin: null })).toBe(0);
    expect(partly).toBeGreaterThan(100);
    expect(partly).toBeLessThan(free * 0.8);
  });
});
