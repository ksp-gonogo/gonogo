// @vitest-environment node
import { readFileSync } from "node:fs";
import { predict } from "@ksp-gonogo/prediction";
import { keplerSource } from "@ksp-gonogo/prediction/testing";
import {
  elementsFromState,
  SasMode,
  Situation,
  SpeedDisplayMode,
} from "@ksp-gonogo/sitrep-sdk";
import { liveRunNow, setLiveRun } from "@ksp-gonogo/sitrep-sdk/spine";
import { afterEach, expect, it } from "vitest";
import { editorWire } from "../planning/editorFixture";
import { flightWire } from "../planning/flightFixture";
import { type LiveRunContext, startLiveRun } from "./controller";

/**
 * Fifty seconds of a powered descent to the Mun as the command centre on
 * Kerbin was sent it, 36 s behind the craft: the clock, then the control and
 * flight readings with the time each was true and the time it arrived. The
 * craft falls from 16 km with its throttle at rest, and from the tenth second
 * the throttle is pulsed, on at one reading and off at the next.
 */
const recorded: {
  clock: number[];
  /* Time true, time arrived, throttle. */
  control: [number, number, number][];
  /* Time true, time arrived, latitude, longitude, height of the root part and of the centre of mass above the datum, height above the ground, then vertical, surface and orbital speed. */
  flight: number[][];
} = JSON.parse(
  readFileSync(
    new URL("./__fixtures__/pulsed-descent.json", import.meta.url),
    "utf8",
  ),
);

const bodies = JSON.parse(
  readFileSync(
    new URL("./__fixtures__/splashdown-no-link.json", import.meta.url),
    "utf8",
  ),
).topics["trackingStation.bodies"];

const MUN_RADIUS = 200_000;
const MUN_MU = 65_138_397_520.78069;
/** The ground under the craft, in metres above the Mun's datum. */
const GROUND = 2_600;
/** Asks the provider answers in each second of the recording, which is what a game that integrates each path managed on this flight. */
const ASKS_A_SECOND = 8;
/** The most seconds the run on the page may start behind the newest reading of the craft. */
const STALE_MOST = 20;

type Listener = Parameters<LiveRunContext["watch"]>[1];

let stop: (() => void) | undefined;
afterEach(() => {
  stop?.();
  setLiveRun(undefined);
});

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null;

const fields = (value: unknown): Record<string, unknown> =>
  isRecord(value) ? value : {};

const tick = () => new Promise<void>((done) => setTimeout(done, 0));

