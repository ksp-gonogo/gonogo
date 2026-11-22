import { registerStockBodies } from "@ksp-gonogo/core";
import {
  type CareerContract,
  type CareerContractParameter,
  KspParameterState,
  value,
} from "@ksp-gonogo/sitrep-sdk";
import { beforeAll, describe, expect, it } from "vitest";
import { manualStepFor, mapObjective, planObjectives } from "./objectives";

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
      kind: "wait-altitude",
      inputs: { altitude: value("m", 70_000), direction: "rising" },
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

  it("reads reaching a body as the craft entering its sphere of influence", () => {
    const mapping = mapObjective(
      objective({ parameterType: "EnterSOI", targetBody: "Mun" }),
    );
    expect(mapping?.condition).toEqual({ kind: "body", body: "Mun" });
    expect(mapping?.step).toEqual({
      kind: "wait-orbit",
      inputs: { at: "sphere change" },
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
    expect(list.map((o) => [o.key, o.objective.title, o.state])).toEqual([
      ["42:0", "Get to the Mun", "incomplete"],
      ["42:0.0", "Nested", "incomplete"],
      ["42:1", "Already done", "complete"],
    ]);
    expect(list[0]?.contract).toBe("Reach the Mun");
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
