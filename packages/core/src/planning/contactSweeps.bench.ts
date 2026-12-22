import type { PredictionInput } from "@ksp-gonogo/prediction";
import { bench, describe } from "vitest";
import { createContactSweeper } from "./contactSweeps";

/*
 * Times what the page's own thread spends handing the contact worker the
 * bodies for a round of sweeps: the copy a message to a worker is given, of
 * 16 bodies at 2 048 places each by both of the provider's answers. Sent whole
 * with every round, and through a sweeper that has already sent these places.
 * Run from the package with
 * `pnpm exec vitest bench src/planning/contactSweeps.bench.ts`.
 */

const table = () =>
  Object.fromEntries(
    Array.from({ length: 16 }, (_, b) => [
      `Body ${b}`,
      Array.from({ length: 2_048 }, (_, i) => ({
        ut: 87_000.5 + i * 337.25,
        pos: [
          Math.sin(i * 0.01 + b) * 1.3599840256e10,
          Math.cos(i * 0.01 + b) * 1.3599840256e10,
          Math.sin(i * 0.003) * 4.2e7,
        ] as const,
        vel: [
          Math.cos(i * 0.01 + b) * 9284.5,
          Math.sin(i * 0.01 + b) * 9284.5,
          0.123456789 * i,
        ] as const,
      })),
    ]),
  );

const placed: Pick<PredictionInput, "body" | "system"> = {
  body: {
    name: "Body 1",
    radius: 600_000,
    mu: 3.5316e12,
    rotationPeriod: 21_549.425,
  },
  system: {
    ut: 87_000.5,
    bodies: [],
    ephemeris: {
      bodies: table(),
      analyticBodies: table(),
      vessels: {},
    },
  },
};

describe("handing the contact worker the bodies for a round", () => {
  const sweeper = createContactSweeper({
    postMessage: (message) => {
      structuredClone(message);
    },
    addEventListener: () => {},
    terminate: () => {},
  });
  sweeper.round().placed(placed);

  bench("the places sent with every round", () => {
    structuredClone({ type: "placed", round: 1, placed });
  });
  bench("a round among places the worker holds", () => {
    sweeper.round().placed(placed);
  });
});
