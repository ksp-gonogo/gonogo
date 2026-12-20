import { DashboardItemContext } from "@ksp-gonogo/core";
import {
  clearReckoners,
  registerCoreReckoners,
} from "@ksp-gonogo/sitrep-sdk/spine";
import { act, render } from "@ksp-gonogo/test-utils";
import { visibleText } from "@ksp-gonogo/ui-kit/testing";
import { beforeAll, describe, expect, it } from "vitest";
import { ANALYTIC_UNBOUNDED_HORIZON } from "../test/orbitHorizon";
import { setupStreamFixture } from "../test/setupStreamFixture";
import { ManeuverPlannerComponent } from "./index";
import { wideTileForTests } from "./wideTile";

wideTileForTests();

// The models the app ships, with no live run flown, in place of the stand-ins the suite setup registers.
beforeAll(() => {
  clearReckoners();
  registerCoreReckoners();
});

const NOTICE = "Awaiting orbit telemetry";
const SAMPLES = 200;
/** Seconds between orbit samples, and the frames a screen draws across each. */
const SAMPLE_PERIOD = 0.25;
const FRAMES_PER_SAMPLE = 4;

/**
 * A loaded craft coasting in a stable orbit with no live run flown: the
 * countdowns are the game's own, true at each sample, and the view time runs
 * on between one sample and the next.
 */
describe("ManeuverPlanner between orbit samples", () => {
  it("keeps the preview up on every frame of 200 samples", async () => {
    const fixture = setupStreamFixture({ suspendFrames: true });
    const { container } = render(
      <fixture.Provider>
        <DashboardItemContext.Provider value={{ instanceId: "mnv-between" }}>
          <ManeuverPlannerComponent id="mnv-between" config={{}} />
        </DashboardItemContext.Provider>
      </fixture.Provider>,
    );

    const start = 1_000_000;
    let shown = 0;
    let dropped = 0;
    for (let i = 0; i < SAMPLES; i++) {
      const ut = start + i * SAMPLE_PERIOD;
      const meta = { validAt: ut, deliveredAt: ut };
      await act(async () => {
        fixture.emit(
          "trackingStation.bodies",
          { bodies: [{ index: 1, name: "Kerbin", radius: 600000 }] },
          meta,
        );
        fixture.emit(
          "vessel.orbit",
          {
            referenceBodyIndex: 1,
            sma: 700000,
            ecc: 0.01,
            inc: 0,
            lan: 0,
            argPe: 0,
            meanAnomalyAtEpoch: 0,
            epoch: start,
            mu: 3.5316e12,
            timeToAp: 900 - i * SAMPLE_PERIOD,
            timeToPe: 1800 - i * SAMPLE_PERIOD,
            horizon: ANALYTIC_UNBOUNDED_HORIZON,
          },
          meta,
        );
      });
      for (let frame = 0; frame < FRAMES_PER_SAMPLE; frame++) {
        const now = ut + (frame * SAMPLE_PERIOD) / FRAMES_PER_SAMPLE;
        await act(async () => {
          fixture.wall.advanceBy(SAMPLE_PERIOD / FRAMES_PER_SAMPLE);
          // Another Topic the screen reads carries the view time on.
          fixture.emit(
            "trackingStation.bodies",
            { bodies: [{ index: 1, name: "Kerbin", radius: 600000 }] },
            { validAt: now, deliveredAt: now },
          );
        });
        if (visibleText(container).includes(NOTICE)) dropped++;
        else shown++;
      }
    }

    expect({ shown, dropped }).toEqual({
      shown: SAMPLES * FRAMES_PER_SAMPLE,
      dropped: 0,
    });
  });
});
