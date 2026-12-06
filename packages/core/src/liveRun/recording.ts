import { predict } from "@ksp-gonogo/prediction";
import { keplerSource } from "@ksp-gonogo/prediction/testing";
import { SasMode, SpeedDisplayMode } from "@ksp-gonogo/sitrep-sdk";
import type { RelayedRun } from "@ksp-gonogo/sitrep-sdk/spine";
import { editorWire } from "../planning/editorFixture";
import { flightWire } from "../planning/flightFixture";
import { type LiveRunContext, startLiveRun } from "./controller";

/**
 * The readings a recorded run is flown from: the game time they were read at,
 * and the craft's orbit and flight as the mod publishes them. Everything else
 * the controller hears is a fixed two-stage craft coasting in the stock Kerbol
 * system.
 */
export interface RecordingScene {
  /** The game time of the readings, in seconds. */
  ut: number;
  /** The `vessel.orbit` payload. */
  orbit: Record<string, unknown>;
  /** The `vessel.flight` payload. */
  flight: Record<string, unknown>;
  /** What the craft's controls read over the defaults (SAS on in prograde, no throttle, no input), such as a throttle for a burn. */
  control?: Record<string, unknown>;
  /** The `vessel.target` payload, or absent for no target. */
  target?: Record<string, unknown>;
}

export const kerbolBodies = () => ({
  bodies: [
    {
      name: "Sun",
      index: 0,
      parentIndex: null,
      radius: 261_600_000,
      gravParameter: 1.1723327948324905e18,
      rotationPeriod: 432_000,
      initialRotation: 0,
    },
    {
      name: "Kerbin",
      index: 1,
      parentIndex: 0,
      radius: 600_000,
      gravParameter: 3_531_599_999_999.9995,
      sphereOfInfluence: 84_159_286.47963049,
      rotationPeriod: 21_549.425183089825,
      highestTerrain: 6_761,
      initialRotation: 90,
      orbit: {
        sma: 13_599_840_256,
        ecc: 0,
        inc: 0,
        lan: 0,
        argPe: 0,
        meanAnomalyAtEpoch: 3.14000010490417,
        epoch: 0,
      },
    },
    {
      name: "Mun",
      index: 2,
      parentIndex: 1,
      radius: 200_000,
      gravParameter: 65_138_397_520.78069,
      sphereOfInfluence: 2_429_559.1165647474,
      rotationPeriod: 138_984.37657447575,
      initialRotation: 230,
      orbit: {
        sma: 12_000_000,
        ecc: 0,
        inc: 0,
        lan: 0,
        argPe: 0,
        meanAnomalyAtEpoch: 1.70000004768372,
        epoch: 0,
      },
    },
  ],
});

type Listener = (
  payload: unknown,
  validAt: number | undefined,
  current: boolean,
) => void;

/**
 * Flies the live run the app flies, from `scene`, with the same controller and
 * the same prediction, in this process, and returns the run in the form the app
 * relays it to a station. The run is not edited after it is flown.
 */
export async function flyRecording(scene: RecordingScene): Promise<RelayedRun> {
  const listeners = new Map<string, Set<Listener>>();
  const say = (topic: string, payload: unknown) => {
    for (const listener of listeners.get(topic) ?? [])
      listener(payload, scene.ut, true);
  };
  const flown: RelayedRun[] = [];
  const context: LiveRunContext = {
    watch: (topic, onValue) => {
      const set = listeners.get(topic) ?? new Set<Listener>();
      set.add(onValue);
      listeners.set(topic, set);
      return () => {
        set.delete(onValue);
      };
    },
    paths: () => keplerSource,
    /* The run is recorded for whoever replays it, so it is flown with no reading on this page. */
    readElsewhere: () => true,
    onRun: (run) => {
      if (run && run.startUt === scene.ut && !run.relayed().notKnown)
        flown.push(run.relayed());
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
    const craft = flightWire(
      editorWire("editor-two-stage"),
      kerbolBodies() as never,
      scene.ut,
      { node: false },
    );
    say("trackingStation.bodies", kerbolBodies());
    say("vessel.parts", craft["vessel.parts"]);
    say("vessel.flightModel", craft["vessel.flightModel"]);
    say("vessel.structure", craft["vessel.structure"]);
    say("vessel.identity", craft["vessel.identity"]);
    say("vessel.control", {
      sas: true,
      sasMode: SasMode.Prograde,
      speedMode: SpeedDisplayMode.Orbit,
      throttle: 0,
      flyByWire: false,
      pitch: 0,
      yaw: 0,
      roll: 0,
      ...scene.control,
    });
    say("vessel.attitude", { heading: 90, pitch: 0, roll: 0 });
    say("system.uplink.pending", { pending: [] });
    say("dv.stages", [{ stage: 0, burnTime: 60 }]);
    say("vessel.target", scene.target ?? null);
    say("vessel.flight", scene.flight);
    say("vessel.orbit", scene.orbit);
    const deadline = Date.now() + 60_000;
    while (flown.length === 0) {
      if (Date.now() > deadline) throw new Error("the live run was not flown");
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
    return structuredClone(flown[0]);
  } finally {
    stop();
  }
}
