import { clearActionHandlers, DashboardItemContext } from "@ksp-gonogo/core";
import {
  act,
  render as rtlRender,
  screen,
  waitFor,
} from "@ksp-gonogo/test-utils";
import { visibleText } from "@ksp-gonogo/ui-kit/testing";
import type { ReactElement } from "react";
import { afterEach, describe, expect, it } from "vitest";
import { setupStreamFixture } from "../test/setupStreamFixture";
import { PowerSystemsComponent } from "./index";

const renderedTrees: Array<() => void> = [];

function render(ui: ReactElement) {
  const result = rtlRender(ui);
  renderedTrees.push(result.unmount);
  return result;
}

afterEach(() => {
  for (const unmount of renderedTrees) unmount();
  renderedTrees.length = 0;
  clearActionHandlers();
});

function panelVessel(flow: number) {
  return {
    parts: [
      {
        id: "1",
        name: "solarPanels5",
        title: "Solar Panel",
        position: { x: 0, y: 0, z: 0 },
        bounds: { size: { x: 1, y: 1, z: 1 } },
        dryMass: 0.1,
        inverseStage: 0,
        maxTemp: 1200,
        category: "Electrical",
        modules: [],
        isRobotics: false,
        isPowerRelated: true,
        resources: {
          ElectricCharge: { amount: 0, maxAmount: 0, flow, nominalFlow: 1.4 },
        },
        moduleStates: [],
      },
    ],
  };
}

async function mountWith(flow: number) {
  const fixture = setupStreamFixture({ pinnedUt: 10, suspendFrames: true });
  const { container } = render(
    <fixture.Provider>
      <DashboardItemContext.Provider value={{ instanceId: "ps-solar" }}>
        <PowerSystemsComponent id="ps-solar" w={8} h={12} />
      </DashboardItemContext.Provider>
    </fixture.Provider>,
  );
  act(() => {
    fixture.emit("vessel.parts", panelVessel(flow));
  });
  await waitFor(() => expect(visibleText(container)).toContain("EC/s"));
  await act(async () => {});
  return container;
}

describe("PowerSystems: a solar panel whose output the game does not carry on the panel", () => {
  it("lists the panel as a producer at the rate the provider reports", async () => {
    await mountWith(0.35);

    expect(screen.getByText("Producers")).toBeTruthy();
    expect(screen.getByText("Solar Panel")).toBeTruthy();
    expect(screen.getAllByText("0.35").length).toBeGreaterThan(0);
    expect(screen.queryByText("Idle")).toBeNull();
  });

  it("lists a panel at zero flow under Idle, as stock does when the panel is in shade", async () => {
    await mountWith(0);

    expect(screen.getByText("Idle")).toBeTruthy();
    expect(screen.getByText("Solar Panel")).toBeTruthy();
    expect(screen.queryByText("0.35")).toBeNull();
  });
});
