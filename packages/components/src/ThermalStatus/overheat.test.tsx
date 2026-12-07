import { DashboardItemContext } from "@ksp-gonogo/core";
import { type LiveRun, setLiveRun } from "@ksp-gonogo/sitrep-sdk/spine";
import { act, render, waitFor } from "@ksp-gonogo/test-utils";
import { visibleText } from "@ksp-gonogo/ui-kit/testing";
import { afterEach, describe, expect, it } from "vitest";
import { setupStreamFixture } from "../test/setupStreamFixture";
import { ThermalStatusComponent } from "./index";
import { nextOverheat } from "./useOverheat";

const RE_ENTRY = {
  hottestPart: {
    skinTemp: 1450,
    skinMaxTemp: 2273.15,
    name: "Heat Shield (2.5m)",
  },
  maxInternalTempRatio: 0.64,
  heatShieldTemp: 1450,
  heatShieldFlux: 812,
};

/** A live run from UT 1000 to 1200 with a part overheating at each of `at`. */
function overheatsAt(...at: number[]): LiveRun {
  return {
    startUt: 1000,
    endUt: 1200,
    endReason: "one orbit ahead",
    gaps: [],
    events: at.map((ut, n) => ({
      kind: "condition" as const,
      ut,
      text: n === 0 ? "Mk1 Command Pod overheats" : "Mk16 Parachute overheats",
      condition: "overheat",
    })),
    stateAt: () => undefined,
    spreadAt: () => undefined,
  };
}

afterEach(() => {
  setLiveRun(undefined);
});

function mount(instanceId: string, h = 7) {
  const fixture = setupStreamFixture({ pinnedUt: 1000, suspendFrames: true });
  const rendered = render(
    <fixture.Provider>
      <DashboardItemContext.Provider value={{ instanceId }}>
        <ThermalStatusComponent id={instanceId} w={8} h={h} />
      </DashboardItemContext.Provider>
    </fixture.Provider>,
  );
  act(() => {
    fixture.emit("vessel.thermal", RE_ENTRY, {
      validAt: 1000,
      deliveredAt: 1000,
    });
  });
  return rendered.container;
}

describe("ThermalStatus: the live run's predicted overheat", () => {
  it("names the first part the run has overheating and how long until it does", async () => {
    setLiveRun(overheatsAt(1042, 1100));
    const container = mount("therm-overheat");
    await waitFor(() =>
      expect(visibleText(container)).toContain("Mk1 Command Pod overheats"),
    );
    expect(visibleText(container)).toContain("in 42s");
    expect(visibleText(container)).not.toContain("Mk16 Parachute");
  });

  it("draws no overheat row when the run has none ahead", async () => {
    setLiveRun(overheatsAt());
    const container = mount("therm-no-overheat");
    await waitFor(() =>
      expect(visibleText(container)).toContain("Heat Shield (2.5m)"),
    );
    expect(visibleText(container)).not.toContain("overheats");
  });

  it("skips an overheat the craft is already past", () => {
    expect(nextOverheat(overheatsAt(990, 1100), 1000)?.text).toBe(
      "Mk16 Parachute overheats",
    );
    expect(nextOverheat(overheatsAt(990), 1000)).toBeUndefined();
    expect(nextOverheat(undefined, 1000)).toBeUndefined();
  });
});
