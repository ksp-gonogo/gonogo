import {
  type MissionObjectiveTest,
  registerStockBodies,
  value,
} from "@ksp-gonogo/sitrep-sdk";
import { beforeAll, describe, expect, it } from "vitest";
import { MISSION_TESTS, PREDICTED_TEST_KINDS } from "./index";

beforeAll(() => registerStockBodies());

const test = (
  kind: string,
  fields: MissionObjectiveTest["fields"],
): MissionObjectiveTest => ({ kind, fields });

describe("the mission test mapper", () => {
  it("answers for the four kinds the plan can predict and no contract type", () => {
    expect(MISSION_TESTS.testKinds).toEqual(PREDICTED_TEST_KINDS);
    expect(MISSION_TESTS.types).toEqual([]);
  });

  it("maps an altitude to reach to an altitude condition and a rising wait", () => {
    const mapped = MISSION_TESTS.mapTest?.(
      test("TestVesselAltitude", {
        altitude: value("m", 5000),
        operator: "greater",
        radar: false,
      }),
    );
    expect(mapped?.condition).toMatchObject({
      kind: "value",
      quantity: "altitude",
      op: ">=",
    });
    expect(mapped?.step).toEqual({
      kind: "wait",
      inputs: {
        until: "altitude",
        altitude: value("m", 5000),
        direction: "rising",
      },
    });
  });

  it("maps an altitude to stay under to a condition with no step", () => {
    const mapped = MISSION_TESTS.mapTest?.(
      test("TestVesselAltitude", {
        altitude: value("m", 800),
        operator: "less",
        radar: false,
      }),
    );
    expect(mapped?.condition).toMatchObject({ op: "<=" });
    expect(mapped?.step).toBeUndefined();
  });

  it("leaves a radar altitude to a manual step", () => {
    expect(
      MISSION_TESTS.mapTest?.(
        test("TestVesselAltitude", {
          altitude: value("m", 12),
          operator: "greater",
          radar: true,
        }),
      ),
    ).toBeUndefined();
  });

  it("leaves an altitude test with a missing altitude or radar flag to a manual step", () => {
    expect(
      MISSION_TESTS.mapTest?.(
        test("TestVesselAltitude", { operator: "greater", radar: false }),
      ),
    ).toBeUndefined();
    expect(
      MISSION_TESTS.mapTest?.(
        test("TestVesselAltitude", { altitude: value("m", 5000) }),
      ),
    ).toBeUndefined();
  });

  it("maps landed on a named body to a landed condition and a Land step", () => {
    const mapped = MISSION_TESTS.mapTest?.(
      test("TestVesselSituationLanded", { situation: "LANDED", body: "Mun" }),
    );
    expect(mapped?.condition).toEqual({ kind: "landed", body: "Mun" });
    expect(mapped?.step).toEqual({ kind: "land", inputs: { on: "Mun" } });
  });

  it("maps landed with no named body to a condition about any body and no step", () => {
    const mapped = MISSION_TESTS.mapTest?.(
      test("TestVesselSituationLanded", { situation: "LANDED" }),
    );
    expect(mapped).toEqual({ condition: { kind: "landed" } });
  });

  it("maps splashed to the landed condition only, even on a named body", () => {
    const mapped = MISSION_TESTS.mapTest?.(
      test("TestVesselSituationSplashed", {
        situation: "SPLASHED",
        body: "Kerbin",
      }),
    );
    expect(mapped?.condition).toEqual({ kind: "landed", body: "Kerbin" });
    expect(mapped?.step).toBeUndefined();
  });

  it("maps an orbit about a body to an orbit above its air and a Reach orbit step", () => {
    const mapped = MISSION_TESTS.mapTest?.(
      test("TestOrbit", { body: "Kerbin" }),
    );
    expect(mapped?.condition).toMatchObject({ kind: "orbit", body: "Kerbin" });
    expect(mapped?.step).toEqual({
      kind: "reach-orbit",
      inputs: { body: "Kerbin", periapsis: value("m", 80_000) },
    });
  });

  it("leaves an orbit with no body, or a body the dashboard does not know, to a manual step", () => {
    expect(MISSION_TESTS.mapTest?.(test("TestOrbit", {}))).toBeUndefined();
    expect(
      MISSION_TESTS.mapTest?.(test("TestOrbit", { body: "Nowhere" })),
    ).toBeUndefined();
  });

  it("returns nothing for a kind it does not answer for", () => {
    expect(MISSION_TESTS.mapTest?.(test("TestFlyThrough", {}))).toBeUndefined();
  });
});
