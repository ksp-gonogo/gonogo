import { CORE_UPLINK_CLIENT, registerStockBodies } from "@ksp-gonogo/core";
import {
  type CareerContract,
  type CareerContractParameter,
  KspParameterState,
  MissionObjectiveState,
  type MissionStatus,
  value,
} from "@ksp-gonogo/sitrep-sdk";
import { beforeAll, describe, expect, it } from "vitest";
import missionObjectiveMet from "./__fixtures__/mission-objective-met.json";
import { offeredObjectives } from "./editor";
import {
  manualStepFor,
  manualStepForObjective,
  mapObjective,
  planObjectives,
} from "./objectives";

beforeAll(() => registerStockBodies());

const objective = (
  over: Partial<CareerContractParameter>,
): CareerContractParameter => ({
  title: "An objective",
  state: "Incomplete",
  stateOrdinal: KspParameterState.Incomplete,
  children: [],
  ...over,
});

/** A mission status frame as the fixture carries it: an object with its objectives listed. */
function isMissionStatus(value: unknown): value is MissionStatus {
  return (
    typeof value === "object" &&
    value !== null &&
    "objectives" in value &&
    Array.isArray(value.objectives)
  );
}

describe("a contract objective mapped to a condition on the flight", () => {
  it("reads an altitude envelope as a band the craft climbs into, with a wait for its floor", () => {
    const mapping = mapObjective(
      objective({
        parameterType: "ReachAltitudeEnvelope",
        requiredMinAltitude: value("m", 70_000),
        requiredMaxAltitude: value("m", 100_000),
      }),
    );
    expect(mapping?.condition).toEqual({
      kind: "all",
      of: [
        {
          kind: "value",
          quantity: "altitude",
          op: ">=",
          value: value("m", 70_000),
        },
        {
          kind: "value",
          quantity: "altitude",
          op: "<=",
          value: value("m", 100_000),
        },
      ],
    });
    expect(mapping?.step).toEqual({
      kind: "wait",
      inputs: {
        until: "altitude",
        altitude: value("m", 70_000),
        direction: "rising",
      },
    });
  });

  it("reads the speed band of a flight envelope over the body it names", () => {
    const mapping = mapObjective(
      objective({
        parameterType: "ReachFlightEnvelope",
        targetBody: "Kerbin",
        situation: "FLYING",
        requiredMinSpeed: value("m/s", 300),
        requiredMaxSpeed: value("m/s", 900),
      }),
    );
    expect(mapping?.condition).toMatchObject({ kind: "all" });
    expect(JSON.stringify(mapping?.condition)).toContain('"surface speed"');
    expect(mapping?.step).toBeUndefined();
  });

  it("reads a speed envelope over the speed the game reads for it, not the surface speed alone", () => {
    const mapping = mapObjective(
      objective({
        parameterType: "ReachSpeedEnvelope",
        requiredMinSpeed: value("m/s", 2_000),
      }),
    );
    expect(mapping?.condition).toEqual({
      kind: "value",
      quantity: "vessel speed",
      op: ">=",
      value: value("m/s", 2_000),
    });
    expect(mapping?.step).toBeUndefined();
  });

  it("reads reaching a body as the craft entering its sphere of influence", () => {
    const mapping = mapObjective(
      objective({ parameterType: "EnterSOI", targetBody: "Mun" }),
    );
    expect(mapping?.condition).toEqual({ kind: "body", body: "Mun" });
    expect(mapping?.step).toEqual({
      kind: "wait",
      inputs: { until: "sphere change" },
    });
  });

  it("reads entering orbit as a periapsis above the air of the body, and offers an orbit step clear of it", () => {
    const mapping = mapObjective(
      objective({ parameterType: "EnterOrbit", targetBody: "Kerbin" }),
    );
    expect(mapping?.condition).toEqual({
      kind: "orbit",
      body: "Kerbin",
      above: value("m", 70_000),
    });
    expect(mapping?.step).toEqual({
      kind: "reach-orbit",
      inputs: { body: "Kerbin", periapsis: value("m", 80_000) },
    });
  });

  it("reads landing on a body as a landing there, and offers a land step", () => {
    const mapping = mapObjective(
      objective({ parameterType: "LandOnBody", targetBody: "Mun" }),
    );
    expect(mapping?.condition).toEqual({ kind: "landed", body: "Mun" });
    expect(mapping?.step).toEqual({ kind: "land", inputs: { on: "Mun" } });
  });

  it("reads a progress milestone by the game's name for it", () => {
    const space = mapObjective(
      objective({
        parameterType: "ProgressTrackingParameter",
        milestone: "REACHSPACE",
        milestoneBody: "Kerbin",
        targetAltitude: value("m", 70_000),
      }),
    );
    expect(space?.condition).toMatchObject({
      kind: "value",
      quantity: "altitude",
      direction: "rising",
      body: "Kerbin",
    });
    expect(
      mapObjective(
        objective({
          parameterType: "ProgressTrackingParameter",
          milestone: "RENDEZVOUS",
        }),
      ),
    ).toBeUndefined();
  });

  it("reads a FinePrint destination by what it asks the vessel to do there", () => {
    const flyby = mapObjective(
      objective({
        parameterType: "VesselDestinationParameter",
        targetBody: "Duna",
        reach: "Flyby",
      }),
    );
    expect(flyby?.condition).toEqual({ kind: "body", body: "Duna" });
  });

  it("maps nothing for a type it does not know, a body the dashboard does not know, or an objective with no target", () => {
    expect(mapObjective(objective({ parameterType: "CollectScience" }))).toBe(
      undefined,
    );
    expect(
      mapObjective(
        objective({ parameterType: "EnterOrbit", targetBody: "Nowhere" }),
      ),
    ).toBeUndefined();
    expect(
      mapObjective(objective({ parameterType: "ReachAltitudeEnvelope" })),
    ).toBeUndefined();
    expect(mapObjective(objective({}))).toBeUndefined();
  });
});

