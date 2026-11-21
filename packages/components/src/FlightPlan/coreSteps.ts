import { CORE_UPLINK_CLIENT } from "@ksp-gonogo/core";
import type { PlanStepKind } from "@ksp-gonogo/sitrep-sdk";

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

const str = (v: number | string | undefined) =>
  typeof v === "string" ? v : undefined;

const CORE_KINDS: readonly PlanStepKind[] = [
  {
    id: "launch",
    name: "Launch",
    inputs: {
      heading: { label: "Heading", unit: "°", default: 90 },
      clearAltitude: { label: "Until", unit: "km", default: 10_000 },
    },
  },
  {
    id: "reach-orbit",
    name: "Reach orbit",
    inputs: {
      body: { label: "Body", default: "Kerbin" },
      periapsis: { label: "Periapsis", unit: "km", default: 80_000 },
    },
    needsDv: (inputs) => ORBIT_DV[str(inputs.body) ?? ""],
  },
  {
    id: "transfer",
    name: "Transfer",
    inputs: {
      to: { label: "To", default: "Mun" },
      arrivalPeriapsis: {
        label: "Arrival periapsis",
        unit: "km",
        default: 15_000,
      },
    },
    needsDv: (inputs) => TRANSFER_DV[str(inputs.to) ?? ""],
  },
  {
    id: "land",
    name: "Land",
    inputs: { on: { label: "On", default: "Mun" } },
    needsDv: (inputs) => LAND_DV[str(inputs.on) ?? ""],
  },
  /* Waits hold a craft already flying on its path until a time or a moment of its orbit, so a plan can start in the future. */
  {
    id: "wait-time",
    name: "Wait for",
    group: "Wait",
    inputs: { duration: { label: "Time", unit: "s", default: 600 } },
  },
  {
    id: "wait-ut",
    name: "Wait until a game time",
    group: "Wait",
    inputs: { ut: { label: "Game time (UT)", unit: "s", default: 0 } },
  },
  {
    id: "wait-orbit",
    name: "Wait until",
    group: "Wait",
    inputs: {
      at: {
        label: "Until",
        default: "apoapsis",
        options: [
          "apoapsis",
          "periapsis",
          "ascending node",
          "descending node",
          "sphere change",
          "sunlight",
          "shadow",
        ],
      },
    },
  },
  {
    id: "wait-node",
    name: "Wait until a manoeuvre node",
    group: "Wait",
    inputs: { node: { label: "Node", default: 1 } },
  },
  {
    id: "wait-altitude",
    name: "Wait until an altitude",
    group: "Wait",
    inputs: { altitude: { label: "Altitude", unit: "km", default: 100_000 } },
  },
  {
    id: "wait-phase",
    name: "Wait until a phase angle",
    group: "Wait",
    inputs: {
      to: { label: "To", default: "Mun" },
      angle: { label: "Phase angle", unit: "°", default: 110 },
    },
  },
];

CORE_UPLINK_CLIENT.registerContribution({
  id: "flight-plan-core-steps",
  contributes: "flight-plan.steps",
  compute: () => CORE_KINDS,
});
