import { DashboardItemContext } from "@ksp-gonogo/core";
import { Quality, Situation } from "@ksp-gonogo/sitrep-sdk";
import {
  clearReckoners,
  type LiveRun,
  type LiveRunOutcome,
  registerCoreReckoners,
  setLiveRun,
} from "@ksp-gonogo/sitrep-sdk/spine";
import { act, render, screen } from "@ksp-gonogo/test-utils";
import {
  expectNoA11yViolations,
  visibleText,
} from "@ksp-gonogo/ui-kit/testing";
import { describe, expect, it } from "vitest";
import { ANALYTIC_UNBOUNDED_HORIZON } from "../test/orbitHorizon";
import { setupStreamFixture } from "../test/setupStreamFixture";
import { ManeuverPlannerComponent } from "./index";

/**
 * A craft comes down on water with the signal gone a moment before: the last
 * orbit is held, the prediction has ended at the surface, and the reading that
 * says where the craft now rests has not arrived yet.
 */

const NOW = 1_000_000;
const ENDED = NOW - 1;

const IMPACT: LiveRunOutcome = {
  kind: "impact",
  ut: ENDED,
  latitude: 0,
  longitude: 0,
  speed: 6,
};

function endedRun(over: Partial<LiveRun>): LiveRun {
  return {
    startUt: NOW - 60,
    endUt: ENDED,
    endReason: "the craft reaches the ground",
    gaps: [],
    events: [],
    stateAt: (ut) =>
      ut > ENDED
        ? undefined
        : {
            altitudeAsl: 0,
            orbitalSpeed: 175,
            referenceBodyIndex: 1,
            sma: 320_000,
            ecc: 0.9,
            inc: 0,
            lan: 0,
            argPe: 0,
            meanAnomalyAtEpoch: 3,
            mu: 3.5316e12,
          },
    spreadAt: () => undefined,
    ...over,
  };
}

/* Each mount sets the run and the models it needs. Clearing them after a test would redraw the planner while it is still mounted. */
async function mountInTheGap(run: LiveRun) {
  clearReckoners();
  registerCoreReckoners();
  setLiveRun(run);
  const fixture = setupStreamFixture({ pinnedUt: NOW, suspendFrames: true });
  const view = render(
    <fixture.Provider>
      <DashboardItemContext.Provider value={{ instanceId: "mnv-gap" }}>
        <ManeuverPlannerComponent id="mnv-gap" config={{}} />
      </DashboardItemContext.Provider>
    </fixture.Provider>,
  );
  const meta = { validAt: NOW - 30, deliveredAt: NOW - 30 };
  act(() => {
    fixture.emit("trackingStation.bodies", {
      bodies: [{ index: 1, name: "Kerbin", radius: 600_000 }],
    });
    fixture.emit("vessel.identity", {
      vesselId: "capsule",
      situation: Situation.Flying,
      parentBodyIndex: 1,
      launchUt: null,
    });
    fixture.emit(
      "vessel.orbit",
      {
        referenceBodyIndex: 1,
        sma: 320_000,
        ecc: 0.9,
        inc: 0,
        lan: 0,
        argPe: 0,
        meanAnomalyAtEpoch: 3,
        epoch: NOW - 30,
        mu: 3.5316e12,
        horizon: ANALYTIC_UNBOUNDED_HORIZON,
      },
      { ...meta, quality: Quality.Loaded },
    );
  });
  act(() => {
    fixture.store.setTransportConnected(false);
    fixture.store.beginFrame();
  });
  await act(async () => {});
  return view;
}

describe("ManeuverPlanner between a splashdown and the reading that says so", () => {
  it("says the path met the surface, marked as modelled", async () => {
    const { container } = await mountInTheGap(endedRun({ outcome: IMPACT }));

    expect(screen.getByText("Meets the surface")).toBeInTheDocument();
    expect(visibleText(container)).not.toContain("Awaiting orbit telemetry");
    expect(
      container.querySelector('[data-reckoning-mark="modelled"]'),
    ).toBeInTheDocument();
    await expectNoA11yViolations(container);
  });

  it("keeps waiting when the prediction ended for want of time", async () => {
    const { container } = await mountInTheGap(
      endedRun({ endsForWantOfTime: true }),
    );

    expect(visibleText(container)).toContain("Awaiting orbit telemetry");
    expect(screen.queryByText("Meets the surface")).toBeNull();
  });

  it("keeps waiting when the prediction left the craft in orbit", async () => {
    const { container } = await mountInTheGap(
      endedRun({
        outcome: {
          kind: "orbit",
          ut: ENDED,
          apoapsis: 80_000,
          periapsis: 75_000,
          inclination: 0,
        },
      }),
    );

    expect(visibleText(container)).toContain("Awaiting orbit telemetry");
    expect(screen.queryByText("Meets the surface")).toBeNull();
  });
});
