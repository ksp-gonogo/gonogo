import { readFileSync } from "node:fs";
import type { PredictionEnvironment } from "@ksp-gonogo/sitrep-sdk";
import { describe, expect, it } from "vitest";
import { stockAero } from "./aero/stock";
import { holdPilot } from "./pilot/holdPilot";
import { simulate } from "./simulate";
import { conicPlaces, keplerPaths } from "./testing/keplerPaths";
import type { FlightStart, LiveHold, PredictionInput } from "./types";

interface Coast {
  ut: number;
  heading: number;
  pitch: number;
  input: PredictionInput;
  readings: { ut: number; charge: number }[];
}

const isCoast = (v: unknown): v is Coast =>
  typeof v === "object" &&
  v !== null &&
  "ut" in v &&
  typeof v.ut === "number" &&
  "heading" in v &&
  typeof v.heading === "number" &&
  "pitch" in v &&
  typeof v.pitch === "number" &&
  "input" in v &&
  typeof v.input === "object" &&
  "readings" in v &&
  Array.isArray(v.readings) &&
  v.readings.length > 0;

const readCoast = (): Coast => {
  const read: unknown = JSON.parse(
    readFileSync(
      new URL("./__fixtures__/crewed-coast.flight.json", import.meta.url),
      "utf8",
    ),
  );
  if (!isCoast(read)) throw new Error("the fixture is not a coast");
  return read;
};

/**
 * A crewed craft read in a running game over two orbits of Kerbin, with SAS in
 * Stability Assist and no panel out, so its charge only falls. The life
 * support's climate control is what makes the draw rise and fall. `input`
 * starts at the first reading of the coast: the orbit, the parts, the box and
 * the faces of each part, and one steady draw for everything else aboard, the
 * figure that fits the coast when the areas the game itself measured are flown.
 * The game's record leaves out which faces a joined part covers, so those are
 * worked out from the two parts' own faces.
 */
const coast = readCoast();

const CHARGE = "ElectricCharge";
const held = {
  kind: "heading",
  heading: coast.heading,
  pitch: coast.pitch,
} as const;
const ASSIST: LiveHold = { attitude: held, steady: true, changes: [] };

type Craft = NonNullable<PredictionEnvironment["craft"]>;

/** How far each reading is from the charge the run has then, over the readings in turn. */
const misses = async ({
  hold = ASSIST,
  start = {},
  parts = (given) => given,
}: {
  hold?: LiveHold;
  start?: Partial<FlightStart>;
  parts?: (given: Craft["parts"]) => Craft["parts"];
} = {}) => {
  const { input } = coast;
  const [model] = input.models ?? [];
  const environment = model?.environment;
  if (!input.start || !input.system || !environment?.craft)
    throw new Error("the fixture has no flight");
  const run = await simulate(
    {
      ...input,
      system: { ...input.system, ephemeris: conicPlaces(input.system) },
      start: { ...input.start, ...start },
      models: [
        {
          ...model,
          environment: {
            ...environment,
            craft: {
              ...environment.craft,
              parts: parts(environment.craft.parts),
            },
          },
        },
      ],
    },
    {
      paths: keplerPaths,
      aero: stockAero,
      pilot: holdPilot(hold, 0),
      maxTime: 3_850,
    },
  );
  expect(run.error).toBeUndefined();
  const samples = run.resources ?? [];
  return coast.readings.map(({ ut, charge }) => {
    const t = ut - coast.ut;
    const after = samples.findIndex((r) => r.t >= t);
    const [a, b] = [samples[after - 1], samples[after]];
    if (!a || !b) throw new Error("the run does not reach the reading");
    const share = (t - a.t) / (b.t - a.t);
    const [from, to] = [a, b].map((r) => r.amounts[CHARGE].current);
    return from + (to - from) * share - charge;
  });
};
const worst = (off: number[]) => Math.max(...off.map(Math.abs));

describe("the charge a crewed craft has left as it coasts two orbits", () => {
  it("is the charge read, to within an eightieth of what was used", async () => {
    const off = await misses();
    const [first, last] = [coast.readings[0], coast.readings.at(-1)];
    expect(first.charge).toBeCloseTo(926.39, 2);
    expect(last?.charge).toBeCloseTo(559.86, 2);
    expect(Math.abs(off[0])).toBeLessThan(0.5);
    expect(worst(off)).toBeLessThan(5);
  });

  it("is over a hundred out on one area for the whole run", async () => {
    expect(worst(await misses({ parts: () => undefined }))).toBeGreaterThan(
      100,
    );
  });

  it("is further out with the craft turned to keep its place against the horizon", async () => {
    const off = await misses({ hold: { attitude: held, changes: [] } });
    expect(worst(off)).toBeGreaterThan(40);
  });

  it("is further out with the craft still against the stars where the game's scene turns", async () => {
    const off = await misses({ start: { sceneTurnsBelow: 0 } });
    expect(worst(off)).toBeGreaterThan(10);
  });

  it("is the same for a craft nobody steers that turns as fast as the scene does", async () => {
    /* The craft heads east on an orbit over the equator, so the scene's turn is a pitch down. */
    const turn = { pitch: (-2 * Math.PI) / 21_549.425, yaw: 0, roll: 0 };
    const assisted = await misses();
    const adrift = await misses({ hold: { changes: [] }, start: { turn } });
    adrift.forEach((off, i) => {
      expect(Math.abs(off - assisted[i])).toBeLessThan(0.5);
    });
  });

  it("counts only the parts still aboard once the craft has staged", async () => {
    const { input } = coast;
    const lower = input.craft.parts.filter((p) => p.position[1] < -4);
    const staged: LiveHold = { ...ASSIST, changes: [{ t: 10, stage: 1 }] };
    const start = { stage: 4 };
    const whole = await misses({ hold: staged, start });
    /* The stage that leaves shades nothing and shows nothing, so giving it no area of its own is the same flight. */
    const bare = await misses({
      hold: staged,
      start,
      parts: (given) =>
        given?.map((p) =>
          lower.some((l) => l.id === p.partId) ? { ...p, absorptivity: 0 } : p,
        ),
    });
    whole.forEach((off, i) => {
      expect(Math.abs(off - bare[i])).toBeLessThan(0.5);
    });
    expect(Math.abs(whole[0] - (await misses())[0])).toBeGreaterThan(0.5);
  });

  it("goes by the one area for the whole run where a part named is not on the craft", async () => {
    const off = await misses({
      parts: (given) =>
        given?.map((p, i) => (i === 0 ? { ...p, partId: "not-aboard" } : p)),
    });
    expect(off).toEqual(await misses({ parts: () => undefined }));
  });
});
