/**
 * A craft whose experiment records data pays for sending it home by the share
 * of the link the data takes, once the flight is given the link's rate. Flown
 * by the app's prediction with the Kerbalism Uplink's own model, on the craft
 * of `craft.json` with its scanner left off the plan, its own experiments
 * replaced by one that records 0.001 MB a second in low space over Kerbin,
 * and drives of half a megabyte.
 *
 *     pnpm build
 *     GONOGO_UPLINKS=<gonogo-uplinks checkout, installed> \
 *       pnpm exec vitest run -c scripts/scanner-drain/vitest.config.ts
 */
import { readFileSync } from "node:fs";
import { predict } from "@ksp-gonogo/prediction";
import { keplerSource } from "@ksp-gonogo/prediction/testing";
import {
  PREDICTION_DATA_TO_SEND,
  value,
  wrapTopicPayload,
} from "@ksp-gonogo/sitrep-sdk";
import { beforeAll, describe, expect, it } from "vitest";
import { predictionInput } from "../../packages/core/src/planning/editorAdapter";
import { stockPowerModel } from "../../packages/core/src/planning/stockPower";
import { stockSystem } from "../../packages/prediction/src/test/system";

const SENDING_DRAW = 2.274278;
const RECORDS = 0.001;
/* A stretch of the wait in orbit, well after the craft is in low space. */
const FROM = 1_500;
const TO = 2_500;
/* Drives small enough to fill inside the stretch with no contact, in megabytes. */
const DRIVES = 0.5;

const checkout = process.env.GONOGO_UPLINKS;
const fixture = JSON.parse(
  readFileSync(new URL("./craft.json", import.meta.url), "utf8"),
);

type Prediction = NonNullable<Awaited<ReturnType<typeof predict>>>;
type Run = Prediction["runs"][number];

/** Flies the plan with the link carrying `rate` megabytes a second throughout, or with no rate given. */
let fly: (rate?: number) => Promise<Run>;

beforeAll(async () => {
  if (!checkout)
    throw new Error("GONOGO_UPLINKS must name a gonogo-uplinks checkout");
  const { buildSuppliesModel } = await import(
    /* @vite-ignore */ `${checkout}/uplinks/kerbalism/client/src/Planning/model.ts`
  );
  const pod = fixture.parts.parts[0].id;
  const profile = fixture.kerbalism.profile;
  const topics = {
    "editor.parts": fixture.parts,
    "editor.physics": fixture.physics,
    "kerbalism.profile": {
      ...profile,
      environment: { ...profile.environment, transmitScience: true },
    },
    "kerbalism.editorPlan": {
      ...fixture.kerbalism.editorPlan,
      driveFileCapacity: DRIVES,
      devices: [],
      experiments: [
        {
          partId: pod,
          ordinal: 0,
          title: "Magnetometer",
          ecRate: 0,
          state: "Running",
          actions: [],
          situations: ["InSpaceLow"],
          bodies: ["Kerbin"],
          requirements: [],
          dataSize: 20,
          fullResultSeconds: 20 / RECORDS,
          isSample: false,
          subjects: [
            {
              body: "Kerbin",
              situation: "InSpaceLow",
              biomeSplit: false,
              scienceRemaining: 10,
              scienceMax: 10,
            },
          ],
        },
      ],
    },
  };
  const craft = wrapTopicPayload("editor.craft", fixture.craft);
  const parts = wrapTopicPayload("editor.parts", fixture.parts);
  const physics = wrapTopicPayload("editor.physics", fixture.physics);
  const launch = wrapTopicPayload("editor.launch", fixture.launch);
  const supplies = buildSuppliesModel(topics);
  if (!supplies?.linked)
    throw new Error("the Kerbalism model has no variant for the link's rate");
  const models = [stockPowerModel(parts, physics, true), supplies];

  fly = async (rate) => {
    const made = predictionInput(craft, parts, physics, launch, fixture.body, [
      { id: "up", kind: "launch", inputs: { heading: value("°", 0) } },
      {
        id: "orbit",
        kind: "reach-orbit",
        inputs: { body: "Kerbin", periapsis: value("km", 100) },
      },
      {
        id: "wait",
        kind: "wait-time",
        inputs: { duration: value("s", 3_000) },
      },
    ]);
    if (typeof made === "string") throw new Error(made);
    const prediction = await predict(
      {
        ...made,
        system: stockSystem(21_000),
        models: models as never,
        ...(rate === undefined
          ? {}
          : {
              linkRate: [
                { t: 0, megabytesPerSecond: rate },
                { t: 100_000, megabytesPerSecond: rate },
              ],
            }),
      },
      { paths: keplerSource, batches: 0 },
    );
    if (!prediction) throw new Error("no prediction");
    return prediction.runs[prediction.centre];
  };
});

const sampleAt = (run: Run, t: number) => run.resources?.find((r) => r.t >= t);
const amountAt = (run: Run, resource: string, t: number) =>
  sampleAt(run, t)?.amounts[resource];
/** Electric charge drawn a second over the stretch in orbit, between the two samples that bound it. */
const drawOver = (run: Run) => {
  const from = sampleAt(run, FROM);
  const to = sampleAt(run, TO);
  if (!from || !to) return Number.NaN;
  return (
    (from.amounts.ElectricCharge.current - to.amounts.ElectricCharge.current) /
    (to.t - from.t)
  );
};

describe("an experiment's data sent home at the link's rate", () => {
  it("costs the sending draw times the share of the link the data takes", async () => {
    const fast = await fly(1);
    const slow = await fly(RECORDS * 2);
    console.info(
      `draw over the stretch: ${drawOver(fast)} EC/s on a 1 MB/s link, ${drawOver(slow)} EC/s on a ${RECORDS * 2} MB/s link`,
    );
    /* Past the plan the coast stops following where the craft is, which leaves the experiment not known there. */
    expect((fast.unknown ?? []).every((u) => u.from > TO)).toBe(true);
    /* Half the slow link against a thousandth of the fast one. */
    expect(drawOver(slow) - drawOver(fast)).toBeCloseTo(
      SENDING_DRAW * (0.5 - RECORDS),
      2,
    );
    expect(
      amountAt(fast, PREDICTION_DATA_TO_SEND, TO)?.current ?? 0,
    ).toBeLessThan(RECORDS * 2);
  });

  it("costs nothing with no contact, and the data waits on the drives until they are full", async () => {
    const fast = await fly(1);
    const none = await fly(0);
    expect(drawOver(fast) - drawOver(none)).toBeCloseTo(
      SENDING_DRAW * RECORDS,
      3,
    );
    expect(amountAt(none, PREDICTION_DATA_TO_SEND, TO)?.current).toBeCloseTo(
      DRIVES,
      3,
    );
  });

  it("is a range between no sending and the whole sending draw while the flight has no rate", async () => {
    const first = await fly();
    const charge = amountAt(first, "ElectricCharge", TO);
    const fast = amountAt(await fly(1), "ElectricCharge", TO)?.current;
    console.info(
      `charge at ${TO} s: ${charge?.low} to ${charge?.high} with no rate, ${fast} on a 1 MB/s link`,
    );
    expect(charge?.low).toBeLessThan(fast as number);
    expect(charge?.high).toBeGreaterThanOrEqual((fast as number) - 1e-6);
  });
});
