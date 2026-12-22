import { bench, describe } from "vitest";
import { roundedTo } from "./roundedTo";

/*
 * Times the rounding of the tracks a prediction hands the page when it
 * arrives: 97 runs of 2 000 points, each point rounded four times, by text and
 * by `roundedTo`. Run from the package with
 * `pnpm exec vitest bench src/planning/roundedTo.bench.ts`.
 */

const POINTS = 97 * 2_000;
const track = Array.from({ length: POINTS }, (_, i) => ({
  t: 87_000.123456 + i * 0.731,
  latitude: Math.sin(i * 0.001) * 89.123456789,
  longitude: ((i * 0.0371) % 360) - 180,
  altitude: 70_000 + Math.cos(i * 0.002) * 55_555.555,
}));

function rounding(rounded: (n: number, places: number) => number) {
  let sum = 0;
  for (const p of track)
    sum +=
      rounded(p.t, 3) +
      rounded(p.latitude, 7) +
      rounded(p.longitude, 7) +
      rounded(p.altitude, 2);
  return sum;
}

describe("rounding the tracks of a prediction of 97 runs", () => {
  bench("as text and back", () => {
    rounding((n, places) => Number(n.toFixed(places)));
  });
  bench("roundedTo", () => {
    rounding(roundedTo);
  });
});