describe("the objectives of the active contracts", () => {
  const contract: CareerContract = {
    id: "42",
    title: "Reach the Mun",
    parameters: [
      objective({
        title: "Get to the Mun",
        parameterType: "EnterSOI",
        targetBody: "Mun",
        children: [
          objective({
            title: "Nested",
            parameterType: "LandOnBody",
            targetBody: "Mun",
          }),
        ],
      }),
      objective({
        title: "Already done",
        stateOrdinal: KspParameterState.Complete,
        parameterType: "EnterSOI",
        targetBody: "Mun",
      }),
    ],
  } as CareerContract;

  it("lists each, a nested one after its parent, each with a stable key and the state the game gives it", () => {
    const list = planObjectives([contract]);
    expect(list.map((o) => [o.key, o.title, o.state])).toEqual([
      ["42:0", "Get to the Mun", "incomplete"],
      ["42:0.0", "Nested", "incomplete"],
      ["42:1", "Already done", "complete"],
    ]);
    expect(list[0]?.group).toBe("Reach the Mun");
    expect(list[0]?.mapping?.condition).toEqual({ kind: "body", body: "Mun" });
  });

  it("gives a manual step labelled with the title for an objective it cannot predict", () => {
    expect(
      manualStepFor(objective({ title: "Collect science from space" })),
    ).toEqual({
      kind: "manual",
      inputs: { label: "Collect science from space" },
    });
  });

  it("gives none for an objective that only holds others, or has no title", () => {
    expect(
      manualStepFor(objective({ children: [objective({ title: "Inner" })] })),
    ).toBeUndefined();
    expect(manualStepFor(objective({ title: null }))).toBeUndefined();
  });
});

