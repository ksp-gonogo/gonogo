import { CORE_UPLINK_CLIENT } from "@ksp-gonogo/core";
import { value } from "@ksp-gonogo/sitrep-sdk";
import { render, screen } from "@ksp-gonogo/test-utils";
import { describe, expect, it } from "vitest";
import "./coreFigures";
import type { PlanPhase } from "./phases";
import type { PlanStep } from "./plan";
import { PlannedStepCard } from "./plannedStep";
import type { PlanLive } from "./scoring";

CORE_UPLINK_CLIENT.registerContribution({
  id: "test-planned-step-meters",
  contributes: "flight-plan.step-meters",
  compute: () => [
    {
      step: "*",
      label: "Out of reach",
      value: "",
      valueFor: (stretch) =>
        stretch.to > stretch.from
          ? `${stretch.to - stretch.from} s`
          : undefined,
    },
  ],
});

const stretchOf = (step: PlanStep, to: number, unmet?: true): PlanPhase => ({
  stepId: step.id,
  kind: step.kind,
  label: step.kind,
  from: 0,
  to,
  ...(unmet ? { unmet } : {}),
});

function opens(step: PlanStep, phase: PlanPhase | undefined) {
  const { container, unmount } = render(
    <PlannedStepCard
      phase={phase}
      index={0}
      scored={{ step, status: { kind: "unscored" }, flagged: false }}
      current={false}
      live={{} as PlanLive}
      planning
    />,
  );
  const control = screen.queryByRole("button", { name: "Open step 1 figures" });
  const focusable = container.querySelectorAll("button:not(:disabled)").length;
  unmount();
  expect(focusable).toBe(control ? 1 : 0);
  return control !== null;
}

const stage: PlanStep = { id: "s", kind: "stage", inputs: {} };
const launch: PlanStep = {
  id: "l",
  kind: "launch",
  inputs: { heading: value("°", 90) },
};

describe("the control that opens a planned step", () => {
  it("is left off a step with nothing to show, met or not", () => {
    expect(opens(stage, stretchOf(stage, 0))).toBe(false);
    expect(opens(stage, stretchOf(stage, 0, true))).toBe(false);
    expect(opens(stage, undefined)).toBe(false);
  });

  it("is there on the same step once a reading has something to say of it", () => {
    expect(opens(stage, stretchOf(stage, 60))).toBe(true);
  });

  it("is there on a step with charts, with or without a prediction to draw them over", () => {
    expect(opens(launch, stretchOf(launch, 60))).toBe(true);
    expect(opens(launch, undefined)).toBe(true);
  });

  it("is there on a transfer, which shows its arrival, and not on a take-off with no prediction", () => {
    const to: PlanStep = { id: "t", kind: "transfer", inputs: { to: "Mun" } };
    const off: PlanStep = { id: "o", kind: "take-off", inputs: {} };
    expect(opens(to, undefined)).toBe(true);
    expect(opens(off, undefined)).toBe(false);
  });
});
