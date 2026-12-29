// @vitest-environment node
import { readFileSync } from "node:fs";
import { predict } from "@ksp-gonogo/prediction";
import { keplerSource } from "@ksp-gonogo/prediction/testing";
import { liveRunNow, setLiveRun } from "@ksp-gonogo/sitrep-sdk/spine";
import { afterEach, describe, expect, it } from "vitest";
import { type LiveRunContext, startLiveRun } from "./controller";

/**
 * The last readings a capsule sent at 53 km on its way down to Kerbin's sea,
 * a second before its link home went. It came down under its parachutes about
 * 340 s later, and no reading of it arrived for minutes after. The structure,
 * identity, attitude and stage figures are as the craft was known to be,
 * since the descent left no page frames to take them from.
 */
const recorded: { ut: number; topics: Record<string, unknown> } = JSON.parse(
  readFileSync(
    new URL("./__fixtures__/splashdown-no-link.json", import.meta.url),
    "utf8",
  ),
);

/** The sea floor under the capsule, in metres, so the sea is the surface it comes down on. */
const SEA_FLOOR = -500;

type Listener = Parameters<LiveRunContext["watch"]>[1];

let stop: (() => void) | undefined;
afterEach(() => {
  stop?.();
  setLiveRun(undefined);
});

/** Waits for `check` to hold, for as long as a slow machine may take over a flight to the ground. */
async function until(check: () => boolean, what: string) {
  const deadline = Date.now() + 120_000;
  while (!check()) {
    if (Date.now() > deadline) throw new Error(`never happened: ${what}`);
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
}

describe("a capsule that comes down with no link home", () => {
  it("is flown at rest from where its run brought it down, with the charge the run left it", async () => {
    const listeners = new Map<string, Set<Listener>>();
    const say = (topic: string, payload: unknown, at: number) => {
      for (const listener of listeners.get(topic) ?? [])
        listener(payload, at, true);
    };
    let inAir = 0;
    stop = startLiveRun({
      watch: (topic, onValue) => {
        const set = listeners.get(topic) ?? new Set<Listener>();
        set.add(onValue);
        listeners.set(topic, set);
        return () => set.delete(onValue);
      },
      paths: () => keplerSource,
      readElsewhere: () => true,
      terrain: () => ({
        label: "terrain",
        heights: async (_body, points) => points.map(() => SEA_FLOOR),
      }),
      client: {
        predict: async (request) => {
          inAir += 1;
          try {
            return predict(request.input, {
              paths: request.paths,
              batches: request.batches,
              maxTime: request.maxTime,
            });
          } finally {
            inAir -= 1;
          }
        },
      },
    });
    const { ut, topics } = recorded;
    /* The orbit was read a second before too, which is how far apart its readings came. */
    say("vessel.orbit", topics["vessel.orbit"], ut - 1);
    for (const [topic, payload] of Object.entries(topics))
      say(topic, payload, ut);
    await until(
      () => liveRunNow()?.outcome?.kind === "impact",
      "a run that comes down",
    );
    const down = liveRunNow();
    if (!down) throw new Error("no run stands");
    const before = {
      altitudeAsl: down.stateAt(down.endUt)?.altitudeAsl,
      charge: down.storeAt?.(down.endUt - 1, "ElectricCharge"),
    };
    expect(before.altitudeAsl).toBeCloseTo(0, -1);
    expect(before.charge).toBeGreaterThan(90);

    /* The ground goes on hearing the warp rate every 30 game seconds, to two minutes past the landing. */
    const warp = topics["time.warp"];
    for (let at = ut + 30; at <= down.endUt + 120; at += 30) {
      say("time.warp", warp, at);
      await new Promise((resolve) => setTimeout(resolve, 0));
      await until(() => inAir === 0, "the flight landing");
    }

    const rest = liveRunNow();
    const after = down.endUt + 100;
    expect(rest?.notKnown).toBeUndefined();
    /* The way down and the rest after it are one run, with no instant between them that it has no state at. */
    expect(rest?.startUt).toBe(down.startUt);
    for (const at of [down.endUt - 1, down.endUt, down.endUt + 1e-3])
      expect(rest?.stateAt(at)).toBeDefined();
    expect(rest?.outcome).toEqual(down.outcome);
    const state = rest?.stateAt(after);
    expect(state?.altitudeAsl).toBeCloseTo(before.altitudeAsl ?? Number.NaN, 0);
    /* At rest the capsule moves only as Kerbin's surface does under it. */
    expect(state?.orbitalSpeed).toBeCloseTo(174.9, 0);
    /* The charge goes on from what the run left, drawn down by a few tenths of a unit over 100 s, and not from the 109 last read. */
    const charge = rest?.storeAt?.(after, "ElectricCharge");
    expect(charge).toBeLessThanOrEqual(before.charge ?? Number.NaN);
    expect(charge).toBeGreaterThan((before.charge ?? Number.NaN) - 5);
  }, 240_000);
});
