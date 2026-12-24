import { clearActionHandlers } from "@ksp-gonogo/core";
import { act, screen, waitFor, within } from "@ksp-gonogo/test-utils";
import { NULL_DISPLAY } from "@ksp-gonogo/ui-kit";
import {
  expectNoA11yViolations,
  renderWidget,
  visibleText,
} from "@ksp-gonogo/ui-kit/testing";
import { afterEach, describe, expect, it } from "vitest";
import { setupStreamFixture } from "../test/setupStreamFixture";
import "./index";

afterEach(() => clearActionHandlers());

/**
 * A craft the game has not loaded is known from its save: which parts it has
 * and what each stores, with no flow for any of them.
 */
function part(
  id: string,
  title: string,
  resources: Record<string, unknown>,
  isPowerRelated = false,
) {
  return {
    id,
    name: title,
    title,
    position: { x: 0, y: 0, z: 0 },
    bounds: { size: { x: 1, y: 1, z: 1 } },
    dryMass: 0.1,
    inverseStage: 0,
    maxTemp: 1200,
    category: "Pods",
    modules: [],
    isRobotics: false,
    isPowerRelated,
    resources,
    moduleStates: [],
  };
}

const stored = (amount: number, maxAmount: number) => ({
  amount,
  maxAmount,
  flow: null,
  nominalFlow: null,
});

const SAVED_CRAFT = [
  part("1", "Probe Core", { ElectricCharge: stored(5, 5) }, true),
  part("2", "Battery Bank", { ElectricCharge: stored(1000, 1000) }, true),
  part("3", "Solar Panel", {}, true),
  part("4", "Fuel Tank", { LiquidFuel: stored(45, 90) }),
];

function mount(size: { w: number; h: number }, defaultResource?: string) {
  const fixture = setupStreamFixture({ pinnedUt: 10, suspendFrames: true });
  const mounted = renderWidget("power-systems", {
    ...size,
    instanceId: "ps-saved",
    wrapper: fixture.Provider,
    ...(defaultResource && { config: { defaultResource } }),
  });
  return { ...mounted, fixture };
}

describe("PowerSystems for a craft whose flows have not been read", () => {
  it("lists the parts that store, make or draw charge, each with a blank flow", async () => {
    const { container, fixture } = mount({ w: 8, h: 12 });
    act(() => fixture.emit("vessel.parts", { parts: SAVED_CRAFT }));

    await waitFor(() => expect(screen.getByText("Battery Bank")).toBeTruthy());
    for (const title of ["Probe Core", "Battery Bank", "Solar Panel"]) {
      const row = screen.getByText(title).closest("li") as HTMLElement;
      expect(within(row).getByText(NULL_DISPLAY)).toBeTruthy();
    }
    expect(screen.queryByText("Fuel Tank")).toBeNull();
    await expectNoA11yViolations(container);
  });

  it("does not say there is no flow, or that power balances", async () => {
    const { container, fixture } = mount({ w: 8, h: 12 });
    act(() => fixture.emit("vessel.parts", { parts: SAVED_CRAFT }));

    await waitFor(() => expect(screen.getByText("STORED")).toBeTruthy());
    expect(container.textContent).not.toMatch(/No active/);
    expect(container.textContent).not.toMatch(/Power balanced/);
    expect(visibleText()).not.toMatch(/Nothing (producing|consuming)|Idle/);
    await act(async () => {});
  });

  it("lists the parts that store another resource when that one is picked", async () => {
    const { fixture } = mount({ w: 8, h: 12 }, "LiquidFuel");
    act(() => fixture.emit("vessel.parts", { parts: SAVED_CRAFT }));

    await waitFor(() => expect(screen.getByText("Fuel Tank")).toBeTruthy());
    expect(screen.queryByText("Solar Panel")).toBeNull();
    await act(async () => {});
  });

  it("replaces the blank rows with producers and consumers once flows are read", async () => {
    const { fixture } = mount({ w: 8, h: 12 });
    act(() => fixture.emit("vessel.parts", { parts: SAVED_CRAFT }));
    await waitFor(() => expect(screen.getByText("Battery Bank")).toBeTruthy());

    act(() =>
      fixture.emit("vessel.parts", {
        parts: [
          part(
            "1",
            "Probe Core",
            { ElectricCharge: { ...stored(5, 5), flow: -0.03 } },
            true,
          ),
          ...SAVED_CRAFT.slice(1),
        ],
      }),
    );
    await waitFor(() => expect(screen.getByText("Consumers")).toBeTruthy());
    expect(screen.queryByText("Battery Bank")).toBeNull();
    expect(screen.getByText("Probe Core")).toBeTruthy();
    await act(async () => {});
  });

  it("leaves the net rate blank at the tiny size", async () => {
    const { fixture } = mount({ w: 3, h: 3 });
    act(() => fixture.emit("vessel.parts", { parts: SAVED_CRAFT }));

    const net = () =>
      document.querySelector("[data-tiny-essential]")?.textContent ?? "";
    await waitFor(() => expect(net()).toContain("EC NET"));
    expect(net()).toContain(NULL_DISPLAY);
    expect(net()).not.toContain("EC/s");
    await act(async () => {});
  });
});
