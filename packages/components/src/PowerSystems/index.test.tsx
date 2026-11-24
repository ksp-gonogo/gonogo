import {
  clearActionHandlers,
  DashboardItemContext,
  dispatchAction,
} from "@ksp-gonogo/core";
import {
  act,
  fireEvent,
  render as rtlRender,
  screen,
  waitFor,
} from "@ksp-gonogo/test-utils";
import { expectNoA11yViolations } from "@ksp-gonogo/ui-kit/testing";
import type { ReactElement } from "react";
import { afterEach, describe, expect, it } from "vitest";
import { setupStreamFixture } from "../test/setupStreamFixture";
import { PowerSystemsComponent } from "./index";

// Unmount before clearActionHandlers(): clearing the registry on a mounted widget updates state outside act().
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

interface PartResources {
  [name: string]: {
    amount: number;
    maxAmount: number;
    flow?: number;
    nominalFlow?: number;
  };
}

function part(id: string, title: string, resources: PartResources) {
  return {
    id,
    name: id,
    title,
    position: { x: 0, y: 0, z: 0 },
    bounds: { size: { x: 1, y: 1, z: 1 } },
    dryMass: 0.1,
    inverseStage: 0,
    maxTemp: 1200,
    category: "Pods",
    modules: [],
    isRobotics: false,
    isPowerRelated: false,
    resources,
    moduleStates: [],
  };
}

// Part ids must be numeric: the topology adapter keys flightId on `Number(p.id)`, so non-numeric ids collide.
const TWO_RESOURCE_WIRE = {
  parts: [
    part("1", "Solar Panel", {
      ElectricCharge: { amount: 10, maxAmount: 100, flow: 5, nominalFlow: 5 },
    }),
    part("2", "Fuel Tank", {
      LiquidFuel: { amount: 200, maxAmount: 400, flow: -2 },
    }),
  ],
};

// Same craft, but LiquidFuel flow has vanished (engine cutoff): only EC flows.
const EC_ONLY_WIRE = {
  parts: [
    part("1", "Solar Panel", {
      ElectricCharge: { amount: 10, maxAmount: 100, flow: 5, nominalFlow: 5 },
    }),
    part("2", "Fuel Tank", {
      LiquidFuel: { amount: 200, maxAmount: 400 },
    }),
  ],
};

// A craft with storage but no flow anywhere.
const NO_FLOW_WIRE = {
  parts: [
    part("1", "Battery", {
      ElectricCharge: { amount: 50, maxAmount: 100 },
    }),
  ],
};

function renderWidget(instanceId: string) {
  const fixture = setupStreamFixture({
    pinnedUt: 10,
    suspendFrames: true,
  });
  const view = render(
    <fixture.Provider>
      <DashboardItemContext.Provider value={{ instanceId }}>
        <PowerSystemsComponent id={instanceId} w={8} h={12} />
      </DashboardItemContext.Provider>
    </fixture.Provider>,
  );
  return { fixture, ...view };
}

