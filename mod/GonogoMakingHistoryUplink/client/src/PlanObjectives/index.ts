import {
  getBody,
  type MissionObjectiveTest,
  type ObjectiveMapper,
  type ObjectiveMapping,
  type PlanCondition,
  value,
} from "@ksp-gonogo/sitrep-sdk";
import { MAKING_HISTORY } from "../uplink";

/** How far above the air a periapsis is set for an orbit step that must clear it. */
const ABOVE_THE_AIR = value("m", 10_000);

/** The tests of the mission nodes that the plan can predict, by the game's class name. */
export const PREDICTED_TEST_KINDS = [
  "TestVesselAltitude",
  "TestVesselSituationLanded",
  "TestVesselSituationSplashed",
  "TestOrbit",
] as const;

/**
 * An altitude test, as a condition on the altitude above sea level. A radar
 * altitude is the height above the ground, which the plan does not predict, so
 * that test is left to a step the operator marks done.
 */
function altitude(test: MissionObjectiveTest): ObjectiveMapping | undefined {
  const { altitude: at, operator, radar } = test.fields;
  if (!at || radar !== false) return undefined;
  if (operator === "less") {
    return {
      condition: { kind: "value", quantity: "altitude", op: "<=", value: at },
    };
  }
  return {
    condition: { kind: "value", quantity: "altitude", op: ">=", value: at },
    step: {
      kind: "wait",
      inputs: { until: "altitude", altitude: at.in("m"), direction: "rising" },
    },
  };
}

/** A landed or splashed test: the vessel on a body, or the water of one. Splashed has no step, since the Land step is for the ground. */
function touchdown(
  test: MissionObjectiveTest,
  step: boolean,
): ObjectiveMapping | undefined {
  const body = test.fields.body ?? undefined;
  const condition: PlanCondition = body
    ? { kind: "landed", body }
    : { kind: "landed" };
  return {
    condition,
    ...(step && body ? { step: { kind: "land", inputs: { on: body } } } : {}),
  };
}

/** An orbit test: a periapsis above the air of the body it names, which is weaker than the orbit the mission author drew. */
function orbit(test: MissionObjectiveTest): ObjectiveMapping | undefined {
  const body = test.fields.body;
  const def = body ? getBody(body) : undefined;
  if (!body || !def) return undefined;
  const above = value("m", def.hasAtmosphere ? def.maxAtmosphere : 0);
  return {
    condition: { kind: "orbit", body, above },
    step: {
      kind: "reach-orbit",
      inputs: { body, periapsis: above.plus(ABOVE_THE_AIR).in("m") },
    },
  };
}

/** The Flight Plan's mapper for mission tests; every other kind falls to a manual step. */
export const MISSION_TESTS: ObjectiveMapper = {
  types: [],
  map: () => undefined,
  testKinds: PREDICTED_TEST_KINDS,
  mapTest(test) {
    switch (test.kind) {
      case "TestVesselAltitude":
        return altitude(test);
      case "TestVesselSituationLanded":
        return touchdown(test, true);
      case "TestVesselSituationSplashed":
        return touchdown(test, false);
      case "TestOrbit":
        return orbit(test);
      default:
        return undefined;
    }
  },
};

MAKING_HISTORY.registerContribution({
  id: "flight-plan-mission-objectives",
  contributes: "flight-plan.objectives",
  compute: () => [MISSION_TESTS],
});
