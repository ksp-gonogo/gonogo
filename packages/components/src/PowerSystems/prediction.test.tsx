import "./chargeRate";
import { clearActionHandlers, DashboardItemContext } from "@ksp-gonogo/core";
import {
  setLiveRun,
  TelemetryOverlayProvider,
} from "@ksp-gonogo/sitrep-sdk/spine";
import { act, render, waitFor } from "@ksp-gonogo/test-utils";
import { visibleText } from "@ksp-gonogo/ui-kit/testing";
import { afterEach, describe, expect, it } from "vitest";
import { setupStreamFixture } from "../test/setupStreamFixture";
import { chargeRun } from "./__fixtures__/chargeRun";
import { PowerSystemsComponent } from "./index";

/** A crewed pod with nothing but its battery: no part reports a flow. */
function batteryOnly(amount: number) {
  return {
    parts: [
      {
        id: "1",
        name: "mk1pod",
        title: "Mk1 Command Pod",
        position: { x: 0, y: 0, z: 0 },
        bounds: { size: { x: 1, y: 1, z: 1 } },
        dryMass: 0.8,
        inverseStage: 0,
        maxTemp: 1200,
        category: "Pods",
        modules: [],
        isRobotics: false,
        isPowerRelated: false,
        resources: { ElectricCharge: { amount, maxAmount: 140 } },
        moduleStates: [],
      },
    ],
  };
}

/** Reports observed at the UT the fixture pins its clock to. */
const AT_1000 = { validAt: 1000, deliveredAt: 1000 };

const unmounts: Array<() => void> = [];
afterEach(() => {
  for (const unmount of unmounts) unmount();
  unmounts.length = 0;
  setLiveRun(undefined);
  clearActionHandlers();
});

function mount(size: { w: number; h: number } = { w: 8, h: 12 }) {
  const fixture = setupStreamFixture({ pinnedUt: 1000, suspendFrames: true });
  const { container, unmount } = render(
    <fixture.Provider>
      <DashboardItemContext.Provider value={{ instanceId: "power-predict" }}>
        <PowerSystemsComponent id="power-predict" w={size.w} h={size.h} />
      </DashboardItemContext.Provider>
    </fixture.Provider>,
  );
  unmounts.push(unmount);
  return { fixture, container };
}

/** The craft's own clock, which runs on while the stream is cut. */
function later(
  fixture: ReturnType<typeof setupStreamFixture>,
  seconds: number,
) {
  act(() => {
    fixture.wall.advanceBy(seconds);
    fixture.emitFrame();
  });
}

function cut(fixture: ReturnType<typeof setupStreamFixture>) {
  act(() => {
    fixture.store.setTransportConnected(false);
    fixture.store.beginFrame();
  });
}

/** A run from the pinned UT in which the charge falls in a straight line from `amount` and is gone `seconds` later. */
function drainsIn(amount: number, seconds: number) {
  setLiveRun(
    chargeRun(
      [
        [1000, amount],
        [1000 + seconds, 0],
        [1000 + seconds + 5000, 0],
      ],
      { emptyAt: [1000 + seconds] },
    ),
  );
}