describe("PowerSystems: states + resource pick", () => {
  it("shows a hint while vessel topology is unavailable", () => {
    renderWidget("ps-no-topo");
    expect(screen.getByText("Waiting for vessel topology...")).toBeTruthy();
  });

  it("shows the deploy-a-panel hint when nothing is stored and nothing flows", async () => {
    const { fixture } = renderWidget("ps-no-flow");
    act(() =>
      fixture.emit("vessel.parts", {
        parts: [part("1", "Strut", {})],
      }),
    );
    await waitFor(() =>
      expect(screen.getByText("No active flow on any resource")).toBeTruthy(),
    );
    expect(screen.getByText(/Deploy a solar panel/)).toBeTruthy();
  });

  it("shows the stored charge of a craft with a battery and no flow, not the no-flow hint", async () => {
    const { fixture } = renderWidget("ps-battery-only");
    act(() => fixture.emit("vessel.parts", NO_FLOW_WIRE));
    await waitFor(() => expect(screen.getByLabelText("Resource")).toBeTruthy());
    expect(screen.queryByText("No active flow on any resource")).toBeNull();
    expect((screen.getByLabelText("Resource") as HTMLSelectElement).value).toBe(
      "ElectricCharge",
    );
  });

  it("writes a resource in the picker by the name the game shows it by, and by the name as the game gives it where it gave none", async () => {
    const { fixture } = renderWidget("ps-display-name");
    act(() => {
      fixture.emit("vessel.parts", {
        parts: [
          part("1", "Battery", {
            ElectricCharge: { amount: 50, maxAmount: 100 },
          }),
          part("2", "Booster", {
            SolidFuel: { amount: 200, maxAmount: 400, flow: -2 },
          }),
        ],
      });
      fixture.emit("vessel.resources", {
        resources: {
          ElectricCharge: {
            current: 50,
            max: 100,
            active: true,
            displayName: "Carga eléctrica",
          },
          SolidFuel: { current: 200, max: 400, active: true },
        },
      });
    });
    await waitFor(() => expect(screen.getByLabelText("Resource")).toBeTruthy());
    const picker = screen.getByLabelText("Resource") as HTMLSelectElement;
    const labels = [...picker.options].map((o) => o.textContent);
    expect(labels).toContain("Carga eléctrica");
    expect(labels).toContain("SolidFuel");
    expect(picker.value).toBe("ElectricCharge");
  });

  it("keeps ElectricCharge in the picker after another resource is picked", async () => {
    const { fixture } = renderWidget("ps-ec-stays");
    act(() =>
      fixture.emit("vessel.parts", {
        parts: [
          part("1", "Battery", {
            ElectricCharge: { amount: 50, maxAmount: 100 },
          }),
          part("2", "Booster", {
            SolidFuel: { amount: 200, maxAmount: 400, flow: -2 },
          }),
        ],
      }),
    );
    await waitFor(() => expect(screen.getByLabelText("Resource")).toBeTruthy());
    const select = screen.getByLabelText("Resource") as HTMLSelectElement;
    act(() => {
      fireEvent.change(select, { target: { value: "SolidFuel" } });
    });
    expect(select.value).toBe("SolidFuel");
    const options = Array.from(select.options).map((o) => o.value);
    expect(options).toContain("ElectricCharge");
  });

  it("stays on ElectricCharge when it is stored but only another resource flows", async () => {
    const { fixture } = renderWidget("ps-ec-idle");
    act(() =>
      fixture.emit("vessel.parts", {
        parts: [
          part("1", "Battery", {
            ElectricCharge: { amount: 50, maxAmount: 100 },
          }),
          part("2", "Booster", {
            SolidFuel: { amount: 200, maxAmount: 400, flow: -2 },
          }),
        ],
      }),
    );
    await waitFor(() => expect(screen.getByLabelText("Resource")).toBeTruthy());
    const select = screen.getByLabelText("Resource") as HTMLSelectElement;
    expect(select.value).toBe("ElectricCharge");
  });

  it("cycles the focused resource via the cycleResource action", async () => {
    const { fixture } = renderWidget("ps-cycle");
    act(() => fixture.emit("vessel.parts", TWO_RESOURCE_WIRE));
    await waitFor(() => expect(screen.getByLabelText("Resource")).toBeTruthy());
    const select = screen.getByLabelText("Resource") as HTMLSelectElement;
    expect(select.value).toBe("ElectricCharge");

    act(() => {
      dispatchAction("ps-cycle", "cycle-resource", {
        kind: "button",
        value: true,
      });
    });
    await waitFor(() =>
      expect(
        (screen.getByLabelText("Resource") as HTMLSelectElement).value,
      ).toBe("LiquidFuel"),
    );
  });

  it("keeps a deliberately-picked resource when its flow transiently vanishes (RO cutoff)", async () => {
    const { fixture } = renderWidget("ps-sticky");
    act(() => fixture.emit("vessel.parts", TWO_RESOURCE_WIRE));
    await waitFor(() => expect(screen.getByLabelText("Resource")).toBeTruthy());

    act(() => {
      dispatchAction("ps-sticky", "cycle-resource", {
        kind: "button",
        value: true,
      });
    });
    await waitFor(() =>
      expect(
        (screen.getByLabelText("Resource") as HTMLSelectElement).value,
      ).toBe("LiquidFuel"),
    );

    act(() => fixture.emit("vessel.parts", EC_ONLY_WIRE));

    await waitFor(() =>
      expect(screen.getByText(/No active LiquidFuel flow/)).toBeTruthy(),
    );
    expect((screen.getByLabelText("Resource") as HTMLSelectElement).value).toBe(
      "LiquidFuel",
    );
  });

  it("has no axe violations", async () => {
    const { fixture, container } = renderWidget("ps-axe");
    act(() => fixture.emit("vessel.parts", TWO_RESOURCE_WIRE));
    await waitFor(() => expect(screen.getByLabelText("Resource")).toBeTruthy());
    await expectNoA11yViolations(container);
  });
});
