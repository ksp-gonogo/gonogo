/**
 * Standalone probe for the Flight Plan's contract objective states: the Add
 * step group, a step card's rows and the plan header count, each as it is
 * without objectives and with them. The driver is `render-objectives`.
 */
import { registerStockBodies } from "@ksp-gonogo/core";
import { value } from "@ksp-gonogo/sitrep-sdk";
import { Card, Stack, Text } from "@ksp-gonogo/ui-kit";
import type { ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import "../../src/FlightPlan/coreSteps";
import { AddStep } from "../../src/FlightPlan/editor";
import type { ObjectiveRow } from "../../src/FlightPlan/objectiveChecks";
import type { PlanObjective } from "../../src/FlightPlan/objectives";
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

const scoredStep = (
  kind: string,
  inputs: Record<string, number | string>,
): ScoredStep => ({
  step: { id: kind, kind, inputs, intents: [] },
  status: { kind: "unscored" },
  intents: [],
  flagged: false,
});

const objective = (
  key: string,
  title: string,
  step: PlanObjective["mapping"],
  optional = false,
): PlanObjective => ({
  key,
  contract: "Reach space",
  objective: { title, children: [] },
  state: "incomplete",
  optional,
  mapping: step,
});

const OFFERED = [
  objective("1:0", "Reach an altitude of 70 km", {
    condition: { kind: "body", body: "Kerbin" },
    step: {
      kind: "wait-altitude",
      inputs: { altitude: 70_000, direction: "rising" },
    },
  }),
  objective(
    "1:1",
    "Enter orbit of Kerbin",
    {
      condition: { kind: "body", body: "Kerbin" },
      step: {
        kind: "reach-orbit",
        inputs: { body: "Kerbin", periapsis: 80_000 },
      },
    },
    true,
  ),
  objective("3:0", "Collect science from space", undefined, true),
  objective("2:0", "Land on the Mun", {
    condition: { kind: "landed", body: "Mun" },
    step: { kind: "land", inputs: { on: "Mun" } },
  }),
].map((objective) => ({
  objective,
  step: objective.mapping?.step ?? { kind: "manual", inputs: {} },
  manual: objective.mapping === undefined,
}));

const row = (
  key: string,
  title: string,
  result: ObjectiveRow["result"],
  optional = false,
): ObjectiveRow => ({ key, title, optional, result });

function Card1({
  kind,
  inputs,
  rows,
}: {
  kind: string;
  inputs: Record<string, number | string>;
  rows?: readonly ObjectiveRow[];
}) {
  return (
    <StepCard
      index={1}
      scored={scoredStep(kind, inputs)}
      current={false}
      live={LIVE}
      planning
      objectives={rows}
    />
  );
}

const ALTITUDE = { altitude: 70_000, direction: "rising" } as const;
const ORBIT = { body: "Kerbin", periapsis: 80_000 } as const;

const SCENARIOS: Array<{
  slug: string;
  caption: string;
  before: ReactNode;
  after: ReactNode;
}> = [
  {
    slug: "add-step",
    caption: "Add step: the Contract objectives group",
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
        objectives={OFFERED}
        onAdd={() => {}}
        onAddObjective={() => {}}
      />
    ),
  },
  {
    slug: "row-met",
    caption: "Step card: an objective the prediction meets, with the time",
    before: <Card1 kind="wait-altitude" inputs={ALTITUDE} />,
    after: (
      <Card1
        kind="wait-altitude"
        inputs={ALTITUDE}
        rows={[
          row("1:0", "Reach an altitude of 70 km", {
            kind: "met",
            at: value("s", 124),
          }),
        ]}
      />
    ),
  },
  {
    slug: "row-misses",
    caption: "Step card: an objective the prediction misses",
    before: <Card1 kind="reach-orbit" inputs={ORBIT} />,
    after: (
      <Card1
        kind="reach-orbit"
        inputs={ORBIT}
        rows={[row("1:1", "Enter orbit of Kerbin", { kind: "missed" }, true)]}
      />
    ),
  },
  {
    slug: "row-game-state",
    caption: "Step card: objectives the game already has complete or failed",
    before: <Card1 kind="reach-orbit" inputs={ORBIT} />,
    after: (
      <Card1
        kind="reach-orbit"
        inputs={ORBIT}
        rows={[
          row("3:0", "Launch a vessel", { kind: "complete" }),
          row("3:1", "Recover the vessel", { kind: "failed" }),
        ]}
      />
    ),
  },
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
