import { setOrbitsBy } from "@ksp-gonogo/sitrep-sdk";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { PredictionClient, PredictionRequest } from "./client";
import {
  keyOf,
  MOST_PREDICTIONS_KEPT,
  MOST_WEIGHT_KEPT,
  predictedOnce,
  weightOf,
} from "./predictedOnce";
import { twoStageCraft } from "./test/fixtures";
import { stockSystem } from "./test/system";
import type { Prediction } from "./types";

const answer = (refused?: string, planned = 1): Prediction => ({
  runs: [
    {
      run: 0,
      weight: 0,
      draws: {},
      track: [],
      samples: [],
      stages: [],
      apex: { t: 20, altitude: 9_000 },
      outcome: { kind: "impact", t: 60, latitude: 0, longitude: 0, speed: 9 },
      steps: [],
      events: [],
      maxAngleOfAttack: 0,
      ...(refused !== undefined ? { refused } : {}),
    },
  ],
  centre: 0,
  planned,
  aeroModel: "stock",
  pilot: "core",
  feasibility: [],
  gaps: [],
});

function fake(made: () => Prediction = () => answer()) {
  const predict = vi.fn(async (_r: PredictionRequest) => made());
  const full = vi.fn(async (_run: number) => undefined);
  const client: PredictionClient = {
    predict: predict as PredictionClient["predict"],
    full,
    balance: async () => undefined,
    cancel: () => undefined,
    dispose: () => undefined,
  };
  return { client, predict, full };
}

const ask = (batches = 12): PredictionRequest => ({
  input: { ...twoStageCraft(), plan: { steps: [] } },
  batches,
});

describe("a prediction client that keeps what it answered", () => {
  afterEach(() => setOrbitsBy(undefined));

  it("flies again a request whose pilot settings or elected provider changed, and answers one changed back from what was kept", async () => {
    const { client, predict } = fake();
    const once = predictedOnce(client);
    const withSettings = (pilotSettings: unknown): PredictionRequest => ({
      ...ask(),
      pilot: { url: "pilot.js", export: "pilot" },
      pilotSettings,
    });
    await once.predict(withSettings({ script: "a" }));
    await once.predict(withSettings({ script: "b" }));
    expect(predict).toHaveBeenCalledTimes(2);
    await once.predict(withSettings({ script: "a" }));
    expect(predict).toHaveBeenCalledTimes(2);
    setOrbitsBy("Other provider");
    await once.predict(withSettings({ script: "a" }));
    expect(predict).toHaveBeenCalledTimes(3);
  });

  it("answers a request it answered whole with the same prediction, without flying it again", async () => {
    const { client, predict } = fake();
    const once = predictedOnce(client);
    const first = await once.predict(ask());
    const onPartial = vi.fn();
    const again = await once.predict({ ...ask(), onPartial });
    expect(predict).toHaveBeenCalledTimes(1);
    expect(again).toBe(first);
    expect(onPartial).toHaveBeenCalledWith(first);
  });

  it("flies a request that differs in anything it asks", async () => {
    const { client, predict } = fake();
    const once = predictedOnce(client);
    await once.predict(ask(90));
    await once.predict(ask(91));
    await once.predict({ ...ask(90), paths: { paths: async () => [] } });
    expect(predict).toHaveBeenCalledTimes(3);
  });

  it("keeps no prediction cut short, with a run refused, or asked of the game through a relay", async () => {
    for (const [made, extra] of [
      [() => answer(undefined, 97), {}],
      [() => answer("The provider refused the path"), {}],
      [() => answer(), { relay: async () => undefined }],
    ] as const) {
      const { client, predict } = fake(made);
      const once = predictedOnce(client);
      await once.predict({ ...ask(), ...extra });
      await once.predict({ ...ask(), ...extra });
      expect(predict).toHaveBeenCalledTimes(2);
    }
  });

  it("lets the oldest go past the most it keeps", async () => {
    const { client, predict } = fake();
    const once = predictedOnce(client);
    for (let i = 0; i <= MOST_PREDICTIONS_KEPT; i += 1)
      await once.predict(ask(i));
    await once.predict(ask(0));
    expect(predict).toHaveBeenCalledTimes(MOST_PREDICTIONS_KEPT + 2);
  });

  it("keeps fewer predictions of a long flight, by what they weigh together, and always the newest", async () => {
    /* A long flight: a run of many samples, and the frames a screen is sent. */
    const long = (): Prediction => {
      const made = answer();
      const sample = made.runs[0].apex;
      return {
        ...made,
        runs: [
          {
            ...made.runs[0],
            track: Array.from({ length: 400_000 }, () => ({ ...sample })),
            frames: Array.from({ length: 20_000 }, () => "x".repeat(1_000)),
          } as never,
        ],
      };
    };
    const each = weightOf(long());
    expect(each).toBeGreaterThan(30_000_000);
    expect(each).toBeLessThan(MOST_WEIGHT_KEPT);
    const fits = Math.floor(MOST_WEIGHT_KEPT / each);
    expect(fits).toBeLessThan(MOST_PREDICTIONS_KEPT);

    const { client, predict } = fake(long);
    const once = predictedOnce(client);
    for (let i = 0; i < MOST_PREDICTIONS_KEPT; i += 1)
      await once.predict(ask(i));
    expect(predict).toHaveBeenCalledTimes(MOST_PREDICTIONS_KEPT);
    /* The newest that fit are answered from what was kept, and the one before them is flown again. */
    for (
      let i = MOST_PREDICTIONS_KEPT - fits;
      i < MOST_PREDICTIONS_KEPT;
      i += 1
    )
      await once.predict(ask(i));
    expect(predict).toHaveBeenCalledTimes(MOST_PREDICTIONS_KEPT);
    await once.predict(ask(MOST_PREDICTIONS_KEPT - fits - 1));
    expect(predict).toHaveBeenCalledTimes(MOST_PREDICTIONS_KEPT + 1);
  });

  it("keeps the newest prediction even when it alone weighs more than all that may be kept", async () => {
    const heavy = (): Prediction => ({
      ...answer(),
      gaps: ["x".repeat(MOST_WEIGHT_KEPT + 1)] as never,
    });
    const { client, predict } = fake(heavy);
    const once = predictedOnce(client);
    await once.predict(ask(1));
    await once.predict(ask(1));
    expect(predict).toHaveBeenCalledTimes(1);
    await once.predict(ask(2));
    await once.predict(ask(1));
    expect(predict).toHaveBeenCalledTimes(3);
  });

  it("has the client fly a kept request again before it flies one of its runs in full", async () => {
    const { client, predict, full } = fake();
    const once = predictedOnce(client);
    await once.predict(ask(90));
    await once.predict(ask(91));
    await once.predict(ask(90));
    expect(predict).toHaveBeenCalledTimes(2);
    await once.full(3);
    expect(predict).toHaveBeenCalledTimes(3);
    expect(predict.mock.calls[2][0].batches).toBe(90);
    expect(full).toHaveBeenCalledWith(3);
  });

  it("keys a byte array by its length and a digest, and still flies a request whose bytes differ", async () => {
    const { client, predict } = fake();
    const once = predictedOnce(client);
    const pixels = (fill: number) => new Uint8Array(4_000_000).fill(fill);
    const withMap = (fill: number): PredictionRequest => ({
      ...ask(),
      input: {
        ...ask().input,
        biomeMaps: {
          Kerbin: {
            width: 2000,
            height: 1000,
            bytesPerPixel: 2,
            exactSearch: false,
            nonExactThreshold: -1,
            neighborColorThresh: 0,
            attributes: [],
            palette: new Uint8Array(4),
            pixels: pixels(fill),
          },
        },
      },
    });
    const sized = (r: PredictionRequest) => keyOf(r)?.key.length ?? 0;
    expect(sized(withMap(1)) - sized(ask())).toBeLessThan(1_000);
    await once.predict(withMap(1));
    await once.predict(withMap(1));
    expect(predict).toHaveBeenCalledTimes(1);
    await once.predict(withMap(2));
    expect(predict).toHaveBeenCalledTimes(2);
  });

  it("flies again when any one input family changes, and answers the same inputs from what was kept", async () => {
    const base = (): PredictionRequest => ({
      ...ask(),
      pilot: { url: "pilot.js", export: "pilot" },
      pilotSettings: { script: "a" },
      relay: async () => undefined,
      relayKey: "boot-a",
      waitEnds: [{ id: "w", url: "w.js", export: "w" }] as never,
      flightSources: [{ id: "f", url: "f.js", export: "f" }] as never,
      aero: { kind: "stock" } as never,
    });
    const changes: Record<string, (r: PredictionRequest) => PredictionRequest> =
      {
        craft: (r) => ({
          ...r,
          input: { ...r.input, plan: { steps: [{ kind: "wait" }] } } as never,
        }),
        pilot: (r) => ({ ...r, pilot: { url: "other.js", export: "pilot" } }),
        "pilot settings": (r) => ({ ...r, pilotSettings: { script: "b" } }),
        "relay answers": (r) => ({ ...r, relayKey: "boot-b" }),
        "wait-end rules": (r) => ({ ...r, waitEnds: [] }),
        "flight sources": (r) => ({ ...r, flightSources: [] }),
        aero: (r) => ({ ...r, aero: { kind: "other" } as never }),
        "runs asked": (r) => ({ ...r, batches: 3 }),
      };
    for (const [family, change] of Object.entries(changes)) {
      const { client, predict } = fake();
      const once = predictedOnce(client);
      await once.predict(base());
      await once.predict(base());
      expect(predict, `${family}: same inputs`).toHaveBeenCalledTimes(1);
      await once.predict(change(base()));
      expect(predict, `${family}: changed`).toHaveBeenCalledTimes(2);
    }
  });
});

