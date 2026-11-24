import { CORE_UPLINK_CLIENT } from "@ksp-gonogo/core";
import {
  type PlanFigureEntry,
  type PlanFigureSeries,
  STANDARD_GRAVITY,
  type StepFigureEntry,
} from "@ksp-gonogo/sitrep-sdk";

const ALTITUDE: PlanFigureSeries = {
  id: "altitude",
  label: "Altitude",
  source: { topic: "vessel.flight", field: "altitudeAsl" },
};
const ABOVE_GROUND: PlanFigureSeries = {
  id: "height",
  label: "Above the ground",
  source: { topic: "vessel.flight", field: "altitudeTerrain" },
  dashed: true,
};
const SPEED: PlanFigureSeries = {
  id: "speed",
  label: "Speed",
  source: { topic: "vessel.flight", field: "surfaceSpeed" },
};
const VERTICAL_SPEED: PlanFigureSeries = {
  id: "vertical-speed",
  label: "Vertical speed",
  source: { topic: "vessel.flight", field: "verticalSpeed" },
};
const ORBITAL_SPEED: PlanFigureSeries = {
  id: "orbital-speed",
  label: "Orbital speed",
  source: { topic: "vessel.flight", field: "orbitalSpeed" },
};
const THRUST_TO_WEIGHT: PlanFigureSeries = {
  id: "twr",
  label: "Thrust to weight",
  source: { topic: "vessel.propulsion", field: "availableThrust" },
  derive: {
    op: "ratio",
    inputs: [
      { topic: "vessel.propulsion", field: "availableThrust" },
      { topic: "vessel.propulsion", field: "totalMass" },
    ],
    scale: 1 / STANDARD_GRAVITY,
  },
};
const PROPELLANT: PlanFigureSeries = {
  id: "propellant",
  label: "Propellant left",
  source: { topic: "vessel.propulsion", field: "totalMass" },
  derive: {
    op: "difference",
    inputs: [
      { topic: "vessel.propulsion", field: "totalMass" },
      { topic: "vessel.propulsion", field: "dryMass" },
    ],
  },
};
const CHARGE: PlanFigureSeries = {
  id: "charge",
  label: "Electric charge",
  source: {
    topic: "vessel.resources",
    field: "resources.ElectricCharge.current",
  },
};

const DELTA_V_LEFT: PlanFigureSeries = {
  id: "delta-v",
  label: "Δv left",
  source: { topic: "dv.summary", field: "totalDvVac" },
};

/*
 * Each figure is on the step kinds where it answers something the operator
 * watches during that step. Altitude and speed tell a climb and a circularising
 * burn; Δv left tells whether a burn is doing its work, so it stands on every
 * step that burns after the climb; propellant left stands on the climb, where
 * the operator reads it by the tonne.
 */
const STEP_FIGURES: readonly StepFigureEntry[] = [
  {
    step: ["launch", "reach-orbit"],
    subject: "altitude",
    series: [ALTITUDE],
    unit: "m",
  },
  {
    step: "launch",
    subject: "speed",
    series: [SPEED, VERTICAL_SPEED],
    unit: "m/s",
  },
  {
    step: "reach-orbit",
    subject: "speed",
    series: [ORBITAL_SPEED, VERTICAL_SPEED],
    unit: "m/s",
  },
  {
    step: "transfer",
    subject: "speed",
    series: [ORBITAL_SPEED],
    unit: "m/s",
  },
  {
    step: "launch",
    subject: "thrust-to-weight",
    series: [THRUST_TO_WEIGHT],
    row: { label: "TWR", readout: "first", decimals: 2, only: true },
  },
  {
    step: "launch",
    subject: "propellant",
    series: [PROPELLANT],
    unit: "t",
  },
  {
    step: ["reach-orbit", "transfer", "land"],
    subject: "delta-v",
    series: [DELTA_V_LEFT],
    unit: "m/s",
  },
  {
    step: ["launch", "reach-orbit"],
    subject: "charge",
    series: [CHARGE],
    unit: "EC",
  },
  {
    step: "land",
    subject: "touchdown",
    series: [
      { ...ABOVE_GROUND, dashed: false, label: "Height" },
      { ...SPEED, axis: "secondary" },
    ],
    unit: "m",
    secondaryUnit: "m/s",
  },
];

const PLAN_FIGURES: readonly PlanFigureEntry[] = [
  {
    category: "Trajectory",
    subject: "altitude",
    series: [ALTITUDE],
    unit: "m",
  },
  {
    category: "Trajectory",
    subject: "speed",
    series: [ORBITAL_SPEED, VERTICAL_SPEED],
    unit: "m/s",
  },
  {
    category: "Resources",
    subject: "propellant",
    series: [PROPELLANT],
    unit: "t",
  },
  { category: "Resources", subject: "charge", series: [CHARGE], unit: "EC" },
];

CORE_UPLINK_CLIENT.registerContribution({
  id: "flight-plan-core-step-figures",
  contributes: "flight-plan.step-figures",
  compute: () => STEP_FIGURES,
});

CORE_UPLINK_CLIENT.registerContribution({
  id: "flight-plan-core-plan-figures",
  contributes: "flight-plan.plan-figures",
  compute: () => PLAN_FIGURES,
});
