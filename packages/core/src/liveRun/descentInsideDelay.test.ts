// @vitest-environment node
import { readFileSync } from "node:fs";
import { predict } from "@ksp-gonogo/prediction";
import { keplerSource } from "@ksp-gonogo/prediction/testing";
import { Situation } from "@ksp-gonogo/sitrep-sdk";
import {
  type LiveRun,
  liveRunNow,
  noteLiveRunAskedPast,
  setLiveRun,
} from "@ksp-gonogo/sitrep-sdk/spine";
import { afterEach, describe, expect, it } from "vitest";
import { type LiveRunContext, startLiveRun } from "./controller";
import { runFromRelay } from "./relay";
import type { LiveRunFlown } from "./runOf";

/** A capsule at 53 km on its way down to Kerbin's sea, which it reaches about 340 s later under its parachutes. */
const recorded: {
  ut: number;
  /** Payloads as they crossed the wire, so plain numbers, naming only what the test reads. */
  topics: Record<string, unknown> & {
    "vessel.orbit": { mu: number };
    "vessel.flight": object;
    "vessel.identity": object;
    "time.warp": object;
  };
} = JSON.parse(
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

/** The controller over a stream the test speaks, with every run it gives the store. */
function mount() {
  const listeners = new Map<string, Set<Listener>>();
  const given: (LiveRunFlown | undefined)[] = [];
  const air = { flights: 0, sent: 0 };
  stop = startLiveRun({
    watch: (topic, onValue) => {
      const set = listeners.get(topic) ?? new Set<Listener>();
      set.add(onValue);
      listeners.set(topic, set);
      return () => set.delete(onValue);
    },
    paths: () => keplerSource,
    readElsewhere: () => true,
    onRun: (run) => given.push(run),
    terrain: () => ({
      label: "terrain",
      heights: async (_body, points) => points.map(() => SEA_FLOOR),
    }),
    client: {
      predict: async (request) => {
        air.flights += 1;
        air.sent += 1;
        await new Promise((resolve) => setTimeout(resolve, 0));
        try {
          return predict(request.input, {
            paths: request.paths,
            batches: request.batches,
            maxTime: request.maxTime,
          });
        } finally {
          air.flights -= 1;
        }
      },
    },
  });
  return {
    given,
    air,
    say(topic: string, payload: unknown, validAt: number, arrived: number) {
      for (const listener of listeners.get(topic) ?? [])
        listener(payload, validAt, true, arrived);
    },
    /** Resolves once no prediction is in the air and none was set off by the last. */
    async landed() {
      for (let idle = 0; idle < 3; ) {
        await new Promise((resolve) => setTimeout(resolve, 0));
        idle = air.flights === 0 ? idle + 1 : 0;
      }
    },
  };
}

/** The whole way down, flown once from the recorded readings. */
async function wayDown(): Promise<LiveRun> {
  const h = mount();
  const { ut, topics } = recorded;
  for (const [topic, payload] of Object.entries(topics))
    h.say(topic, payload, ut, ut);
  await h.landed();
  const down = liveRunNow();
  stop?.();
  if (down?.outcome?.kind !== "impact")
    throw new Error("the capsule did not come down");
  return down;
}

/** The share of the speed of the run the capsule in the test falls at, so its readings leave each run as those under a parachute do. */
const SLOWER = 0.97;

describe("a craft falling to a touchdown nearer in time than its signal delay", () => {
  it.each([
    { delay: 0.1 },
    { delay: 5 },
    { delay: 73 },
  ])("keeps its forecast at every instant with $delay s of delay", async ({
    delay,
  }) => {
    const down = await wayDown();
    const { topics } = recorded;
    const orbit = topics["vessel.orbit"];
    const flight = topics["vessel.flight"];
    const from = down.endUt - 90;
    const heard = mount();
    const reading = (at: number) => {
      const then = from + (at - from) * SLOWER;
      const state = down.stateAt(then);
      if (!state) throw new Error(`the capsule is nowhere at ${at}`);
      return {
        orbit: {
          ...orbit,
          sma: state.sma,
          ecc: state.ecc,
          inc: state.inc,
          lan: state.lan,
          argPe: state.argPe,
          meanAnomalyAtEpoch: state.meanAnomalyAtEpoch,
          epoch: at,
        },
        flight: {
          ...flight,
          altitudeAsl: state.altitudeAsl,
          altitudeAslCentreOfMass: state.altitudeAsl,
          altitudeTerrain: state.altitudeAsl - SEA_FLOOR,
          orbitalSpeed: state.orbitalSpeed,
        },
      };
    };
    const tell = (at: number) => {
      const { orbit: o, flight: f } = reading(at);
      heard.say("vessel.flight", f, at, at + delay);
      heard.say("vessel.orbit", o, at, at + delay);
    };
    for (const [topic, payload] of Object.entries(topics))
      if (topic !== "vessel.orbit" && topic !== "vessel.flight")
        heard.say(topic, payload, from, from + delay);
    tell(from);
    await heard.landed();
    tell(from + 1);
    await heard.landed();
    expect(liveRunNow()?.outcome?.kind).toBe("impact");

    const firstGiven = heard.given.length;
    const sent = heard.air.sent;
    /** The instants the screen had no forecast at, in seconds since the first reading. */
    const blank: string[] = [];
    const look = (at: number, when: string) => {
      const run = liveRunNow();
      const now = at + delay;
      if (!run?.stateAt(at)) blank.push(`${at - from} ${when}: view`);
      if (!run?.stateAt(now)) blank.push(`${at - from} ${when}: now`);
      if (run?.storeAt?.(now, "ElectricCharge") === undefined)
        blank.push(`${at - from} ${when}: charge`);
      const relayed = heard.given.at(-1)?.relayed();
      const station = relayed && runFromRelay(structuredClone(relayed));
      if (!station?.stateAt(at) || !station.stateAt(now))
        blank.push(`${at - from} ${when}: station`);
      /* A screen that finds nothing at the craft's present says so. */
      if (run && now > run.endUt) noteLiveRunAskedPast(now);
    };
    /* The capsule lands 93 s in, after more than one of its runs has had it down. */
    const seconds = 92;
    for (let k = 2; k <= seconds; k++) {
      const at = from + k;
      heard.say("time.warp", topics["time.warp"], at + delay, at + delay);
      tell(at);
      look(at, "heard");
      await heard.landed();
      look(at, "landed");
    }
    expect(blank).toEqual([]);
    expect(heard.given.slice(firstGiven)).not.toContain(undefined);
    /* A reading the run agrees with asks for no flight, so there are far fewer flights than readings. */
    expect(heard.air.sent - sent).toBeLessThan(seconds / 4);
  }, 240_000);
});

describe("a craft coasting round an orbit", () => {
  it.each(
    [0.1, 5, 73].flatMap((delay) => [
      { delay, warp: 1 },
      { delay, warp: 50 },
    ]),
  )("keeps its forecast at every instant with $delay s of delay at $warp times warp", async ({
    delay,
    warp,
  }) => {
    const { topics, ut } = recorded;
    const orbit = topics["vessel.orbit"];
    const flight = topics["vessel.flight"];
    const identity = topics["vessel.identity"];
    const mu = orbit.mu;
    const sma = 800_000;
    const motion = Math.sqrt(mu / sma ** 3);
    const heard = mount();
    const tell = (at: number) => {
      const arrived = at + delay;
      /* The ground reads the warp rate at the game's present, however old the craft's readings are. */
      heard.say(
        "time.warp",
        { ...topics["time.warp"], warpRate: warp },
        arrived,
        arrived,
      );
      heard.say(
        "vessel.flight",
        {
          ...flight,
          altitudeAsl: 200_000,
          altitudeAslCentreOfMass: 200_000,
          altitudeTerrain: 200_000,
          orbitalSpeed: Math.sqrt(mu / sma),
        },
        at,
        arrived,
      );
      heard.say(
        "vessel.orbit",
        {
          ...orbit,
          sma,
          ecc: 0,
          inc: 0,
          lan: 0,
          argPe: 0,
          meanAnomalyAtEpoch: (motion * (at - ut)) % (2 * Math.PI),
          epoch: at,
        },
        at,
        arrived,
      );
    };
    for (const [topic, payload] of Object.entries(topics))
      if (!["vessel.orbit", "vessel.flight", "time.warp"].includes(topic))
        heard.say(
          topic,
          topic === "vessel.identity"
            ? { ...identity, situation: Situation.Orbiting }
            : payload,
          ut,
          ut + delay,
        );
    tell(ut);
    await heard.landed();
    tell(ut + warp);
    await heard.landed();

    const firstGiven = heard.given.length;
    const { sent } = heard.air;
    const blank: string[] = [];
    const look = (at: number, when: string) => {
      const run = liveRunNow();
      if (!run?.stateAt(at)) blank.push(`${at - ut} ${when}: view`);
      if (!run?.stateAt(at + delay)) blank.push(`${at - ut} ${when}: now`);
    };
    const readings = 90;
    for (let k = 2; k <= readings; k++) {
      const at = ut + k * warp;
      tell(at);
      look(at, "heard");
      await heard.landed();
      look(at, "landed");
    }
    expect(blank).toEqual([]);
    expect(heard.given.slice(firstGiven)).not.toContain(undefined);
    expect(heard.air.sent - sent).toBeLessThan(readings / 4);
  }, 240_000);
});