/* A stand-in for the mapper the Making History client contributes. */
CORE_UPLINK_CLIENT.registerContribution({
  id: "test-mission-tests",
  contributes: "flight-plan.objectives",
  compute: () => [
    {
      types: [],
      map: () => undefined,
      testKinds: ["TestVesselAltitude"],
      mapTest: (test) =>
        test.fields.altitude
          ? {
              condition: {
                kind: "value",
                quantity: "altitude",
                op: ">=",
                value: test.fields.altitude,
              },
              step: {
                kind: "wait",
                inputs: {
                  until: "altitude",
                  altitude: 5000,
                  direction: "rising",
                },
              },
            }
          : undefined,
    },
  ],
});

const MISSION: MissionStatus = {
  name: "Dawn of the Space Age",
  objectives: [
    {
      id: "k7",
      title: "K-7 Reach Altitude 5000",
      state: MissionObjectiveState.Pending,
      test: {
        kind: "TestVesselAltitude",
        fields: {
          altitude: value("m", 5000),
          operator: "greater",
          radar: false,
        },
      },
    },
    {
      id: "wp",
      title: "Waypoint 1",
      state: MissionObjectiveState.Active,
      test: { kind: "TestFlyThrough", fields: {} },
    },
    { id: "up", title: "Lift off", state: MissionObjectiveState.Reached },
    { id: "lost", title: "Touchdown", state: MissionObjectiveState.Failed },
    { id: "unread", title: "Unread", state: null },
  ],
};

