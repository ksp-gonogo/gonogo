// @vitest-environment node
import { setFlagsFromString } from "node:v8";
import { runInNewContext } from "node:vm";
import { predict } from "@ksp-gonogo/prediction";
import { keplerSource } from "@ksp-gonogo/prediction/testing";
import { Quality } from "@ksp-gonogo/sitrep-sdk";
import type { SpanAsk } from "@ksp-gonogo/sitrep-sdk/spine";
import { makeMeta } from "@ksp-gonogo/sitrep-sdk/testing";
import { expect, it } from "vitest";
import { editorWire } from "../planning/editorFixture";
import { flightWire } from "../planning/flightFixture";
import { watchModels } from "../planning/planningRun";
import { heldBodyPlaces, SPAN_PLACES_AT_LEAST } from "./bodyPlaces";
import { kerbolBodies } from "./recording";
import { spanFlyerOf } from "./spanFlyer";

const UT = 50_000;
const SPANS = 20;
const PARTS = 200;

setFlagsFromString("--expose-gc");
const gc: () => void = runInNewContext("gc");

type PartsPayload = { parts: Record<string, unknown>[] };

function hasParts(payload: unknown): payload is PartsPayload {
  return typeof payload === "object" && payload !== null && "parts" in payload;
}

async function collect() {
  for (let i = 0; i < 4; i++) {
    await new Promise((done) => setTimeout(done, 0));
    gc();
  }
}

/** The fixture craft with its parts repeated, each copy under ids of its own, until there are about `PARTS` of them. */
function bigCraft() {
  const wire = flightWire(
    editorWire("editor-two-stage"),
    kerbolBodies() as never,
    UT,
    { node: false },
  );
  const grow = (payload: unknown) => {
    if (!hasParts(payload)) throw new Error("the fixture craft has no parts");
    const { parts, ...rest } = payload;
    const copies = Math.ceil(PARTS / parts.length);
    return {
      ...rest,
      parts: Array.from({ length: copies }, (_, n) =>
        parts.map((part) => {
          if (n === 0) return part;
          const again = { ...part };
          for (const name of ["id", "parentId"])
            if (typeof again[name] === "string")
              again[name] = `${again[name]}-${n}`;
          return again;
        }),
      ).flat(),
    };
  };
  return {
    ...wire,
    "vessel.parts": grow(wire["vessel.parts"]),
    "vessel.flightModel": grow(wire["vessel.flightModel"]),
  };
}

it("holds nothing of what a span was flown from once its run has landed", async () => {
  const wire = bigCraft();
  const heard: Record<string, unknown> = {
    "trackingStation.bodies": kerbolBodies(),
    "vessel.parts": wire["vessel.parts"],
    "vessel.flightModel": wire["vessel.flightModel"],
    "vessel.structure": wire["vessel.structure"],
    "vessel.identity": wire["vessel.identity"],
    "vessel.control": {
      sas: false,
      throttle: 0,
      flyByWire: false,
      pitch: 0,
      yaw: 0,
      roll: 0,
    },
    "vessel.attitude": { heading: 90, pitch: 0, roll: 0 },
    "system.uplink.pending": { pending: [] },
    "vessel.orbit": wire["vessel.orbit"],
  };
  const ask: SpanAsk = {
    fromUt: UT,
    toUt: UT + 1000,
    readings: Object.fromEntries(
      Object.entries(heard).map(([topic, payload]) => [
        topic,
        {
          validAt: UT,
          payload,
          meta: makeMeta({
            validAt: UT,
            deliveredAt: UT,
            source: "vessel:fixture",
            quality: Quality.OnRails,
          }),
          epoch: 0,
        },
      ]),
    ),
  };
  const models = watchModels(
    () => () => {},
    [],
    () => {},
  );
  models.start();
  const sent: WeakRef<object>[] = [];
  const answered: WeakRef<object>[] = [];
  const fly = spanFlyerOf({
    client: {
      /* Cloned each way, as posting to and from the prediction worker does. */
      predict: async (request) => {
        sent.push(new WeakRef(request.input.craft));
        const answer = structuredClone(
          await predict(structuredClone(request.input), {
            paths: request.paths,
            batches: request.batches,
            maxTime: request.maxTime,
            coastTurn: request.coastTurn,
          }),
        );
        for (const run of Object.values(answer?.runs ?? {}))
          answered.push(new WeakRef(run.samples));
        return answer;
      },
    },
    paths: () => keplerSource,
    models: () => models.build(),
    aeroOf: (aerodynamics) => models.aero(aerodynamics, undefined),
    bodyPlaces: heldBodyPlaces(SPAN_PLACES_AT_LEAST),
    stopped: () => false,
  });

  /* The first flight loads what every later one shares. */
  await fly(ask);
  await collect();
  sent.length = 0;
  answered.length = 0;
  const held = [];
  for (let i = 0; i < SPANS; i++) held.push(await fly(ask));
  await collect();
  models.stop();

  expect(held.every((run) => run && run.notKnown === undefined)).toBe(true);
  expect(held[0]?.stateAt(UT + 500)).toBeDefined();
  expect(sent).toHaveLength(SPANS);
  expect(sent.filter((craft) => craft.deref())).toHaveLength(0);
  expect(answered.filter((samples) => samples.deref())).toHaveLength(0);
}, 60_000);
