import { DashboardItemContext } from "@ksp-gonogo/core";
import { setLiveRun } from "@ksp-gonogo/sitrep-sdk/spine";
import { act, render, waitFor } from "@ksp-gonogo/test-utils";
import { visibleText } from "@ksp-gonogo/ui-kit/testing";
import { afterEach, describe, expect, it } from "vitest";
import { setupStreamFixture } from "../test/setupStreamFixture";
import { heatingRun } from "./__fixtures__/heatingRun";
import { ThermalStatusComponent } from "./index";

/* The record a Mk1 pod sent at 55 km going down shield first, the last before its battery ran out. */
const LAST_REPORT = {
  maxSkinTempRatio: 0.3696700592411281,
  maxInternalTempRatio: 0.2276279269179386,
  hottestPart: {
    internalTemp: 318.679097685114,
    maxTemp: 1400,
    skinTemp: 421.3403990868046,
    skinMaxTemp: 2400,
    name: "Mk1-3 Command Pod",
    id: "3040534445",
  },
  heatShieldTemp: 321.9815670105069,
  heatShieldFlux: 410.32258675758,
  hottestEngineTemp: null,
  hottestEngineMaxTemp: null,
  hottestEngineTempRatio: null,
  anyEnginesOverheating: null,
};

/* What the run says of the same descent: the shield's peak flux 160 s on, and a skin close to its limit that the last report never saw. */
const BLACKOUT = heatingRun([
  [
    1000,
    {
      maxSkinTempRatio: 0.37,
      maxInternalTempRatio: 0.23,
      heatShieldTemp: 322,
      heatShieldFlux: 410,
    },
  ],
  [
    1160,
    {
      maxSkinTempRatio: 0.95,
      maxInternalTempRatio: 0.3,
      heatShieldTemp: 378,
      heatShieldFlux: 1826,
    },
  ],
  [
    1400,
    {
      maxSkinTempRatio: 0.2,
      maxInternalTempRatio: 0.3,
      heatShieldTemp: 370,
      heatShieldFlux: 0,
    },
  ],
]);

const unmounts: Array<() => void> = [];
afterEach(() => {
  for (const unmount of unmounts) unmount();
  unmounts.length = 0;
  setLiveRun(undefined);
});

function mount() {
  const fixture = setupStreamFixture({ pinnedUt: 1000, suspendFrames: true });
  const { container, unmount } = render(
    <fixture.Provider>
      <DashboardItemContext.Provider value={{ instanceId: "therm-blackout" }}>
        <ThermalStatusComponent id="therm-blackout" w={8} h={7} />
      </DashboardItemContext.Provider>
    </fixture.Provider>,
  );
  unmounts.push(unmount);
  act(() => {
    fixture.emit("vessel.thermal", LAST_REPORT, {
      validAt: 1000,
      deliveredAt: 1000,
    });
  });
  return { fixture, container };
}

/** The craft goes quiet, and its clock runs on `seconds` into the blackout. */
function blackout(
  fixture: ReturnType<typeof setupStreamFixture>,
  seconds: number,
) {
  act(() => {
    fixture.store.setTransportConnected(false);
    fixture.store.beginFrame();
  });
  act(() => {
    fixture.scrubTo(1000 + seconds);
  });
}

describe("Thermal Status through a re-entry blackout", () => {
  it("draws the run's heating at the peak, marked modelled, and the band it predicts", async () => {
    setLiveRun(BLACKOUT);
    const { fixture, container } = mount();
    await waitFor(() =>
      expect(visibleText(container)).toContain("Mk1-3 Command Pod"),
    );
    blackout(fixture, 160);
    await waitFor(() => expect(visibleText(container)).toContain("95%"));
    expect(visibleText(container)).toContain("flux 1.8 MW");
    expect(visibleText(container)).toContain("104.9");
    expect(visibleText(container).toLowerCase()).toContain("hot");
    expect(
      container.querySelectorAll('[data-reckoning-mark="modelled"]').length,
    ).toBeGreaterThanOrEqual(3);
    await act(async () => {});
  });

  it("holds the last report with no run, and withholds the band", async () => {
    const { fixture, container } = mount();
    await waitFor(() =>
      expect(visibleText(container)).toContain("Mk1-3 Command Pod"),
    );
    blackout(fixture, 160);
    await waitFor(() =>
      expect(container.querySelector("[data-held]")).not.toBeNull(),
    );
    expect(visibleText(container)).toContain("148.2");
    expect(visibleText(container)).not.toContain("95%");
    expect(
      container.querySelector('[data-reckoning-mark="modelled"]'),
    ).toBeNull();
    await act(async () => {});
  });
});
