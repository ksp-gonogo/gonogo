import { predict } from "@ksp-gonogo/prediction";
import { keplerSource } from "@ksp-gonogo/prediction/testing";
import { SasMode, SpeedDisplayMode } from "@ksp-gonogo/sitrep-sdk";
import type { RelayedRun } from "@ksp-gonogo/sitrep-sdk/spine";
import { describe, expect, it } from "vitest";
import { editorWire } from "../planning/editorFixture";
import { flightWire } from "../planning/flightFixture";
import { type LiveRunContext, startLiveRun } from "./controller";
import { kerbolBodies } from "./recording";

type Listener = (
  payload: unknown,
  validAt: number | undefined,
  current: boolean,
) => void;

const ORBIT = {
  referenceBodyIndex: 1,
  sma: 5_000_000,
  ecc: 0.86,
  inc: 0,
  lan: 0,
  argPe: 0,
  meanAnomalyAtEpoch: 0,
  mu: 3.5316e12,
  horizon: { kind: 1, trajectoryKind: 1 },
};
const FLIGHT = {
  latitude: 0,
  longitude: 0,
  altitudeAsl: 100_000,
  altitudeAslCentreOfMass: 100_000,
  altitudeTerrain: 100_000,
  orbitalSpeed: 3_063,
};

describe("a live run that ends at its own start", () => {
  it("is flown again from the next orbit reading, so a provider that refused the first ask does not leave the run empty", async () => {
    const listeners = new Map<string, Set<Listener>>();
    const say = (topic: string, payload: unknown, ut: number) => {
      for (const listener of listeners.get(topic) ?? [])
        listener(payload, ut, true);
    };
    const published: RelayedRun[] = [];
    let asked = 0;
    const context: LiveRunContext = {
      watch: (topic, onValue) => {
        const set = listeners.get(topic) ?? new Set<Listener>();
        set.add(onValue);
        listeners.set(topic, set);
        return () => set.delete(onValue);
      },
      /* A provider that is not ready for the first ask after a game loads and answers every one after. */
      paths: () => ({
        ...keplerSource,
        paths: async (asks) => {
          asked++;
          return asked === 1
            ? asks.map(() => ({
                kind: "refused" as const,
                refusal: "The provider is not ready.",
                stillWorking: false,
              }))
            : keplerSource.paths(asks);
        },
      }),
      readElsewhere: () => true,
      onRun: (run) => {
        if (run) published.push(run.relayed());
      },
      client: {
        predict: async (request) =>
          predict(request.input, {
            paths: request.paths,
            batches: request.batches,
            maxTime: request.maxTime,
          }),
      },
    };
    const stop = startLiveRun(context);
    try {
      const ut = 1000;
      const craft = flightWire(
        editorWire("editor-two-stage"),
        kerbolBodies() as never,
        ut,
        { node: false },
      );
      say("trackingStation.bodies", kerbolBodies(), ut);
      say("vessel.parts", craft["vessel.parts"], ut);
      say("vessel.flightModel", craft["vessel.flightModel"], ut);
      say("vessel.structure", craft["vessel.structure"], ut);
      say("vessel.identity", craft["vessel.identity"], ut);
      say(
        "vessel.control",
        {
          sas: true,
          sasMode: SasMode.Prograde,
          speedMode: SpeedDisplayMode.Orbit,
          throttle: 0,
          flyByWire: false,
          pitch: 0,
          yaw: 0,
          roll: 0,
        },
        ut,
      );
      say("vessel.attitude", { heading: 90, pitch: 0, roll: 0 }, ut);
      say("system.uplink.pending", { pending: [] }, ut);
      say("dv.stages", [{ stage: 0, burnTime: 60 }], ut);
      say("vessel.target", null, ut);
      say("vessel.flight", FLIGHT, ut);
      say("vessel.orbit", { ...ORBIT, epoch: ut }, ut);
      await until(() => asked >= 1);
      await settle();
      expect(published.at(-1)?.endUt).toBe(published.at(-1)?.startUt);

      /* The game keeps sending the orbit, a second on. */
      say("vessel.orbit", { ...ORBIT, epoch: ut + 1 }, ut + 1);
      await until(() => (published.at(-1)?.endUt ?? 0) > ut + 100);

      const last = published.at(-1);
      expect(last?.notKnown).toBeUndefined();
      expect(last?.endUt).toBeGreaterThan(
        last?.startUt ?? Number.POSITIVE_INFINITY,
      );
      expect(asked).toBeGreaterThan(1);
    } finally {
      stop();
    }
  }, 60_000);
});

async function settle(): Promise<void> {
  await new Promise((resolve) => setTimeout(resolve, 200));
}

async function until(check: () => boolean, ms = 15_000): Promise<void> {
  const deadline = Date.now() + ms;
  while (!check()) {
    if (Date.now() > deadline) throw new Error("timed out waiting");
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
}
