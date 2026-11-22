/**
 * Standalone probe for the Flight Plan's contract objective states. Nothing is
 * drawn by hand: the contracts go through `planObjectives`, Add step's list is
 * `offeredObjectives`, each step is added with `addObjectiveStep`, and each card
 * takes the row `checkObjectives` gives its step from a predicted run. The driver
 * is `render-objectives`.
 */
import { registerStockBodies } from "@ksp-gonogo/core";
import {
  type CareerContract,
  type CareerContractParameter,
  KspParameterState,
  value,
} from "@ksp-gonogo/sitrep-sdk";
import { Card, Stack, Text } from "@ksp-gonogo/ui-kit";
import type { ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import "../../src/FlightPlan/coreSteps";
import {
  AddStep,
  addObjectiveStep,
  offeredObjectives,
} from "../../src/FlightPlan/editor";
import {
  type CheckedRun,
  checkObjectives,
} from "../../src/FlightPlan/objectiveChecks";
import { planObjectives } from "../../src/FlightPlan/objectives";
import type { FlightPlan } from "../../src/FlightPlan/plan";
import type { PlanLive, ScoredStep } from "../../src/FlightPlan/scoring";
import { StepCard } from "../../src/FlightPlan/steps";

registerStockBodies();

const LIVE: PlanLive = {
  missionTime: undefined,
  altitude: undefined,
  apoapsis: undefined,
  periapsis: undefined,
  body: undefined,
  landed: undefined,
  dvLeft: undefined,
  dvVacuum: undefined,
  firedAt: new Map(),
};

const param = (
  title: string,
  over: Partial<CareerContractParameter>,
): CareerContractParameter => ({
  title,
  state: "Incomplete",
  stateOrdinal: KspParameterState.Incomplete,
  optional: false,
  children: [],
  ...over,
});

/** The active contracts, as the stream carries them. */
const CONTRACTS: CareerContract[] = [
  {
    id: "10",
    title: "Reach space",
    parameters: [
      param("Reach an altitude of 70 km", {
        parameterType: "ReachAltitudeEnvelope",
        requiredMinAltitude: value("m", 70_000),
        requiredMaxAltitude: value("m", 100_000),
      }),
      param("Orbit Kerbin", {
        parameterType: "EnterOrbit",
        targetBody: "Kerbin",
      }),
    ],
  },
  {
    id: "20",
    title: "Moon landing",
    parameters: [
      param("Land on the Mun", {
        parameterType: "LandOnBody",
        targetBody: "Mun",
      }),
      param("Collect science from the Mun", {
        parameterType: "CollectScience",
        optional: true,
      }),
    ],
  },
  {
    id: "30",
    title: "Past achievements",
    parameters: [
      param("Fly by Duna", {
        parameterType: "VesselDestinationParameter",
        targetBody: "Duna",
        reach: "Flyby",
        state: "Failed",
        stateOrdinal: KspParameterState.Failed,
      }),
      param("Escape the atmosphere", {
        parameterType: "ProgressTrackingParameter",
        milestone: "REACHSPACE",
        milestoneBody: "Kerbin",
        targetAltitude: value("m", 70_000),
        state: "Complete",
        stateOrdinal: KspParameterState.Complete,
      }),
    ],
  },
] as CareerContract[];

const objectives = planObjectives(CONTRACTS);
const keyOf = (title: string) => {
  const found = objectives.find((o) => o.objective.title === title);
  if (!found) throw new Error(`no objective titled ${title}`);
  return found;
};

/** The plan after the player added a step for each objective from Add step, in this order. */
const EMPTY: FlightPlan = {
  id: "probe",
  name: "Probe",
  reserve: 0.1,
  steps: [],
};
const OFFERED_FIRST = offeredObjectives(objectives, EMPTY.steps);
const plan = [
  "Reach an altitude of 70 km",
  "Orbit Kerbin",
  "Land on the Mun",
  "Fly by Duna",
  "Escape the atmosphere",
].reduce((acc, title) => {
  const o = keyOf(title);
  const step = o.mapping?.step;
  if (!step) throw new Error(`${title} has no step`);
  return addObjectiveStep(acc, o, step);
}, EMPTY);

const stepFor = (title: string) => {
  const found = plan.steps.find((s) => s.objective === keyOf(title).key);
  if (!found) throw new Error(`no step for ${title}`);
  return found;
};

/** A predicted run: up through 70 km at 124 s, into an orbit clear of the air at 612 s, and down to the Mun at 14 m/s. */
const sample = (
  t: number,
  altitude: number,
  periapsis: number,
  body = "Kerbin",
): CheckedRun["samples"][number] => ({
  t,
  body,
  flight: { altitudeAsl: altitude, surfaceSpeed: 0, orbitalSpeed: 0 },
  orbit: { apoapsis: altitude, periapsis },
});
const RUN: CheckedRun = {
  samples: [
    sample(0, 0, -600_000),
    sample(124, 70_500, -300_000),
    sample(300, 90_000, -100_000),
    sample(612, 95_000, 82_000),
    sample(900, 8_000, -9_000, "Mun"),
  ],
  track: [],
  outcome: {
    kind: "impact",
    t: 1_000,
    latitude: 0,
    longitude: 0,
    speed: 14,
    touchdownLimit: 12,
    body: "Mun",
  },
  steps: plan.steps.map((s, i) => ({
    stepId: s.id,
    covered: true,
    reachedAt: 124 * (i + 1),
  })),
};

const checks = checkObjectives(objectives, plan.steps, RUN);

const scoredOf = (stepId: string): ScoredStep => {
  const step = plan.steps.find((s) => s.id === stepId);
  if (!step) throw new Error(stepId);
  return {
    step,
    status: { kind: "unscored" },
    intents: [],
    flagged: false,
  };
};

/** One card for the step added for an objective: before it carries the objective's row, and after. */
function card(title: string, withRow: boolean): ReactNode {
  const step = stepFor(title);
  return (
    <StepCard
      index={plan.steps.indexOf(step)}
      scored={scoredOf(step.id)}
      current={false}
      live={LIVE}
      planning
      objective={withRow ? checks.rows.get(step.id) : undefined}
    />
  );
}

const cardScenario = (slug: string, title: string, caption: string) => ({
  slug,
  caption,
  before: card(title, false),
  after: card(title, true),
});

const SCENARIOS: Array<{
  slug: string;
  caption: string;
  before: ReactNode;
  after: ReactNode;
}> = [
  {
    slug: "add-step",
    caption:
      "Add step: the Contract objectives group, from the active contracts",
    before: (
      <AddStep
        kinds={[]}
        objectives={[]}
        onAdd={() => {}}
        onAddObjective={() => {}}
      />
    ),
    after: (
      <AddStep
        kinds={[]}
        objectives={OFFERED_FIRST}
        onAdd={() => {}}
        onAddObjective={() => {}}
      />
    ),
  },
  cardScenario(
    "row-met",
    "Reach an altitude of 70 km",
    "A wait for an altitude, added for an altitude objective: the predicted time it is met",
  ),
  cardScenario(
    "row-orbit-met",
    "Orbit Kerbin",
    "A Reach orbit step, added for an orbit objective: the predicted time it is met",
  ),
  cardScenario(
    "row-misses",
    "Land on the Mun",
    "A Land step, added for a landing objective: Misses, with the predicted touchdown speed",
  ),
  cardScenario(
    "row-game-failed",
    "Fly by Duna",
    "A step added for an objective the game has failed",
  ),
  cardScenario(
    "row-game-met",
    "Escape the atmosphere",
    "A step added for an objective the game has complete",
  ),
];

function Harness() {
  return (
    <Stack gap="related">
      {SCENARIOS.map((s) => (
        <div key={s.slug} data-scenario={s.slug}>
          <Text size="xs" level="muted">
            {s.caption}
          </Text>
          <div style={{ display: "grid", gap: "var(--gap-glyph)" }}>
            {(["before", "after"] as const).map((side) => (
              <div key={side} data-side={side}>
                <Text size="xs" level="muted">
                  {side === "before" ? "Before" : "After"}
                </Text>
                <Card>{s[side]}</Card>
              </div>
            ))}
          </div>
        </div>
      ))}
    </Stack>
  );
}

let activeRoot: Root | null = null;

async function renderObjectives(payload: {
  pxW: number;
  pxH: number;
}): Promise<void> {
  const root = document.getElementById("root");
  if (!root) throw new Error("Objectives probe: #root missing");
  activeRoot?.unmount();
  root.style.width = `${payload.pxW}px`;
  root.style.background = "var(--color-surface-panel)";
  root.innerHTML = "";
  activeRoot = createRoot(root);
  activeRoot.render(<Harness />);
  await new Promise<void>((r) => requestAnimationFrame(() => r()));
  await new Promise<void>((r) => requestAnimationFrame(() => r()));
  await new Promise<void>((r) => setTimeout(r, 300));
}

declare global {
  interface Window {
    __renderObjectives: typeof renderObjectives;
  }
}

window.__renderObjectives = renderObjectives;
