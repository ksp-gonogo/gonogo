/** A file that must reach a concept's implementation, and the name it reaches it by. */
export interface ConceptUse {
  readonly file: string;
  readonly symbol: string;
}

/**
 * Something a widget handles and a plan step also represents, with the one
 * module that implements it. The widget's side and the prediction's side both
 * use that module, so the two cannot come to answer the same question
 * differently.
 */
export interface Concept {
  readonly id: string;
  /** The id the owning widget is registered under. */
  readonly widget: string;
  readonly implementation: {
    readonly module: string;
    readonly exports: readonly string[];
  };
  readonly usedBy: {
    readonly widget: readonly ConceptUse[];
    readonly prediction: readonly ConceptUse[];
  };
  /** Function names that, defined outside the implementation, are a second one. */
  readonly reimplementedBy: readonly RegExp[];
}

export const CONCEPTS: readonly Concept[] = [
  {
    id: "transfer",
    widget: "maneuver-planner",
    implementation: {
      module: "packages/prediction/src/bodyTransfer.ts",
      exports: [
        "planMoonTransferOn",
        "planPlanetTransferOn",
        "planParentReturnOn",
      ],
    },
    usedBy: {
      widget: [
        {
          file: "packages/components/src/ManeuverPlanner/transferPlan.ts",
          symbol: "planMoonTransferOn",
        },
      ],
      prediction: [
        {
          file: "packages/prediction/src/transfer.ts",
          symbol: "planMoonTransferOn",
        },
      ],
    },
    reimplementedBy: [
      /^plan(?:Moon|Planet)Transfer(?:On)?$/,
      /^planParentReturn(?:On)?$/,
      /^aimThroughSphere$/,
    ],
  },
  {
    id: "take-off-balance",
    widget: "vessel-schematic",
    implementation: {
      module: "packages/prediction/src/balance.ts",
      exports: ["balanceOf"],
    },
    usedBy: {
      widget: [
        {
          file: "packages/components/src/VesselSchematic/balanceOverlay.tsx",
          symbol: "usePlanningBalance",
        },
      ],
      prediction: [
        {
          file: "packages/core/src/planning/planningRun.ts",
          symbol: "balanceOf",
        },
        {
          file: "packages/components/src/FlightPlan/takeoff.tsx",
          symbol: "usePlanningBalance",
        },
      ],
    },
    reimplementedBy: [/^balanceOf$/, /^liftCentre$/],
  },
  {
    id: "landing",
    widget: "landing-status",
    implementation: {
      module: "packages/prediction/src/solveLanding.ts",
      exports: ["solveSuicideBurn"],
    },
    usedBy: {
      widget: [
        {
          file: "packages/components/src/LandingStatus/useLandingModel.ts",
          symbol: "solveSuicideBurn",
        },
      ],
      prediction: [
        {
          file: "packages/prediction/src/pilot/planPilot.ts",
          symbol: "solveSuicideBurn",
        },
      ],
    },
    reimplementedBy: [
      /^solveSuicideBurn$/,
      /^rocketEquationBurn$/,
      /^constantDecelBurn$/,
    ],
  },
];
