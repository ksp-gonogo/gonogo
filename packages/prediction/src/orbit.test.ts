import { readFileSync } from "node:fs";
import { timesToApsides } from "./orbit";

interface Frame {
  sma: number;
  ecc: number;
  meanAnomalyAtEpoch: number;
  epoch: number;
  mu: number;
  timeToAp: number;
  timeToPe: number;
}

/* Orbit frames the game sent during the second recorded flight, each with the game's own times to its apsides. */
const frames: Frame[] = JSON.parse(
  readFileSync(
    new URL("./__fixtures__/two-stage.orbit-frames.json", import.meta.url),
    "utf8",
  ),
);

describe("times to the apsides", () => {
  it("are the game's own, for orbits the game reported in flight", () => {
    const checked = frames.filter((f) => f.timeToAp > 1);
    expect(checked.length).toBeGreaterThan(5);
    for (const f of checked) {
      const times = timesToApsides({ ...f, inc: 0, lan: 0, argPe: 0 }, f.epoch);
      expect(times.apoapsis).toBeCloseTo(f.timeToAp, 3);
      expect(times.periapsis).toBeCloseTo(f.timeToPe, 3);
    }
  });
});
