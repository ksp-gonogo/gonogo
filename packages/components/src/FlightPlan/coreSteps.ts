import {
  CORE_STEPS,
  CORE_UPLINK_CLIENT,
  ORBIT_MOMENTS,
  type StepVocabulary,
  stringInput,
} from "@ksp-gonogo/core";
import {
  hydrate,
  isValue,
  type PlanStepConcept,
  type PlanStepInput,
  type PlanStepKind,
  type PlanStepValue,
  type Value,
  value,
  vectorMagnitude,
} from "@ksp-gonogo/sitrep-sdk";

/*
 * Rule-of-thumb Δv needs, in m/s, for the stock system's common goals: the
 * community Δv map's figures for a 80 km Kerbin orbit and transfers and
 * landings from there. A prediction's measured cost replaces them once a run
 * has flown the step.
 */
const ORBIT_DV: Record<string, number> = {
  Kerbin: 3_400,
  Mun: 580,
  Minmus: 180,
};
const TRANSFER_DV: Record<string, number> = {
  Mun: 860,
  Minmus: 930,
  Duna: 1_060,
  Eve: 1_030,
};
const LAND_DV: Record<string, number> = { Mun: 890, Minmus: 340, Kerbin: 0 };

/* A Maneuver input as a speed, or none when the step holds no quantity there. */
const speed = (v: PlanStepValue | undefined): Value<"m/s"> =>
  isValue(v) ? hydrate(v).in("m/s") : value("m/s", 0);

const dv = (
  table: Record<string, number>,
  name: string | undefined,
): Value<"m/s"> | undefined => {
  const need = table[name ?? ""];
  return need === undefined ? undefined : value("m/s", need);
};

/* Typed by the step's own inputs, so an input the vocabulary has and this list lacks, or the reverse, does not compile. */
function kind<Step extends StepVocabulary>(
  step: Step,
  shown: Omit<PlanStepKind, "id" | "inputs" | "represents"> & {
    /** Required on a core step, so whoever adds one looks for the widget that owns it or says why there is none. */
    represents: PlanStepConcept;
    inputs: Readonly<
      Record<keyof Step["inputs"] & string, Omit<PlanStepInput, "default">>
    >;
  },
): PlanStepKind {
  const defaults: Readonly<Record<string, PlanStepValue | null>> = step.inputs;
  const inputs: Record<string, PlanStepInput> = {};
  for (const [key, input] of Object.entries<Omit<PlanStepInput, "default">>(
    shown.inputs,
  )) {
    inputs[key] = { ...input, default: defaults[key] ?? 0 };
  }
  return { ...shown, id: step.id, inputs };
}