describe("PowerSystems reads the end of the charge from the live run", () => {
  it("gives a battery-only craft its net rate and the run's time to empty", async () => {
    drainsIn(18, 450);
    const { fixture, container } = mount();
    act(() => {
      fixture.emit("vessel.parts", batteryOnly(18), AT_1000);
      fixture.emit("parts.power", { netChargeRateEc: -0.04 }, AT_1000);
    });
    await waitFor(() => expect(visibleText(container)).toMatch(/Empty in 7/i));
    expect(visibleText(container)).toContain("-0.04");
  });

  it("says the charge runs out in the shadow ahead while the measured net rate is a surplus", async () => {
    setLiveRun(
      chargeRun(
        [
          [1000, 140],
          [1600, 140],
          [1635, 0],
          [3000, 0],
        ],
        { emptyAt: [1635] },
      ),
    );
    const { fixture, container } = mount();
    act(() => {
      fixture.emit("vessel.parts", batteryOnly(140), AT_1000);
      fixture.emit("parts.power", { netChargeRateEc: 1 }, AT_1000);
    });
    await waitFor(() =>
      expect(visibleText(container)).toMatch(/Empty in 10 ?m/i),
    );
    expect(visibleText(container)).toContain("+1");
    expect(visibleText(container)).not.toMatch(/Charging/);
  });

  it("draws no time to empty from the live run beside a charging plan's figures", async () => {
    /* The live craft's run has the charge gone 450 s on; the plan on screen is charging. */
    drainsIn(18, 450);
    const live = setupStreamFixture({ pinnedUt: 1000, suspendFrames: true });
    const plan = setupStreamFixture({ pinnedUt: 1000, suspendFrames: true });
    /* The plan's provider is mounted on its own so its store takes what its client is sent. */
    const { container, unmount } = render(
      <>
        <plan.Provider>{null}</plan.Provider>
        <live.Provider>
          <TelemetryOverlayProvider
            overlay={{
              mode: "planning",
              topics: ["vessel.parts", "parts.power"],
              wholeCraft: true,
              client: plan.client,
              store: plan.store,
            }}
          >
            <DashboardItemContext.Provider
              value={{ instanceId: "power-predict" }}
            >
              <PowerSystemsComponent id="power-predict" w={8} h={12} />
            </DashboardItemContext.Provider>
          </TelemetryOverlayProvider>
        </live.Provider>
      </>,
    );
    unmounts.push(unmount);
    act(() => {
      /* The live game goes on sending what the provider itself listens to, which is what moves the live clock. */
      live.emit("time.warp", { warpRate: 1, paused: false }, AT_1000);
      plan.emit("vessel.parts", batteryOnly(140), AT_1000);
      plan.emit("parts.power", { netChargeRateEc: 0.22 }, AT_1000);
      live.emitFrame();
      plan.emitFrame();
    });
    await waitFor(() => expect(visibleText(container)).toContain("+0.22"));
    expect(visibleText(container)).not.toMatch(/Empty in/i);
  });

  it("states no time to empty with no live run, whatever the measured rate", async () => {
    const { fixture, container } = mount();
    act(() => {
      fixture.emit("vessel.parts", batteryOnly(18), AT_1000);
      fixture.emit("parts.power", { netChargeRateEc: -0.04 }, AT_1000);
    });
    await waitFor(() => expect(visibleText(container)).toContain("-0.04"));
    expect(visibleText(container)).not.toMatch(/Empty in/i);
  });

  it("draws no no-flow line and no empty producer or consumer list when only the net is measured", async () => {
    drainsIn(80, 800);
    const { fixture, container } = mount();
    act(() => {
      fixture.emit("vessel.parts", batteryOnly(80), AT_1000);
      fixture.emit("parts.power", { netChargeRateEc: -0.1 }, AT_1000);
    });
    await waitFor(() => expect(visibleText(container)).toMatch(/Empty in/i));
    expect(visibleText(container)).not.toMatch(/No active/);
    expect(visibleText(container)).not.toMatch(/Nothing (producing|consuming)/);
  });

  it("reads a store at zero as empty", async () => {
    const { fixture, container } = mount();
    act(() => {
      fixture.emit("vessel.parts", batteryOnly(0), AT_1000);
      fixture.emit("parts.power", { netChargeRateEc: null }, AT_1000);
    });
    await waitFor(() => expect(visibleText(container)).toMatch(/Empty/));
    expect(visibleText(container)).not.toMatch(/Empty in/i);
  });

  it("carries a held report forward on the run and marks the figures held and modelled", async () => {
    drainsIn(31.2, 780);
    const { fixture, container } = mount();
    act(() => {
      fixture.emit("vessel.parts", batteryOnly(31.2), AT_1000);
      fixture.emit("parts.power", { netChargeRateEc: -0.04 }, AT_1000);
    });
    await waitFor(() => expect(visibleText(container)).toMatch(/Empty in/i));
    cut(fixture);
    later(fixture, 60);
    await waitFor(() =>
      expect(visibleText(container)).toMatch(/Empty in ~12/i),
    );
    // The marks on the figures say they are held, so no line under the header repeats it.
    expect(visibleText(container)).not.toMatch(/last report/i);
    expect(
      container.querySelector('[data-reckoning-mark="modelled"]'),
    ).not.toBeNull();
    expect(container.querySelector("[data-held]")).not.toBeNull();
  });

  it("says likely empty once the run has the charge gone behind a held report", async () => {
    drainsIn(2, 50);
    const { fixture, container } = mount();
    act(() => {
      fixture.emit("vessel.parts", batteryOnly(2), AT_1000);
      fixture.emit("parts.power", { netChargeRateEc: -0.04 }, AT_1000);
    });
    await waitFor(() => expect(visibleText(container)).toMatch(/Empty in/i));
    cut(fixture);
    later(fixture, 200);
    await waitFor(() =>
      expect(visibleText(container)).toMatch(/Likely empty/i),
    );
  });

  it("says the power is balanced and the store full where NET reads 0.00 and the store reads full", async () => {
    setLiveRun(
      chargeRun([
        [1000, 139.98],
        [3000, 139.9],
      ]),
    );
    const { fixture, container } = mount();
    act(() => {
      fixture.emit("vessel.parts", batteryOnly(139.98), AT_1000);
      fixture.emit("parts.power", { netChargeRateEc: -0.00003 }, AT_1000);
    });
    await waitFor(() => expect(visibleText(container)).toContain("full"));
    expect(container.textContent).toContain("Power balanced");
    expect(container.textContent).not.toMatch(/Power deficit|Draining/i);
  });

  it("says the power is in deficit from the first net rate that reads as one", async () => {
    drainsIn(18, 450);
    const { fixture, container } = mount();
    act(() => {
      fixture.emit("vessel.parts", batteryOnly(18), AT_1000);
      fixture.emit("parts.power", { netChargeRateEc: -0.01 }, AT_1000);
    });
    await waitFor(() =>
      expect(container.textContent).toContain("Power deficit"),
    );
  });

  it("shows only the net rate and the time to empty at the smallest size", async () => {
    drainsIn(18, 450);
    const { fixture, container } = mount({ w: 4, h: 3 });
    act(() => {
      fixture.emit("vessel.parts", batteryOnly(18), AT_1000);
      fixture.emit("parts.power", { netChargeRateEc: -0.04 }, AT_1000);
    });
    await waitFor(() => expect(visibleText(container)).toMatch(/empty in/i));
    expect(visibleText(container)).toContain("-0.04");
    expect(visibleText(container)).not.toMatch(/PROD|CONS/);
  });
});
