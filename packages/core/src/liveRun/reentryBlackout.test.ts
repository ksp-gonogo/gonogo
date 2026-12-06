// @vitest-environment node
import { readFileSync } from "node:fs";
import { predict } from "@ksp-gonogo/prediction";
import { keplerSource } from "@ksp-gonogo/prediction/testing";
import type { LiveRun } from "@ksp-gonogo/sitrep-sdk/spine";
import { afterEach, describe, expect, it } from "vitest";
import { type LiveRunContext, startLiveRun } from "./controller";

/**
 * The last readings a Mk1 pod sent going down shield first through 55 km of
 * Kerbin's air, before its battery ran out and the stream stopped for the
 * rest of the heating. The game's own figures for the blackout, read from the
 * same flight after it, are the peak the run is held to.
 */
const recorded: { ut: number; topics: Record<string, unknown> } = JSON.parse(
  readFileSync(
    new URL("./__fixtures__/reentry-blackout.json", import.meta.url),
    "utf8",
  ),
);

/* The game's figures through the blackout: the shield's flux peaked 162 s after the last reading, and the shield's insides reached 378 K. */
const PEAK_UT = recorded.ut + 162;
const GAME_PEAK_FLUX_KW = 1826;
const GAME_SHIELD_K = 378;

let stop: (() => void) | undefined;
afterEach(() => stop?.());

/** Flies the controller from the recorded readings and resolves with the first run it publishes, or the reason it gave for none. */
async function flyFromRecording(): Promise<LiveRun> {
  type Listener = Parameters<LiveRunContext["watch"]>[1];
  const listeners = new Map<string, Set<Listener>>();
  const say = (topic: string, payload: unknown) => {
    for (const listener of listeners.get(topic) ?? [])
      listener(payload, recorded.ut, true);
  };
  let flown: LiveRun | undefined;
  let declined: string | undefined;
  stop = startLiveRun({
    watch: (topic, onValue) => {
      const set = listeners.get(topic) ?? new Set<Listener>();
      set.add(onValue);
      listeners.set(topic, set);
      return () => set.delete(onValue);
    },
    paths: () => keplerSource,
    readElsewhere: () => true,
    onRun: (run) => {
      if (!run) return;
      const why = run.relayed().notKnown;
      if (why) declined = why;
      else flown ??= run;
    },
    client: {
      predict: async (request) =>
        predict(request.input, {
          paths: request.paths,
          batches: request.batches,
          maxTime: request.maxTime,
        }),
    },
  });
  for (const [topic, payload] of Object.entries(recorded.topics))
    if (topic !== "vessel.orbit") say(topic, payload);
  /* The recording carried no stage or attitude, and the pod had staged its last: the controller reads them as the mod sends them. */
  say("vessel.structure", { currentStage: 0, partCount: 3 });
  say("vessel.attitude", { heading: 90, pitch: 0, roll: 0 });
  say("system.uplink.pending", { pending: [] });
  say("dv.stages", []);
  say("vessel.target", null);
  say("vessel.orbit", recorded.topics["vessel.orbit"]);
  const deadline = Date.now() + 60_000;
  while (flown === undefined) {
    if (Date.now() > deadline)
      throw new Error(`no run was flown: ${declined ?? "no reason given"}`);
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
  return flown;
}

describe("a re-entry whose stream stops before the heating", () => {
  it("flies a run from the last readings that carries the heat shield's flux and temperature through the blackout", async () => {
    const run = await flyFromRecording();
    const peak = run.figuresAt?.(PEAK_UT);
    expect(peak?.heatShieldFlux).toBeGreaterThan(GAME_PEAK_FLUX_KW * 0.8);
    expect(peak?.heatShieldFlux).toBeLessThan(GAME_PEAK_FLUX_KW * 1.3);
    expect(peak?.heatShieldTemp).toBeGreaterThan(GAME_SHIELD_K - 40);
    expect(peak?.heatShieldTemp).toBeLessThan(GAME_SHIELD_K + 40);
    expect(peak?.maxSkinTempRatio).toBeGreaterThan(0);
  }, 90_000);
});
