import "./host-first";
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
  type MissionObjectiveEntry,
  MissionObjectiveState,
  type MissionStatus,
  value,
} from "@ksp-gonogo/sitrep-sdk";
import { Card, Stack, Text } from "@ksp-gonogo/ui-kit";
import type { ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { ObjectivesSection } from "../../src/Objectives/ObjectivesSection";
import "../../../../mod/GonogoMakingHistoryUplink/client/src/PlanObjectives";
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
import {
  manualStepForObjective,
  planObjectives,
} from "../../src/FlightPlan/objectives";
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
    id: "40",
    title: "Speed run",
    parameters: [
      param("Reach 2000 m/s over the ground", {
        parameterType: "ReachSpeedEnvelope",
        requiredMinSpeed: value("m/s", 2_000),
      }),
      param("Reach an altitude of 120 km", {
        parameterType: "ReachAltitudeEnvelope",
        requiredMinAltitude: value("m", 120_000),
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
      param("Collect a crew report", {
        parameterType: "CollectScience",
        state: "Complete",
        stateOrdinal: KspParameterState.Complete,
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

/**
 * Dawn of the Space Age as the stream carries it in the vehicle assembly
 * building: every objective Pending, each with the one test the mission author
 * set on its node. The altitude, landing, splashdown and orbit tests are the
 * ones the plan predicts; the rest are marked done by the operator.
 */
const pending = (
  id: string,
  title: string,
  test: MissionObjectiveEntry["test"],
): MissionObjectiveEntry => ({
  id,
  title,
  state: MissionObjectiveState.Pending,
  test,
});
const altitudeTest = (metres: number, radar = false) => ({
  kind: "TestVesselAltitude",
  fields: { altitude: value("m", metres), operator: "greater", radar },
});
const MISSION: MissionStatus = {
  name: "Dawn of the Space Age",
  started: false,
  finished: false,
  objectives: [
    pending("k7-alt", "K-7 Reach Altitude", altitudeTest(5_000)),
    pending("k7-zone", "K-7 Landing Zone", { kind: "TestGoTo", fields: {} }),
    pending("k7b-alt", "K-7b Reach Altitude", altitudeTest(48_000)),
    pending("k7b-touch", "K-7b Touchdown", {
      kind: "TestVesselSituationLanded",
      fields: {
        situation: "LANDED",
        ignoreSurfaceVelocity: false,
        surfaceVelocity: value("m/s", 0.1),
      },
    }),
    pending("k7b-splash", "K-7b Splashdown", {
      kind: "TestVesselSituationSplashed",
      fields: { situation: "SPLASHED", ignoreSurfaceVelocity: true },
    }),
    pending("j1-lift", "Jebnik 1 Lift off", altitudeTest(12, true)),
    pending("j1-alt", "Jebnik 1 Reach Altitude 3", altitudeTest(70_001)),
    pending("orbit", "Equatorial Orbit", {
      kind: "TestOrbit",
      fields: { body: "Kerbin" },
    }),
    pending("wp1", "Waypoint 1", { kind: "TestFlyThrough", fields: {} }),
    pending("wp2", "Waypoint 2", { kind: "TestFlyThrough", fields: {} }),
    pending("wp3", "Waypoint 3", { kind: "TestFlyThrough", fields: {} }),
    pending("sci", "Upper Atmosphere Sounding", {
      kind: "TestScienceExperiment",
      fields: {},
    }),
  ],
};

const objectives = planObjectives(CONTRACTS, MISSION);

/** Dawn of the Space Age after it ended on another branch: K-7 Landing Zone was never reached. */
const ENDED_OBJECTIVES = planObjectives(undefined, {
  ...MISSION,
  finished: true,
  succeeded: true,
});
const keyOf = (title: string) => {
  const found = objectives.find((o) => o.title === title);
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
const OFFERED_ALL = offeredObjectives(objectives, EMPTY.steps);
const OFFERED_FIRST = OFFERED_ALL.filter(
  (o) => o.objective.source.kind === "contract",
);
const plan = [
  "Reach an altitude of 70 km",
  "Orbit Kerbin",
  "Land on the Mun",
  "Fly by Duna",
  "Escape the atmosphere",
  "K-7 Reach Altitude",
  "Jebnik 1 Lift off",
  "K-7b Touchdown",
  "Reach 2000 m/s over the ground",
  "Collect a crew report",
  "Reach an altitude of 120 km",
].reduce((acc, title) => {
  const o = keyOf(title);
  const step =
    OFFERED_ALL.find((x) => x.objective.key === o.key)?.step ??
    o.mapping?.step ??
    manualStepForObjective(o);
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
  speed = 0,
  orbital = 0,
): CheckedRun["samples"][number] => ({
  t,
  body,
  flight: { altitudeAsl: altitude, surfaceSpeed: speed, orbitalSpeed: orbital },
  orbit: { apoapsis: altitude, periapsis },
});
const RUN: CheckedRun = {
  samples: [
    sample(0, 0, -600_000),
    sample(124, 70_500, -300_000),
    sample(300, 90_000, -100_000, "Kerbin", 2_100, 1_500),
    sample(612, 95_000, 82_000, "Kerbin", 0, 1_900),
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
    flagged: false,
  };
};

/** One card for the step added for an objective: before it carries the objective's row, and after. */
function card(
  title: string,
  withRow: boolean,
  flown?: "current" | "done" | "failed",
): ReactNode {
  const step = stepFor(title);
  const scored = scoredOf(step.id);
  return (
    <StepCard
      index={plan.steps.indexOf(step)}
      scored={
        flown === "done"
          ? { ...scored, status: { kind: "done", at: value("s", 412) } }
          : flown === "failed"
            ? { ...scored, status: { kind: "failed", at: value("s", 412) } }
            : scored
      }
      onDone={flown === "current" ? () => {} : undefined}
      current={flown === "current"}
      live={LIVE}
      planning
      objective={withRow ? checks.rows.get(step.id) : undefined}
    />
  );
}

/** The card for the step added for K-7 Landing Zone once the mission has ended without it. */
function endedCard(): ReactNode {
  const o = ENDED_OBJECTIVES.find((x) => x.title === "K-7 Landing Zone");
  if (!o) throw new Error("no ended objective");
  const step = {
    id: "ended",
    kind: "manual",
    inputs: { label: o.title },
    intents: [],
    objective: o.key,
  };
  const row = checkObjectives([o], [step], RUN).rows.get("ended");
  return (
    <StepCard
      index={4}
      scored={{
        ...scoredOf(plan.steps[0]?.id ?? ""),
        step,
        status: { kind: "failed", at: value("s", 412) },
      }}
      current={false}
      live={LIVE}
      planning
      objective={row}
    />
  );
}

/** A step the operator wrote, with no objective: it keeps its own Done button. */
function plainManual(flown: "current" | "done"): ReactNode {
  const step = {
    id: "plain",
    kind: "manual",
    inputs: { label: "Check antenna" },
    intents: [],
  };
  return (
    <StepCard
      index={10}
      scored={{
        ...scoredOf(plan.steps[0]?.id ?? ""),
        step,
        status:
          flown === "done"
            ? { kind: "done", at: value("s", 412) }
            : { kind: "current" },
      }}
      onDone={flown === "current" ? () => {} : undefined}
      current={flown === "current"}
      live={LIVE}
      planning
    />
  );
}

const cardScenario = (
  slug: string,
  title: string,
  caption: string,
  flown?: "current" | "done" | "failed",
) => ({
  slug,
  caption,
  before: card(title, false, flown),
  after: card(title, true, flown),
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
  {
    slug: "add-step-capped",
    caption:
      "Add step with a contract and the mission running: each group shows four lines of buttons, and the fourth line ends in a Show more button",
    before: (
      <AddStep
        kinds={[]}
        objectives={OFFERED_ALL}
        onAdd={() => {}}
        onAddObjective={() => {}}
      />
    ),
    after: (
      <AddStep
        kinds={[]}
        objectives={OFFERED_ALL}
        onAdd={() => {}}
        onAddObjective={() => {}}
      />
    ),
  },
  {
    slug: "add-step-expanded",
    caption:
      "The same Add step after Show more is pressed on each group: every button in place",
    before: (
      <AddStep
        kinds={[]}
        objectives={OFFERED_ALL}
        onAdd={() => {}}
        onAddObjective={() => {}}
      />
    ),
    after: (
      <AddStep
        kinds={[]}
        objectives={OFFERED_ALL}
        onAdd={() => {}}
        onAddObjective={() => {}}
      />
    ),
  },
  {
    slug: "add-step-scrolled",
    caption:
      "Add step as capped, scrolled to the bottom of its list: the Mission objectives group ends in its Show more button",
    before: (
      <AddStep
        kinds={[]}
        objectives={OFFERED_ALL}
        onAdd={() => {}}
        onAddObjective={() => {}}
      />
    ),
    after: (
      <AddStep
        kinds={[]}
        objectives={OFFERED_ALL}
        onAdd={() => {}}
        onAddObjective={() => {}}
      />
    ),
  },
  cardScenario(
    "row-mission-touchdown",
    "K-7b Touchdown",
    "A step added for the mission objective K-7b Touchdown, which has a condition and no step: a manual step labelled with the objective, its landed condition shown as the check with the predicted touchdown speed",
  ),
  cardScenario(
    "obj-step-pending",
    "K-7b Touchdown",
    "A step made from an objective the game tracks, being flown, the game's objective still open: no Done control; the mark is open and the value names the touchdown speed and the limit it is judged against",
    "current",
  ),
  cardScenario(
    "obj-step-reached-by-game",
    "Collect a crew report",
    "The same kind of step once the game marks its objective reached: the step is done with no press, the objective's mark filled",
    "done",
  ),
  {
    slug: "obj-step-mission-ended",
    caption:
      "A step for K-7 Landing Zone after the mission finished on another branch without reaching it: the step fails, the objective's mark a cross, and the plan moves on",
    before: endedCard(),
    after: endedCard(),
  },
  cardScenario(
    "obj-step-failed-by-game",
    "Fly by Duna",
    "A step whose objective the game marks failed: the step is failed, in the plan's failed-step style, the objective's mark a cross, and the plan moves on",
    "failed",
  ),
  {
    slug: "plain-manual-before",
    caption:
      "A plain Manual step the operator wrote, being flown: it has no objective, so it keeps its Done button",
    before: plainManual("current"),
    after: plainManual("current"),
  },
  {
    slug: "plain-manual-after",
    caption:
      "The same Manual step after Done is pressed: the button is gone and the step's own Done badge and time are all that is left",
    before: plainManual("done"),
    after: plainManual("done"),
  },
  cardScenario(
    "value-altitude-miss",
    "Reach an altitude of 120 km",
    "A value that names its figures: the run's peak altitude and the altitude the objective needs",
  ),
  cardScenario(
    "value-speed-miss",
    "Reach 2000 m/s over the ground",
    "A value that names its figures: the run's peak speed and the speed the objective needs (the game's speed here is the orbital speed above the air)",
  ),
  cardScenario(
    "row-contract-no-step",
    "Reach 2000 m/s over the ground",
    "A step added for a contract objective with a speed condition and no step: a manual step, its condition shown as the check",
  ),
  {
    slug: "compare-widget",
    caption:
      "The Objectives widget's row for K-7b Touchdown (before) beside the step card's objective line for it (after): same mark, same spacing, same order, with the Objective tag in front and the value at the end",
    before: (
      <ObjectivesSection
        items={
          [
            {
              id: "t",
              title: "K-7b Touchdown",
              state: "pending",
              source: "Dawn of the Space Age",
            },
          ] as never
        }
      />
    ),
    after: card("K-7b Touchdown", true, "current"),
  },
  cardScenario(
    "row-mission-altitude",
    "K-7 Reach Altitude",
    "A wait for an altitude, added for the mission objective K-7 Reach Altitude (5000 m): the predicted time it is met",
  ),
  cardScenario(
    "row-mission-manual",
    "Jebnik 1 Lift off",
    "A step added for Jebnik 1 Lift off, a radar altitude the plan does not predict: a manual step the operator marks done",
  ),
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
