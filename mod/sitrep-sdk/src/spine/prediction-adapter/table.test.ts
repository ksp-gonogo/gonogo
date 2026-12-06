import { afterEach, describe, expect, it } from "vitest";
import { GENERATED_RECKONABLE_FIELDS } from "../../__generated__/reckonability";
import {
  clearPredictionModels,
  registerPredictionModel,
} from "../../api/prediction-models";
import { reckonableValuesOf } from "../../reckonability";
import type { TopicId } from "../../topics";
import type { RunInstant } from "./instant";
import {
  isPredictedTopic,
  PREDICTED_TOPICS,
  PREDICTION_FIELDS,
  type PredictionFieldRow,
} from "./table";
import { everyPredictedField, readingFields, wireFields } from "./values";

/**
 * Values the contract marks as carried forward by the live run that the table
 * has no row for, each with what answers it instead.
 */
const ANSWERED_ELSEWHERE: Readonly<Record<string, string>> = {};

afterEach(clearPredictionModels);

describe("the prediction field table", () => {
  it("gives every field of every Topic it lists a column or a reason", () => {
    for (const topic of PREDICTED_TOPICS)
      for (const [field, row] of Object.entries<PredictionFieldRow>(
        PREDICTION_FIELDS[topic],
      )) {
        const said = "column" in row ? row.column : row.notPredicted;
        expect(said, `${topic} ${field}`).toMatch(/\S/);
      }
  });

  it("has a row for every value the contract says the live run carries forward", () => {
    const missing: string[] = [];
    let seen = 0;
    for (const topic of Object.keys(GENERATED_RECKONABLE_FIELDS) as TopicId[])
      for (const value of reckonableValuesOf(topic)) {
        if (value.basis !== "live-run") continue;
        seen += 1;
        const row: PredictionFieldRow | undefined = isPredictedTopic(topic)
          ? (
              PREDICTION_FIELDS[topic] as Readonly<
                Record<string, PredictionFieldRow>
              >
            )[value.field]
          : undefined;
        const key = `${topic} ${value.field}`;
        if (row && "column" in row) continue;
        if (ANSWERED_ELSEWHERE[key] === undefined) missing.push(key);
      }
    /* A count of none would mean the contract's marks were not read, and an empty list would then say nothing. */
    expect(seen).toBeGreaterThan(10);
    expect(missing).toEqual([]);
  });

  it("refuses a prediction model that publishes a field the table already answers", () => {
    expect(() =>
      registerPredictionModel({
        id: "test.second",
        deps: [],
        build: () => null,
        publishes: [
          {
            topic: "vessel.flight",
            field: "altitudeAsl",
            store: "height",
            unit: "m",
          },
        ],
      }),
    ).toThrow(
      /vessel\.flight altitudeAsl, which the prediction answers itself/,
    );
  });

  it("refuses a second prediction model that publishes a field another already does", () => {
    const publishes = [
      {
        topic: "science.lab" as const,
        field: "storedScience",
        entryKey: "partId",
        store: "science",
        unit: "science",
      },
    ];
    registerPredictionModel({
      id: "test.a",
      deps: [],
      build: () => null,
      publishes,
    });
    expect(() =>
      registerPredictionModel({
        id: "test.b",
        deps: [],
        build: () => null,
        publishes,
      }),
    ).toThrow(/"test\.a" already does/);
  });
});

describe("a run's instant as Topic fields", () => {
  const instant: RunInstant = {
    ut: 100,
    referenceBodyIndex: 1,
    altitudeAsl: 70_000,
    orbitalSpeed: 2_200,
    sma: 700_000,
    timeToAp: null,
    position: [1, 2, 3],
    resources: { LiquidFuel: { current: 4, max: 9, active: true } },
    dvStages: [{ stage: 2, dvVac: 900, startMass: 5 }],
  };

  it("writes the wire's plain figures, and no field the instant holds no column for", () => {
    expect(wireFields("vessel.flight", instant)).toEqual({
      altitudeAsl: 70_000,
      orbitalSpeed: 2_200,
    });
    expect(wireFields("vessel.orbit", instant)).toEqual({
      referenceBodyIndex: 1,
      sma: 700_000,
      epoch: 100,
      timeToAp: null,
    });
    expect(wireFields("vessel.orbit.truth", instant)).toEqual({
      position: { x: 1, y: 2, z: 3 },
    });
    expect(wireFields("dv.stages", instant)).toEqual([
      { stage: 2, dvVac: 900, startMass: 5 },
    ]);
  });

  it("writes a reading's figures as values in the unit each row names", () => {
    const flight = readingFields("vessel.flight", instant) as Record<
      string,
      { magnitude: number; unit: string }
    >;
    expect(flight.altitudeAsl.magnitude).toBe(70_000);
    expect(flight.altitudeAsl.unit).toBe("m");
    const orbit = readingFields("vessel.orbit", instant) as Record<
      string,
      unknown
    >;
    expect(orbit.referenceBodyIndex).toBe(1);
    expect(orbit.timeToAp).toBeNull();
    const held = readingFields("vessel.resources", instant) as {
      resources: Record<string, { current: { magnitude: number } }>;
    };
    expect(held.resources.LiquidFuel.current.magnitude).toBe(4);
  });

  it("names a unit for every field the contract carries as a value with one", () => {
    const bare = everyPredictedField()
      .filter(({ row }) => row.unit === undefined)
      .map(({ topic, field }) => `${topic} ${field}`);
    expect(bare.sort()).toEqual([
      "comms.delay source",
      "dv.stages resources",
      "dv.stages stage",
      "vessel.control actionGroups",
      "vessel.identity parentBodyIndex",
      "vessel.identity situation",
      "vessel.orbit referenceBodyIndex",
      "vessel.parts parts",
      "vessel.resources resources",
      "vessel.structure currentStage",
    ]);
  });
});
