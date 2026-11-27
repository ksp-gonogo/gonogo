import { type PlanStepValue, value } from "@ksp-gonogo/sitrep-sdk";
import { quantityIn } from "./inputs";

/** A kind of plan step as the pilot and the Flight Plan both name it: its id, and each input's key with the value a new step starts with. */
export interface StepVocabulary {
  readonly id: string;
  /** Input keys and their defaults, a quantity in the unit it is edited in. `null` for an input with no default. */
  readonly inputs: Readonly<Record<string, PlanStepValue | null>>;
}

/** What a `wait-orbit` step can wait for, as its `at` input names it. */
export const ORBIT_MOMENTS = [
  "apoapsis",
  "periapsis",
  "ascending node",
  "descending node",
  "sphere change",
  "sunlight",
  "shadow",
] as const;

export type OrbitMoment = (typeof ORBIT_MOMENTS)[number];

/** The step kinds core offers under Add step, by the name code refers to each with. */
export const CORE_STEPS = {
  launch: {
    id: "launch",
    inputs: { heading: value("°", 90), clearAltitude: value("km", 10) },
  },
  takeOff: {
    id: "take-off",
    inputs: { pitch: value("°", 12), until: value("m", 150) },
  },
  reachOrbit: {
    id: "reach-orbit",
    inputs: { body: "Kerbin", periapsis: value("km", 80) },
  },
  transfer: {
    id: "transfer",
    inputs: { to: "Mun", arrivalPeriapsis: value("km", 15) },
  },
  target: { id: "target", inputs: { target: "Mun" } },
  land: { id: "land", inputs: { on: "Mun" } },
  settle: {
    id: "settle-propellant",
    inputs: { source: "RCS", duration: value("s", 5), count: 1 },
  },
  manual: {
    id: "manual",
    inputs: {
      label: "Manual step",
      duration: value("s", 600),
      ut: value("ut", 0),
    },
  },
  actionGroup: {
    id: "action-group",
    inputs: {
      group: 1,
      label: "Action group",
      armed: "no",
      when: "none",
      reading: "vessel.flight.altitudeAsl",
      op: ">=",
      limit: value("m", 0),
      sustain: value("s", 0),
    },
  },
  /** A step an Uplink's device kind is flown as: the operator's own switch of one device. Never offered under Add step. */
  switchDevice: {
    id: "switch-device",
    inputs: { device: "", state: "Off" },
  },
  maneuver: {
    id: "maneuver",
    inputs: {
      at: value("s", 0),
      prograde: value("m/s", 0),
      normal: value("m/s", 0),
      radial: value("m/s", 0),
    },
  },
  waitTime: { id: "wait-time", inputs: { duration: value("s", 600) } },
  waitUt: { id: "wait-ut", inputs: { ut: value("ut", 0) } },
  waitOrbit: { id: "wait-orbit", inputs: { at: ORBIT_MOMENTS[0] } },
  waitNode: { id: "wait-node", inputs: { node: 1 } },
  waitAltitude: {
    id: "wait-altitude",
    inputs: { altitude: value("km", 100), direction: "either" },
  },
  waitPhase: {
    id: "wait-phase",
    inputs: { to: "Mun", angle: value("°", 110) },
  },
} as const satisfies Readonly<Record<string, StepVocabulary>>;

/** A manoeuvre node's burn. The plan places it from the node, so Add step does not offer it and its inputs have no defaults. */
export const BURN_STEP = {
  id: "burn",
  inputs: {
    at: null,
    prograde: null,
    normal: null,
    radial: null,
    constant: null,
    ignition: null,
  },
} as const satisfies StepVocabulary;

type StepInputs = {
  readonly inputs: Readonly<Record<string, PlanStepValue>>;
};

/** The units a step's quantity input can be read in. */
type StepUnit = Parameters<typeof quantityIn>[1];

/** A quantity a step holds for one of its kind's inputs, in `unit`. `undefined` when it holds none there. */
export function quantityInput<Kind extends StepVocabulary>(
  step: StepInputs | undefined,
  _kind: Kind,
  key: keyof Kind["inputs"] & string,
  unit: StepUnit,
): number | undefined {
  return quantityIn(step?.inputs[key], unit);
}

/** The quantity a new step of this kind starts with for `key`, in `unit`. Throws for an input whose default is not a quantity. */
export function defaultQuantity<Kind extends StepVocabulary>(
  kind: Kind,
  key: keyof Kind["inputs"] & string,
  unit: StepUnit,
): number {
  const held = quantityIn(kind.inputs[key] ?? undefined, unit);
  if (held === undefined)
    throw new Error(`${kind.id} has no default quantity for ${key}`);
  return held;
}

/** The plain count or flag a step holds for one of its kind's inputs. `undefined` when it holds none, or holds a name or a quantity. */
export function numberInput<Kind extends StepVocabulary>(
  step: StepInputs | undefined,
  _kind: Kind,
  key: keyof Kind["inputs"] & string,
): number | undefined {
  const v = step?.inputs[key];
  return typeof v === "number" ? v : undefined;
}

/** The name a step holds for one of its kind's inputs. `undefined` when it holds none, or holds a number or a quantity. */
export function stringInput<Kind extends StepVocabulary>(
  step: StepInputs | undefined,
  _kind: Kind,
  key: keyof Kind["inputs"] & string,
): string | undefined {
  const v = step?.inputs[key];
  return typeof v === "string" ? v : undefined;
}
