// @vitest-environment node

import { readFileSync } from "node:fs";
import {
  type PredictionInput,
  simulate,
  stockAero,
} from "@ksp-gonogo/prediction";
import {
  type EditorParts,
  type EditorPhysics,
  wrapTopicPayload,
} from "@ksp-gonogo/sitrep-sdk";
import { describe, expect, it } from "vitest";
import { type Hop, hopPilot } from "../../../prediction/src/test/hopPilot";
import { craftParts } from "./editorAdapter";
import { editorWire } from "./editorFixture";

type Triple = readonly [number, number, number];
type Craft = Omit<PredictionInput, "plan">;
type Engine = NonNullable<Craft["craft"]["parts"][number]["engine"]>;

const fixture = (name: string) =>
  JSON.parse(
    readFileSync(
      new URL(`../../../prediction/src/__fixtures__/${name}`, import.meta.url),
      "utf8",
    ),
  );

const hopCraft: Craft = fixture("parachute-hop.input.json");
const hops: (Hop & { launch: Craft["launch"] })[] = fixture(
  "parachute-hop.flights.json",
).hops;

/** The hop craft's gimbal range, in degrees. */
const FULL_SWING = 3;

const xyz = ([x, y, z]: Triple) => ({ x, y, z });

/** `v` turned `degrees` about the part's x axis, round `pivot`. */
const swung = (v: Triple, degrees: number, pivot: Triple = [0, 0, 0]) => {
  const a = (degrees * Math.PI) / 180;
  const [x, y, z] = [v[0], v[1] - pivot[1], v[2] - pivot[2]];
  return {
    x,
    y: pivot[1] + y * Math.cos(a) - z * Math.sin(a),
    z: pivot[2] + y * Math.sin(a) + z * Math.cos(a),
  };
};

/** What the game reports of a gimbal set as `set`, on one that turns `FULL_SWING` degrees each way about either axis and answers at once. */
const gimbalAs = (set: Record<string, unknown>) => ({
  gimbalAxisX: xyz([1, 0, 0]),
  gimbalAxisY: xyz([0, 0, 1]),
  gimbalRangeXPositive: FULL_SWING,
  gimbalRangeXNegative: FULL_SWING,
  gimbalRangeYPositive: FULL_SWING,
  gimbalRangeYNegative: FULL_SWING,
  gimbalLimiter: 100,
  gimbalLock: false,
  gimbalResponseSpeed: null,
  ...set,
});

/** The engine as the game reports it with its nozzle `degrees` off centre and `set` in its figures, read as the flight model reads it. */
function engineRead(
  engine: Engine,
  degrees: number,
  set: Record<string, unknown> = {},
): Engine {
  const { parts, physics } = editorWire("editor-scripted-launch");
  const row = parts.parts[0];
  const figures = physics.parts.find((p) => p.id === row.id);
  const pivot = engine.gimbalPosition;
  if (!figures || !pivot) throw new Error("no part to carry the engine");
  const keys = engine.isp.map((k) => ({
    time: k.x,
    value: k.y,
    inTangent: k.in ?? 0,
    outTangent: k.out ?? 0,
  }));
  const read = craftParts(
    wrapTopicPayload<EditorParts>("editor.parts", { ...parts, parts: [row] })
      .parts,
    wrapTopicPayload<EditorPhysics>("editor.physics", {
      ...physics,
      parts: [
        {
          ...figures,
          engines: [
            {
              maxThrust: engine.maxThrust,
              thrustPercentage: 100 * engine.thrustLimiter,
              throttleLocked: engine.throttleLocked,
              propellants: [...engine.propellants],
              ispCurve: keys,
              gimbalRange: engine.gimbalRange,
              gimbalPosition: xyz(pivot),
              thrustPosition: swung(engine.thrustPosition, degrees, pivot),
              thrustDirection: swung(engine.thrustDirection, degrees),
              restThrustPosition: xyz(engine.thrustPosition),
              restThrustDirection: xyz(engine.thrustDirection),
              atmCurve: [],
              velCurve: [],
              accelerationSpeed: null,
              decelerationSpeed: null,
              ...set,
            },
          ],
        },
      ],
    }).parts,
  );
  const got = typeof read === "string" ? undefined : read[0].engine;
  if (!got) throw new Error("the engine was not read");
  return got;
}

/** Where the craft comes down on `hop` with its nozzle read `degrees` off centre and `set` in its engine's figures. */
async function landing(
  hop: (typeof hops)[number],
  degrees: number,
  set?: Record<string, unknown>,
) {
  const run = await simulate(
    {
      ...hopCraft,
      launch: { ...hopCraft.launch, ...hop.launch },
      craft: {
        ...hopCraft.craft,
        parts: hopCraft.craft.parts.map((p) =>
          p.engine ? { ...p, engine: engineRead(p.engine, degrees, set) } : p,
        ),
      },
      plan: { steps: [] },
    },
    { aero: stockAero, pilot: hopPilot(hop) },
  );
  if (run.outcome.kind !== "impact") throw new Error("it never came down");
  return run.outcome;
}

/** Metres between two nearby places on Kerbin, close to its equator. */
const metresApart = (
  a: { latitude: number; longitude: number },
  b: { latitude: number; longitude: number },
) =>
  (Math.hypot(a.latitude - b.latitude, a.longitude - b.longitude) *
    Math.PI *
    600_000) /
  180;

/*
 * A run steers the gimbal itself, from the centre, so where the controls had
 * the nozzle when the craft was read is no part of where the craft goes.
 */
describe("a craft read while its engine is steering", () => {
  it.each(
    hops.flatMap((hop) =>
      [FULL_SWING, -FULL_SWING].map(
        (swing) => [hop.heading, swing, hop] as const,
      ),
    ),
  )("comes down within 1 m of where it does read with the nozzle centred, on heading %i swung %i degrees", async (_, swing, hop) => {
    expect(
      metresApart(await landing(hop, swing), await landing(hop, 0)),
    ).toBeLessThan(1);
  });
});

describe("a gimbal the player has locked or limited", () => {
  const each = hops.map((hop) => [hop.heading, hop] as const);

  it.each(
    each,
  )("flies as an engine with no gimbal when it is locked, on heading %i", async (_, hop) => {
    expect(
      metresApart(
        await landing(hop, 0, gimbalAs({ gimbalLock: true })),
        await landing(hop, 0, { gimbalRange: 0 }),
      ),
    ).toBeLessThan(1);
  });

  it.each(
    each,
  )("flies as an engine of half the range at a limiter of 50, on heading %i", async (_, hop) => {
    expect(
      metresApart(
        await landing(hop, 0, gimbalAs({ gimbalLimiter: 50 })),
        await landing(hop, 0, { gimbalRange: FULL_SWING / 2 }),
      ),
    ).toBeLessThan(25);
  });

  it.each(
    each,
  )("flies on its whole range at a full limiter, on heading %i", async (_, hop) => {
    expect(
      metresApart(await landing(hop, 0, gimbalAs({})), await landing(hop, 0)),
    ).toBeLessThan(25);
  });
});
