import { value } from "@ksp-gonogo/sitrep-sdk";
import { describe, expect, it } from "vitest";
import type { CoastSource } from "./flightPaths";
import { predict } from "./predict";
import { munCraft } from "./test/fixtures";
import { stockSystem } from "./test/system";
import { keplerPaths } from "./testing/keplerPaths";
import type { PredictionInput, PredictionRun } from "./types";

const KERBIN_MU = 3_531_600_000_000;
const UT = 77_560;
const ORBIT_RADIUS = 600_000 + 100_000;
const COAST = 20_000;

/** The fixture craft in a circular 100 km orbit of Kerbin, waiting out {@link COAST} seconds. */
function onRails(): PredictionInput {
  return {
    ...munCraft(),
    system: stockSystem(UT),
    start: {
      position: [ORBIT_RADIUS, 0, 0],
      velocity: [0, Math.sqrt(KERBIN_MU / ORBIT_RADIUS), 0],
      stage: 1,
    },
    plan: {
      steps: [
        { id: "w", kind: "wait", inputs: { duration: value("s", COAST) } },
      ],
    },
  };
}

/* Flown as the live run flies it: a prediction of the craft's main run to the end it is asked for. */
async function fly(
  source: CoastSource,
): Promise<{ run: PredictionRun | undefined; requests: number }> {
  let requests = 0;
  const prediction = await predict(onRails(), {
    paths: {
      paths: (asks) => {
        requests += 1;
        return source.paths(asks);
      },
    },
    batches: 0,
    maxTime: COAST,
  });
  return { run: prediction?.runs[prediction.centre], requests };
}

/* A provider that gives no path asked to start after its state, so every coast is asked a stretch at a time. */
const stretchedOnly: CoastSource = {
  paths: (asks) =>
    keplerPaths
      .paths(asks)
      .then((answers) =>
        answers?.map((answer, n) =>
          asks[n].fromUt === undefined
            ? answer
            : { kind: "refused", refusal: "No.", stillWorking: false },
        ),
      ),
};

describe("a long coast on rails", () => {
  it("is asked of the provider in one request, which gives the path asking it a stretch at a time gives", async () => {
    const ahead = await fly(keplerPaths);
    const stretched = await fly(stretchedOnly);
    const track = ahead.run?.track ?? [];
    const other = stretched.run?.track ?? [];
    expect(track.at(-1)?.t).toBeCloseTo(COAST, 6);
    expect(ahead.requests).toBe(1);
    expect(stretched.requests).toBeGreaterThan(5);
    expect(track.length).toBe(other.length);
    for (const [n, point] of track.entries()) {
      const alone = other[n];
      expect(point.t).toBeCloseTo(alone.t, 6);
      expect(point.altitude).toBeCloseTo(alone.altitude, 3);
      expect(point.latitude).toBeCloseTo(alone.latitude, 9);
      expect(point.longitude).toBeCloseTo(alone.longitude, 9);
    }
  });
});
