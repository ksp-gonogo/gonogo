import { bench, describe } from "vitest";
import { placesToSend } from "./writtenPlaces";

/*
 * Times what the page's own thread spends sending a worker the provider's
 * places of the bodies, which is the copy the message is given: 16 bodies at
 * 2 048 places each, by both of the provider's answers, sent as they are and
 * sent as `placesToSend` gives them once the places have been written for the
 * prediction's key. Run from the package with
 * `pnpm exec vitest bench src/sentPlaces.bench.ts`.
 */

const places = () =>
  Object.fromEntries(
    Array.from({ length: 16 }, (_, b) => [
      `Body ${b}`,
      Array.from({ length: 2_048 }, (_, i) => ({
        ut: 87_000.5 + i * 337.25,
        pos: [
          Math.sin(i * 0.01 + b) * 1.3599840256e10,
          Math.cos(i * 0.01 + b) * 1.3599840256e10,
          Math.sin(i * 0.003) * 4.2e7,
        ],
        vel: [
          Math.cos(i * 0.01 + b) * 9284.5,
          Math.sin(i * 0.01 + b) * 9284.5,
          0.123456789 * i,
        ],
        orientation: [0, Math.sin(i * 0.02), 0, Math.cos(i * 0.02)],
      })),
    ]),
  );

describe("sending a worker the places of 16 bodies, both answers", () => {
  const bodies = places();
  const analyticBodies = places();
  placesToSend(bodies);
  placesToSend(analyticBodies);
  bench("as they are", () => {
    structuredClone({ type: "places", key: 1, bodies, analyticBodies });
  });
  bench("as their numbers", () => {
    structuredClone({
      type: "places",
      key: 1,
      bodies: placesToSend(bodies),
      analyticBodies: placesToSend(analyticBodies),
    });
  });
});