describe("the objectives of the running mission", () => {
  const contracts: CareerContract[] = [
    {
      id: "7",
      title: "Reach the Mun",
      parameters: [objective({ title: "Orbit", parameterType: "EnterOrbit" })],
    } as CareerContract,
  ];

  it("follow the contract rows, keyed by node, in the order the mission flows", () => {
    const list = planObjectives(contracts, MISSION);
    expect(list.map((o) => o.key)).toEqual([
      "7:0",
      "mh:k7",
      "mh:wp",
      "mh:up",
      "mh:lost",
      "mh:unread",
    ]);
    expect(list[1]?.group).toBe("Dawn of the Space Age");
    expect(list[1]?.source).toMatchObject({ kind: "mission", node: "k7" });
  });

  it("read Pending and a withheld state as incomplete, Active and Reached as complete, and Failed as failed", () => {
    const list = planObjectives(undefined, MISSION);
    expect(list.map((o) => o.state)).toEqual([
      "incomplete",
      "complete",
      "complete",
      "failed",
      "incomplete",
    ]);
  });

  it("read an objective as complete from the moment the game met its test, not when the mission ends", () => {
    const frames = missionObjectiveMet.frames.map((frame) => {
      const payload: unknown = frame.payload;
      if (!isMissionStatus(payload)) throw new Error("not a mission status");
      return { validAt: frame.validAt, payload };
    });
    const met = frames[0];
    const ended = frames[1];
    expect(met?.validAt).toBeCloseTo(13.5);
    expect(
      planObjectives(undefined, met?.payload).map((o) => [o.state, o.mark]),
    ).toEqual([
      ["complete", "reached"],
      ["incomplete", "pending"],
      ["incomplete", "pending"],
      ["incomplete", "pending"],
    ]);
    expect(
      planObjectives(undefined, ended?.payload).map((o) => [o.state, o.mark]),
    ).toEqual([
      ["complete", "reached"],
      ["complete", "reached"],
      ["failed", "failed"],
      ["failed", "failed"],
    ]);
  });

  it("map a test the mapper answers for, and leave a kind it does not, or no test, unmapped", () => {
    const list = planObjectives(undefined, MISSION);
    expect(list[0]?.mapping?.step?.kind).toBe("wait");
    expect(list[1]?.mapping).toBeUndefined();
    expect(list[2]?.mapping).toBeUndefined();
  });

  it("have no mapping for a test whose fields are null, never a zero altitude", () => {
    const list = planObjectives(undefined, {
      objectives: [
        {
          id: "n",
          title: "No altitude",
          state: MissionObjectiveState.Pending,
          test: { kind: "TestVesselAltitude", fields: { altitude: null } },
        },
      ],
    });
    expect(list[0]?.mapping).toBeUndefined();
  });

  it("offer an unmapped one as a manual step labelled with its title, after the contract objectives", () => {
    const offered = offeredObjectives(planObjectives(contracts, MISSION), []);
    expect(offered.map((o) => [o.objective.key, o.manual])).toEqual([
      ["7:0", true],
      ["mh:k7", false],
      ["mh:unread", true],
    ]);
    expect(
      manualStepForObjective(planObjectives(undefined, MISSION)[1] as never),
    ).toEqual({ kind: "manual", inputs: { label: "Waypoint 1" } });
  });

  it("are none without a mission", () => {
    expect(planObjectives(undefined, null)).toEqual([]);
    expect(planObjectives(undefined, { objectives: [] })).toEqual([]);
  });

  it("offer one that maps to a condition and no step as a manual step, keeping the condition as its check", () => {
    const list = planObjectives(
      [
        {
          id: "9",
          title: "Speed run",
          parameters: [
            objective({
              title: "Reach 2000 m/s",
              parameterType: "ReachSpeedEnvelope",
              requiredMinSpeed: value("m/s", 2_000),
            }),
          ],
        } as CareerContract,
      ],
      null,
    );
    const offered = offeredObjectives(list, []);
    expect(
      offered.map((o) => [o.objective.key, o.manual, o.step.kind]),
    ).toEqual([["9:0", true, "manual"]]);
    expect(offered[0]?.objective.mapping?.condition.kind).toBe("value");
  });

  it("take the state heard from a vessel ahead of home over the one home has, by the widget's path", () => {
    const nested = {
      id: "8",
      title: "Chain",
      parameters: [
        objective({
          title: "Parent",
          parameterType: "CollectScience",
          children: [
            objective({ title: "Child", parameterType: "CollectScience" }),
          ],
        }),
      ],
    } as CareerContract;
    const asked: string[] = [];
    const list = planObjectives([nested], null, (id, path) => {
      asked.push(`${id}|${path}`);
      return path === "0/0" ? { state: "reached" } : undefined;
    });
    expect(asked).toEqual(["8|0", "8|0/0"]);
    expect(list.map((o) => [o.key, o.state])).toEqual([
      ["8:0", "incomplete"],
      ["8:0.0", "complete"],
    ]);
  });

  it("carry the widget's mark: Active as reached, and a contract by its state or the one heard ahead", () => {
    const list = planObjectives(
      [
        {
          id: "5",
          title: "Marks",
          parameters: [
            objective({ title: "A", parameterType: "CollectScience" }),
            objective({
              title: "B",
              parameterType: "CollectScience",
              state: "Complete",
              stateOrdinal: KspParameterState.Complete,
            }),
            objective({ title: "C", parameterType: "CollectScience" }),
          ],
        } as CareerContract,
      ],
      MISSION,
      (_id, path) => (path === "2" ? { state: "failed" } : undefined),
    );
    expect(list.map((o) => o.mark)).toEqual([
      "pending",
      "reached",
      "failed",
      "pending",
      "reached",
      "reached",
      "failed",
      "pending",
    ]);
  });

  it("fail an objective the mission finished without reaching, and keep one it reached", () => {
    const list = planObjectives(undefined, {
      finished: true,
      succeeded: true,
      objectives: [
        { id: "a", title: "Reached", state: MissionObjectiveState.Reached },
        { id: "b", title: "Skipped", state: MissionObjectiveState.Pending },
      ],
    });
    expect(list.map((o) => [o.state, o.mark])).toEqual([
      ["complete", "reached"],
      ["failed", "failed"],
    ]);
  });
});