it("keeps the run on the page to the newest readings while the throttle is pulsed and each path costs the game time", async () => {
  const listeners = new Map<string, Set<Listener>>();
  /* Asks the provider has yet to answer, each released by the seconds that pass in the recording. */
  const waiting: (() => void)[] = [];
  const slow: typeof keplerSource = {
    ...keplerSource,
    paths: async (asks) => {
      await new Promise<void>((answered) => waiting.push(answered));
      return keplerSource.paths(asks);
    },
  };
  /* A newer prediction withdraws the one before it, as the page's own client does. */
  let withdraw: (() => void) | undefined;
  stop = startLiveRun({
    watch: (topic, onValue) => {
      const set = listeners.get(topic) ?? new Set<Listener>();
      set.add(onValue);
      listeners.set(topic, set);
      return () => set.delete(onValue);
    },
    paths: () => slow,
    readElsewhere: () => true,
    terrain: () => ({
      label: "terrain",
      heights: async (_body, points) => points.map(() => GROUND),
    }),
    client: {
      predict: async (request) => {
        withdraw?.();
        let withdrawn = false;
        const gone = new Promise<undefined>((answer) => {
          withdraw = () => {
            withdrawn = true;
            answer(undefined);
          };
        });
        const asked = request.paths;
        const flight = predict(request.input, {
          paths: asked && {
            ...asked,
            paths: async (asks) => {
              if (withdrawn) throw new Error("withdrawn");
              return asked.paths(asks);
            },
          },
          batches: request.batches,
          maxTime: request.maxTime,
        });
        return Promise.race([flight.catch(() => undefined), gone]);
      },
    },
  });
  const say = (
    topic: string,
    payload: unknown,
    validAt: number,
    arrived: number,
  ) => {
    for (const listener of listeners.get(topic) ?? [])
      listener(payload, validAt, true, arrived);
  };

  /*
   * The two-stage craft's upper stage, with ballast and propellant added so
   * that it hovers at a sixth of its throttle and burns for about seven
   * minutes, as the craft that flew did.
   */
  const first = recorded.flight[0];
  const wire = flightWire(editorWire("editor-two-stage"), bodies, first[0], {
    node: false,
    body: "Mun",
  });
  const parts: unknown = fields(wire["vessel.parts"]).parts;
  for (const part of Array.isArray(parts) ? parts.filter(isRecord) : []) {
    if (part.name === "probeCoreOcto.v2" && typeof part.dryMass === "number")
      part.dryMass += 0.6335;
    if (part.name !== "fuelTankSmallFlat") continue;
    for (const store of Object.values(fields(part.resources))) {
      if (!isRecord(store)) continue;
      if (typeof store.amount === "number") store.amount *= 2.5272;
      if (typeof store.maxAmount === "number") store.maxAmount *= 2.5272;
    }
  }
  const [at, arrived] = first;
  say("trackingStation.bodies", bodies, at, arrived);
  say("vessel.parts", wire["vessel.parts"], at, arrived);
  say(
    "vessel.flightModel",
    { ...fields(wire["vessel.flightModel"]), atmosphere: null },
    at,
    arrived,
  );
  say("vessel.structure", wire["vessel.structure"], at, arrived);
  say(
    "vessel.identity",
    {
      ...fields(wire["vessel.identity"]),
      situation: Situation.SubOrbital,
      parentBodyIndex: 2,
    },
    at,
    arrived,
  );
  say("vessel.attitude", { heading: 90, pitch: 90, roll: 0 }, at, arrived);
  say("system.uplink.pending", { pending: [] }, at, arrived);
  say("dv.stages", [{ stage: 0, burnTime: 60 }], at, arrived);
  say("vessel.target", null, at, arrived);

  const events = [
    ...recorded.clock.map((t) => ({ kind: "clock" as const, t, row: [t, t] })),
    ...recorded.control.map((row) => ({
      kind: "control" as const,
      t: row[1],
      row,
    })),
    ...recorded.flight.map((row) => ({
      kind: "flight" as const,
      t: row[1],
      row,
    })),
  ].sort((a, b) => a.t - b.t);

  /* How far round the Mun the craft has gone, which the flight readings do not say and the orbit needs. */
  let round = 0;
  let readAt = at;
  let owed = 0;
  let clock = events[0].t;
  let pulsedSince: number | undefined;
  let stalest = 0;
  for (const { kind, t, row } of events) {
    owed += (t - clock) * ASKS_A_SECOND;
    clock = t;
    /* The page reads the run at every frame, and a run nothing reads is not flown. */
    liveRunNow();
    for (let idle = 0; idle < 3; idle++) {
      await tick();
      const answered = owed >= 1 ? waiting.shift() : undefined;
      if (!answered) continue;
      answered();
      owed -= 1;
      idle = -1;
    }
    /* Time the provider had with nothing to answer is not time it can spend later. */
    if (waiting.length === 0) owed = Math.min(owed, 1);

    if (kind === "clock")
      say(
        "time.warp",
        { warpRate: 1, warpRateIndex: 0, paused: false, warpMode: 0 },
        t,
        t,
      );
    if (kind === "control") {
      const throttle = row[2];
      if (throttle > 0) pulsedSince ??= t;
      say(
        "vessel.control",
        {
          sas: true,
          sasMode: SasMode.Retrograde,
          speedMode: SpeedDisplayMode.Orbit,
          throttle,
          flyByWire: false,
          pitch: 0,
          yaw: 0,
          roll: 0,
        },
        row[0],
        row[1],
      );
    }
    if (kind !== "flight") continue;
    const [valid, delivered, latitude, longitude] = row;
    const [altitudeAsl, altitudeAslCentreOfMass, altitudeTerrain] =
      row.slice(4);
    const [verticalSpeed, surfaceSpeed, orbitalSpeed] = row.slice(7);
    say(
      "vessel.flight",
      {
        latitude,
        longitude,
        altitudeAsl,
        altitudeAslCentreOfMass,
        altitudeTerrain,
        verticalSpeed,
        surfaceSpeed,
        orbitalSpeed,
      },
      valid,
      delivered,
    );
    const far = MUN_RADIUS + altitudeAslCentreOfMass;
    const across = Math.sqrt(
      Math.max(0, orbitalSpeed ** 2 - verticalSpeed ** 2),
    );
    round += (across / far) * (valid - readAt);
    readAt = valid;
    const [c, s] = [Math.cos(round), Math.sin(round)];
    const read = elementsFromState(
      {
        position: [far * c, far * s, 0],
        velocity: [
          verticalSpeed * c - across * s,
          verticalSpeed * s + across * c,
          0,
        ],
      },
      MUN_MU,
      valid,
    );
    const degrees = 180 / Math.PI;
    say(
      "vessel.orbit",
      {
        ...wire["vessel.orbit"],
        sma: read.sma,
        ecc: read.ecc,
        inc: read.inc * degrees,
        lan: read.lan * degrees,
        argPe: read.argPe * degrees,
        meanAnomalyAtEpoch: read.meanAnomalyAtEpoch,
        epoch: valid,
        mu: MUN_MU,
      },
      valid,
      delivered,
    );
    /* A run flown for the throttle as it first came on has had time to land. */
    if (pulsedSince === undefined || t < pulsedSince + STALE_MOST) continue;
    const run = liveRunNow();
    stalest = Math.max(
      stalest,
      valid - (run?.startUt ?? Number.NEGATIVE_INFINITY),
    );
  }
  expect(pulsedSince).toBeDefined();
  expect(stalest).toBeLessThan(STALE_MOST);
}, 300_000);