describe("the key of a request that flies among the provider's places of the bodies", () => {
  const system = stockSystem(77_560);
  const among = (
    ephemeris: NonNullable<typeof system.ephemeris>,
    batches = 12,
  ): PredictionRequest => ({
    input: {
      ...twoStageCraft(),
      plan: { steps: [] },
      system: { ...system, ephemeris: { ...ephemeris } },
    },
    batches,
  });
  const places = system.ephemeris;
  if (!places) throw new Error("the stock system has no places");

  it("writes the places once for as long as the same answer is flown among", () => {
    keyOf(among(places));
    let quickest = Number.POSITIVE_INFINITY;
    for (let i = 0; i < 3; i++) {
      const before = performance.now();
      keyOf(among(places, i));
      quickest = Math.min(quickest, performance.now() - before);
    }
    expect(quickest).toBeLessThan(15);
  });

  it("flies again among places that differ in one number, and answers equal places from what was kept", async () => {
    const { client, predict } = fake();
    const once = predictedOnce(client);
    await once.predict(among(places));
    await once.predict(among(places));
    expect(predict).toHaveBeenCalledTimes(1);

    const copied = structuredClone(places);
    await once.predict(among(copied));
    expect(predict).toHaveBeenCalledTimes(1);

    const [name] = Object.keys(copied.bodies);
    const moved = {
      ...copied,
      bodies: {
        ...copied.bodies,
        [name]: copied.bodies[name].map((state, i) =>
          i === 3 ? { ...state, ut: state.ut + 1 } : state,
        ),
      },
    };
    await once.predict(among(moved));
    expect(predict).toHaveBeenCalledTimes(2);
  });
});
