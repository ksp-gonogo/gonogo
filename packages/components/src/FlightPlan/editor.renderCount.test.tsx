import { CORE_UPLINK_CLIENT } from "@ksp-gonogo/core";
import { value } from "@ksp-gonogo/sitrep-sdk";
import { act, render, screen } from "@ksp-gonogo/test-utils";
import { ModalProvider } from "@ksp-gonogo/ui-kit";
import { describe, expect, it } from "vitest";
import { setupStreamFixture } from "../test/setupStreamFixture";
import { PlanEditor } from "./editor";
import type { FlightPlan } from "./plan";
import { savePlan } from "./planStore";
import type { PlanLive, ScoredPlan } from "./scoring";

let rowRenders = 0;

CORE_UPLINK_CLIENT.registerContribution({
  id: "test-row-render-count",
  contributes: "flight-plan.step-figures",
  compute: () => [
    {
      step: "wait",
      subject: "test.row",
      series: [
        {
          id: "test.row",
          label: "Test row",
          source: { topic: "comms.delay", field: "oneWaySeconds" },
        },
      ],
      unit: "s",
      row: {
        /* Read each time the step's row is drawn, so the reads count its draws. */
        get label() {
          rowRenders += 1;
          return "Count";
        },
        readout: "last" as const,
      },
    },
  ],
});

const STEP = {
  id: "w1",
  kind: "wait",
  inputs: { until: "time elapsed", duration: 600 as never },
};
const PLAN: FlightPlan = {
  id: "rows",
  name: "Rows",
  reserve: 0.1,
  steps: [STEP],
};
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
/** A new scoring of the plan each call, with the same figures. */
const scoredAgain = (): ScoredPlan => ({
  steps: [{ step: { ...STEP }, status: { kind: "unscored" }, flagged: false }],
  current: undefined,
  state: { kind: "unknown" },
  need: undefined,
  left: undefined,
  margin: undefined,
  reserve: value("m/s", 0),
});

describe("a step row in the plan editor", () => {
  it("is not drawn again when the plan around it is scored again to the same figures and the flight read again", async () => {
    savePlan(PLAN);
    const fixture = setupStreamFixture({ pinnedUt: 0, suspendFrames: true });
    const tree = (scored: ScoredPlan) => (
      <fixture.Provider>
        <ModalProvider>
          <PlanEditor plan={PLAN} scored={scored} live={{ ...LIVE }} />
        </ModalProvider>
      </fixture.Provider>
    );
    const { rerender } = render(tree(scoredAgain()));
    await screen.findByText("Count");
    await act(async () => {});
    const settled = rowRenders;
    expect(settled).toBeGreaterThan(0);

    rerender(tree(scoredAgain()));
    rerender(tree(scoredAgain()));
    await act(async () => {});

    expect(rowRenders).toBe(settled);
  });
});
