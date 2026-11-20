import { readFileSync } from "node:fs";
import { expect, it } from "vitest";
import { stockAero } from "./aero/stock";
import { DEG } from "./math";
import type { Pilot } from "./providers";
import { simulate } from "./simulate";
import type { PredictionInput } from "./types";

const load = (name: string) =>
  JSON.parse(
    readFileSync(new URL(`./__fixtures__/${name}`, import.meta.url), "utf8"),
  );

interface Flown {
  t: number;
  pitch: number;
  heading: number;
  altitude: number;
  verticalSpeed: number;
  surfaceSpeed: number;
}

/*
 * A real flight of the craft in `offset-upper-stage.input.json` from a launch
 * site 739 m up at 45° N, where the air on the ground is at 260 K: a sample a
 * second on a clock that starts at ignition, to the end of the first stage's
 * burn. The craft lost control at Mach 1.05, 17.6 s up, tumbled for four
 * seconds and flew on.
 */
const flight: {
  launch: PredictionInput["launch"];
  temperature: number[];
  samples: Flown[];
} = load("highland-launch.flight.json");

/* Points the craft where the flight pointed at each moment, between two samples along the short way round. */
const asFlown: Pilot = {
  id: "test:as-flown",
  begin: () => ({
    reached: new Map(),
    covers: new Set(),
    events: [],
    finished: false,
    error: undefined,
    step: (s) => {
      const after = Math.max(
        1,
        flight.samples.findIndex((x) => x.t > s.t),
      );
      const a = flight.samples[after - 1];
      const b = flight.samples[after];
      const along = Math.min(1, Math.max(0, (s.t - a.t) / (b.t - a.t)));
      const way = (x: Flown) => [
        Math.cos(x.pitch * DEG) * Math.sin(x.heading * DEG),
        Math.cos(x.pitch * DEG) * Math.cos(x.heading * DEG),
        Math.sin(x.pitch * DEG),
      ];
      const [east, north, up] = way(a).map(
        (v, i) => v + (way(b)[i] - v) * along,
      );
      return {
        throttle: 1,
        stage: s.stage === 4 ? 1 : 0,
        attitude: {
          kind: "heading",
          heading: Math.atan2(east, north) / DEG,
          pitch: Math.atan2(up, Math.hypot(east, north)) / DEG,
        },
      };
    },
  }),
};

it("matches a flight from a cold, high launch site when pointed as that flight pointed", async () => {
  const input: PredictionInput = load("offset-upper-stage.input.json");
  const air = input.body.atmosphere;
  if (!air) throw new Error("the fixture has no atmosphere");
  const run = await simulate(
    {
      ...input,
      launch: flight.launch,
      body: {
        ...input.body,
        atmosphere: {
          ...air,
          table: { ...air.table, temperature: flight.temperature },
        },
      },
    },
    {
      aero: stockAero,
      pilot: asFlown,
      attitude: "commanded",
      maxTime: 36,
      sampleInterval: 0.02,
    },
  );
  const at = (t: number) => {
    const s = run.samples.reduce((best, x) =>
      Math.abs(x.t - t) < Math.abs(best.t - t) ? x : best,
    );
    return s.flight;
  };
  /* The flight's own height reads 7 m above the model's from the pad on, the craft's size. */
  for (const real of flight.samples.filter((x) => x.t > 1 && x.t < 36)) {
    const model = at(real.t);
    expect(Math.abs(model.altitudeAsl - real.altitude)).toBeLessThan(40);
    expect(Math.abs(model.surfaceSpeed - real.surfaceSpeed)).toBeLessThan(6);
    expect(Math.abs(model.verticalSpeed - real.verticalSpeed)).toBeLessThan(9);
  }
});
