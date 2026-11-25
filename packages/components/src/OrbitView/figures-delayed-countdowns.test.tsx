import { DashboardItemContext } from "@ksp-gonogo/core";
import { Quality } from "@ksp-gonogo/sitrep-sdk";
import { setLiveRun } from "@ksp-gonogo/sitrep-sdk/spine";
import { orbitLiveRun } from "@ksp-gonogo/sitrep-sdk/testing";
import { act, render, waitFor } from "@ksp-gonogo/test-utils";
import { afterEach, describe, expect, it } from "vitest";
import { ANALYTIC_UNBOUNDED_HORIZON } from "../test/orbitHorizon";
import { setupStreamFixture } from "../test/setupStreamFixture";
import { OrbitViewComponent } from "./index";

const UT_NOW = 1_000_000;
const OWLT = 240;

afterEach(() => setLiveRun(undefined));

describe("Orbit View figures under signal delay", () => {
  it("counts to each apsis with the conic's figure for the craft's present alone, marked as modelled", async () => {
    const fixture = setupStreamFixture({
      delaySeconds: OWLT,
      suspendFrames: true,
    });
    const { container } = render(
      <fixture.Provider>
        <DashboardItemContext.Provider value={{ instanceId: "orbit-delay" }}>
          <OrbitViewComponent id="orbit-delay" w={9} h={18} />
        </DashboardItemContext.Provider>
      </fixture.Provider>,
    );
    /* The live run states the orbit at the instant on screen, which is not the instant its model is asked at. */
    setLiveRun(
      orbitLiveRun({
        referenceBodyIndex: 1,
        sma: 700_000,
        ecc: 0.1,
        inc: 0,
        lan: 0,
        argPe: 0,
        meanAnomalyAtEpoch: 0,
        epoch: UT_NOW - OWLT,
        mu: 3.5316e12,
      }),
    );
    act(() => {
      fixture.emit(
        "vessel.orbit",
        {
          referenceBodyIndex: 1,
          sma: 700_000,
          ecc: 0.1,
          inc: 0,
          lan: 0,
          argPe: 0,
          mu: 3.5316e12,
          horizon: ANALYTIC_UNBOUNDED_HORIZON,
          meanAnomalyAtEpoch: 0,
          epoch: UT_NOW - OWLT,
        },
        {
          validAt: UT_NOW - OWLT,
          deliveredAt: UT_NOW,
          quality: Quality.OnRails,
        },
      );
    });

    await waitFor(() =>
      expect(container.querySelectorAll("[data-held]").length).toBeGreaterThan(
        1,
      ),
    );
    for (const figure of container.querySelectorAll("[data-held]")) {
      expect(figure.querySelector("[data-held-mark]")).not.toBeNull();
    }
    expect(container.querySelector("[data-modelled-alongside]")).toBeNull();
  });
});