const CORE_KINDS: readonly PlanStepKind[] = [
  kind(CORE_STEPS.launch, {
    represents: {
      widget: null,
      reason: "Orbital Ascent draws the flight and holds no ascent logic",
    },
    name: "Launch",
    inputs: {
      heading: { label: "Heading" },
      clearAltitude: { label: "Until" },
    },
  }),
  kind(CORE_STEPS.takeOff, {
    represents: { concept: "take-off-balance", widget: "vessel-schematic" },
    name: "Take off",
    inputs: {
      pitch: { label: "Climb pitch" },
      until: { label: "Until" },
    },
  }),
  kind(CORE_STEPS.reachOrbit, {
    represents: {
      widget: null,
      reason: "Orbital Ascent draws the flight and holds no ascent logic",
    },
    name: "Reach orbit",
    inputs: {
      body: { label: "Body" },
      periapsis: { label: "Periapsis" },
    },
    needsDv: (inputs) =>
      dv(ORBIT_DV, stringInput({ inputs }, CORE_STEPS.reachOrbit, "body")),
  }),
  kind(CORE_STEPS.transfer, {
    represents: { concept: "transfer", widget: "maneuver-planner" },
    name: "Transfer",
    inputs: {
      to: { label: "To" },
      arrivalPeriapsis: { label: "Arrival periapsis" },
    },
    needsDv: (inputs) =>
      dv(TRANSFER_DV, stringInput({ inputs }, CORE_STEPS.transfer, "to")),
  }),
  kind(CORE_STEPS.target, {
    represents: { widget: null, reason: "It only names a body" },
    name: "Pick target",
    inputs: { target: { label: "Target" } },
  }),
  kind(CORE_STEPS.land, {
    represents: { concept: "landing", widget: "landing-status" },
    name: "Land",
    inputs: { on: { label: "On" } },
    needsDv: (inputs) =>
      dv(LAND_DV, stringInput({ inputs }, CORE_STEPS.land, "on")),
  }),
  /* A step the models fly: the source burns for the given time ahead of the next relight, so the propellant is settled when the engine lights. */
  kind(CORE_STEPS.settle, {
    represents: {
      widget: null,
      reason:
        "The prediction flies it ahead of a relight and no widget holds it",
    },
    name: "Settle propellant",
    inputs: {
      source: { label: "Source", options: ["RCS"], optionsFrom: "engines" },
      duration: { label: "Time" },
      count: { label: "Motors" },
    },
  }),
  /* A step the operator completes by hand. A manual step with neither time set passes at once. */
  kind(CORE_STEPS.manual, {
    represents: {
      widget: null,
      reason: "The operator completes it by hand and it solves nothing",
    },
    name: "Manual",
    inputs: {
      label: { label: "Label" },
      duration: { label: "Time", optional: true },
      ut: { label: "Game time (UT)", optional: true },
    },
  }),
  /*
   * An action group fired by the plan. It carries on rather than holding the
   * plan. Its inputs are edited by their own dialog, which offers the ones its
   * "when" needs, so the options here are only the values it keeps.
   */
  kind(CORE_STEPS.actionGroup, {
    represents: {
      widget: null,
      reason: "It names a group for the plan's own alarm to fire",
    },
    name: "Action group",
    inputs: {
      group: { label: "Group" },
      label: { label: "Label" },
      when: { label: "When", options: ["none", "time", "threshold"] },
      after: { label: "Time after lift-off" },
      reading: { label: "Telemetry key" },
      op: { label: "Operator", options: [">=", "<="] },
      limit: { label: "Value" },
      sustain: { label: "Sustain" },
      vantage: { label: "Fires on", options: ["scet", "command"] },
    },
  }),
  /* Waits hold a craft already flying on its path until a time or a moment of its orbit, so a plan can start in the future. */
  kind(CORE_STEPS.waitTime, {
    represents: {
      widget: null,
      reason: "It holds the craft until a moment and solves no maneuver",
    },
    name: "Wait for",
    group: "Wait",
    inputs: { duration: { label: "Time" } },
  }),
  kind(CORE_STEPS.waitUt, {
    represents: {
      widget: null,
      reason: "It holds the craft until a moment and solves no maneuver",
    },
    name: "Wait until a game time",
    group: "Wait",
    inputs: { ut: { label: "Game time (UT)" } },
  }),
  kind(CORE_STEPS.waitOrbit, {
    represents: {
      widget: null,
      reason: "It holds the craft until a moment and solves no maneuver",
    },
    name: "Wait until",
    group: "Wait",
    inputs: { at: { label: "Until", options: ORBIT_MOMENTS } },
  }),
  kind(CORE_STEPS.waitNode, {
    represents: {
      widget: null,
      reason: "It holds the craft until a moment and solves no maneuver",
    },
    name: "Wait until a maneuver node",
    group: "Wait",
    inputs: { node: { label: "Node" } },
  }),
  kind(CORE_STEPS.waitAltitude, {
    represents: {
      widget: null,
      reason: "It holds the craft until a moment and solves no maneuver",
    },
    name: "Wait until an altitude",
    group: "Wait",
    inputs: {
      altitude: { label: "Altitude" },
      direction: {
        label: "Crossing",
        options: ["either", "rising", "falling"],
      },
    },
  }),
  kind(CORE_STEPS.waitPhase, {
    represents: {
      widget: null,
      reason: "It holds the craft until a moment and solves no maneuver",
    },
    name: "Wait until a phase angle",
    group: "Wait",
    inputs: {
      to: { label: "To" },
      angle: { label: "Phase angle" },
    },
  }),
  kind(CORE_STEPS.maneuver, {
    represents: {
      widget: null,
      reason: "It holds a game node, which the game flies and no widget solves",
    },
    name: "Maneuver",
    inputs: {
      at: { label: "At" },
      prograde: { label: "Prograde" },
      normal: { label: "Normal" },
      radial: { label: "Radial" },
    },
    needsDv: (inputs) =>
      vectorMagnitude({
        x: speed(inputs.prograde),
        y: speed(inputs.normal),
        z: speed(inputs.radial),
      }),
  }),
];

CORE_UPLINK_CLIENT.registerContribution({
  id: "flight-plan-core-steps",
  contributes: "flight-plan.steps",
  compute: () => CORE_KINDS,
});
