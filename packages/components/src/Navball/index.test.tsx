import type { DataKey } from "@ksp-gonogo/core";
import {
  clearAugments,
  clearRegistry,
  DashboardItemContext,
  registerDataSource,
} from "@ksp-gonogo/core";
import { BufferedDataSource, MemoryStore } from "@ksp-gonogo/data";
import { commandArgs, MockDataSource } from "@ksp-gonogo/sitrep-sdk/testing";
import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@ksp-gonogo/test-utils";
import {
  expectNoA11yViolations,
  visibleText,
} from "@ksp-gonogo/ui-kit/testing";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { litSide } from "../test/actionGroupPaddle";
import { fbwSide } from "../test/fbwSwitch";
import { isDisabled } from "../test/isDisabled";
import { openSections } from "../test/openSections";
import {
  type StreamFixture,
  setupStreamFixture,
} from "../test/setupStreamFixture";
import { NavballComponent } from "./index";

const KEYS: DataKey[] = [{ key: "n.heading" }];

// Large enough to clear the control surface's size gate.
const CONTROL_SIZE = { w: 9, h: 21 };

interface EmitState {
  attitude?: Record<string, number>;
  control?: Record<string, unknown>;
  comms?: Record<string, unknown>;
  delaySeconds?: number;
  /** `vessel.identity.vesselId`: the active-vessel switch signal the throttle seed latch resets on. */
  vesselId?: string;
}

/** Emit whichever read topics `state` names. */
function emitReads(fixture: StreamFixture, state: EmitState): void {
  act(() => {
    if (state.attitude) fixture.emit("vessel.attitude", state.attitude);
    if (state.control) fixture.emit("vessel.control", state.control);
    if (state.comms) fixture.emit("vessel.comms", state.comms);
    if (state.delaySeconds !== undefined) {
      fixture.emit("comms.delay", { oneWaySeconds: state.delaySeconds });
    }
    if (state.vesselId !== undefined) {
      fixture.emit("vessel.identity", { vesselId: state.vesselId });
    }
  });
}

describe("NavballComponent", () => {
  let source: MockDataSource;
  let buffered: BufferedDataSource;
  // Unmounted before buffered.disconnect(), whose status change would re-render a mounted tree outside act().
  const trees: Array<() => void> = [];

  beforeEach(async () => {
    clearRegistry();
    source = new MockDataSource({ keys: KEYS });
    buffered = new BufferedDataSource({ source, store: new MemoryStore() });
    registerDataSource(buffered);
    await buffered.connect();
  });

  afterEach(() => {
    for (const unmount of trees) unmount();
    trees.length = 0;
    buffered.disconnect();
  });

  function renderNavball(
    config: Parameters<typeof NavballComponent>[0]["config"] = {},
    size: { w: number; h: number } = { w: 8, h: 11 },
  ) {
    const fixture = setupStreamFixture({
      pinnedUt: 10,
      suspendFrames: true,
    });
    const result = render(
      <fixture.Provider>
        <DashboardItemContext.Provider value={{ instanceId: "nav" }}>
          <NavballComponent config={config} id="nav" w={size.w} h={size.h} />
        </DashboardItemContext.Provider>
      </fixture.Provider>,
    );
    trees.push(result.unmount);
    return { ...result, fixture };
  }

  it("renders heading/pitch/roll readouts from the default root-part frame (n.*2)", async () => {
    const { fixture } = renderNavball();
    emitReads(fixture, {
      attitude: {
        headingRootFrame: 87.4,
        pitchRootFrame: 12,
        rollRootFrame: -5,
        // The CoM-frame field shouldn't influence the readout in default mode.
        heading: 999,
      },
    });
    await waitFor(() => expect(visibleText()).toContain("87°"));
    expect(visibleText()).toContain("12°");
    expect(visibleText()).toContain("-5°");
    expect(screen.queryByText("999°")).not.toBeInTheDocument();
  });

  it("uses CoM-frame keys (unsuffixed n.*) when configured", async () => {
    const { fixture } = renderNavball({ useCoMFrame: true });
    emitReads(fixture, {
      attitude: {
        heading: 45,
        pitch: 0,
        roll: 0,
        // The root-part-frame field shouldn't influence the readout here.
        headingRootFrame: 999,
      },
    });
    await waitFor(() => expect(visibleText()).toContain("45°"));
    expect(screen.queryByText("999°")).not.toBeInTheDocument();
  });

  it("surfaces SAS mode in the SAS switch's name", async () => {
    const { fixture } = renderNavball();
    // 1 = Prograde; on a display-sized tile the switch's name is the only place the mode appears.
    emitReads(fixture, { control: { sas: true, sasMode: 1 } });
    expect(await screen.findByText("SAS: PRO")).toBeInTheDocument();
    expect(litSide("SAS")).toBe("ON");
  });

  it("advises on the SAS toggle and still sends when the craft cannot engage SAS", async () => {
    const { fixture } = renderNavball();
    emitReads(fixture, {
      control: {
        sas: false,
        sasAvailable: false,
        sasUnavailableReason:
          "No SAS: needs a Pilot aboard or a probe core with SAS",
      },
    });
    const toggle = await screen.findByRole("group", { name: "Toggle SAS" });
    expect(litSide("SAS")).toBe("OFF");
    expect(isDisabled(toggle)).toBe(false);
    expect(toggle).toHaveAttribute("data-predicted", "at-risk");
    expect(toggle).toHaveAttribute(
      "data-tooltip",
      "Toggle SAS likely to be refused: No SAS: needs a Pilot aboard or a probe core with SAS.",
    );
    expect(screen.getByRole("note")).toHaveTextContent(
      "No SAS: needs a Pilot aboard",
    );
    await userEvent
      .setup()
      .click(within(toggle).getByRole("button", { name: "ON" }));
    await waitFor(() =>
      expect(
        fixture.transport.sentCommands.find(
          (c) => c.command === "vessel.control.setSas",
        )?.args,
      ).toEqual({ enabled: true }),
    );
  });

  it("leaves a SAS that is already on switchable off", async () => {
    const { fixture } = renderNavball();
    emitReads(fixture, {
      control: {
        sas: true,
        sasAvailable: false,
        sasUnavailableReason: "No SAS",
      },
    });
    const toggle = await screen.findByRole("group", { name: "Toggle SAS" });
    expect(litSide("SAS")).toBe("ON");
    expect(isDisabled(toggle)).toBe(false);
  });

  it("displays the control surface and dispatches vessel.control.setSasMode", async () => {
    const user = userEvent.setup();
    const { fixture } = renderNavball({ controlMode: true }, CONTROL_SIZE);
    openSections();
    emitReads(fixture, { comms: { controlState: 4 } });
    await user.click(await screen.findByRole("button", { name: /^PRO$/ }));
    await waitFor(() => {
      const sent = fixture.transport.sentCommands.find(
        (c) => c.command === "vessel.control.setSasMode",
      );
      expect(sent).toBeDefined();
      expect(sent?.args).toEqual({ mode: 1 });
    });
  });

  it("advises on a SAS mode button the craft cannot hold and still sends on a press", async () => {
    const user = userEvent.setup();
    const { fixture } = renderNavball({ controlMode: true }, CONTROL_SIZE);
    openSections();
    // StabilityAssist, Prograde and Retrograde: a probe core with a low SAS tier.
    emitReads(fixture, {
      comms: { controlState: 4 },
      control: { sas: true, sasMode: 0, sasModesAvailable: [0, 1, 2] },
    });
    const maneuver = await screen.findByRole("button", { name: /^MNV$/ });
    expect(isDisabled(maneuver)).toBe(false);
    expect(maneuver).toHaveAttribute("data-predicted", "at-risk");
    expect(maneuver).toHaveAttribute(
      "data-tooltip",
      "SAS mode: Maneuver likely to be refused: the craft cannot hold this mode.",
    );
    const pro = screen.getByRole("button", { name: /^PRO$/ });
    expect(pro).not.toHaveAttribute("data-predicted");
    await user.click(maneuver);
    await waitFor(() =>
      expect(
        fixture.transport.sentCommands.find(
          (c) => c.command === "vessel.control.setSasMode",
        )?.args,
      ).toEqual({ mode: 9 }),
    );
  });

  it("offers every SAS mode while the craft does not say which it can hold", async () => {
    const { fixture } = renderNavball({ controlMode: true }, CONTROL_SIZE);
    openSections();
    emitReads(fixture, {
      comms: { controlState: 4 },
      control: { sas: true, sasMode: 0 },
    });
    expect(
      isDisabled(await screen.findByRole("button", { name: /^MNV$/ })),
    ).toBe(false);
  });

  it("advises on control buttons and still sends when isControllable is false", async () => {
    const user = userEvent.setup();
    const { fixture } = renderNavball({ controlMode: true }, CONTROL_SIZE);
    openSections();
    // ControlState.None (0) collapses to not-controllable.
    emitReads(fixture, { comms: { controlState: 0 } });
    expect(await screen.findByRole("note")).toHaveTextContent(
      /Vessel not controllable/i,
    );
    const proButton = screen.getByRole("button", { name: /^PRO$/ });
    expect(isDisabled(proButton)).toBe(false);
    expect(proButton).toHaveAttribute("data-predicted", "at-risk");
    expect(proButton).toHaveAttribute(
      "data-tooltip",
      "SAS mode: Prograde likely to be refused: the vessel is not controllable.",
    );
    for (const name of [/^ZERO$/, /^FULL$/]) {
      const button = screen.getByRole("button", { name });
      expect(isDisabled(button)).toBe(false);
      expect(button).toHaveAttribute("data-predicted", "at-risk");
    }
    expect(isDisabled(await fbwSide("ARMED"))).toBe(false);
    for (const group of [
      screen.getByRole("slider", { name: "Throttle" }),
      screen.getByRole("group", { name: "Fly-by-wire" }),
    ]) {
      expect(group).toHaveAttribute("data-predicted", "at-risk");
    }
    await user.click(proButton);
    await waitFor(() =>
      expect(
        fixture.transport.sentCommands.find(
          (c) => c.command === "vessel.control.setSasMode",
        )?.args,
      ).toEqual({ mode: 1 }),
    );
  });

  it("arms FBW on click and disarms on unmount", async () => {
    const user = userEvent.setup();
    const { fixture, unmount } = renderNavball(
      { controlMode: true },
      CONTROL_SIZE,
    );
    emitReads(fixture, { comms: { controlState: 4 } });
    const armButton = await fbwSide("ARMED");
    await user.click(armButton);
    await waitFor(() => {
      const sent = fixture.transport.sentCommands.find(
        (c) => c.command === "vessel.control.setFlyByWire",
      );
      expect(sent).toBeDefined();
      expect(sent?.args).toEqual({ enabled: true });
    });
    unmount();
    await waitFor(() => {
      const sent = [...fixture.transport.sentCommands]
        .reverse()
        .find((c) => c.command === "vessel.control.setFlyByWire");
      expect(sent?.args).toEqual({ enabled: false });
    });
  });

  it("drives vessel.control.setThrottle via the delayed control-stream when the throttle slider moves", async () => {
    const { fixture } = renderNavball({ controlMode: true }, CONTROL_SIZE);
    openSections();
    emitReads(fixture, {
      comms: { controlState: 4 },
      control: { throttle: 0.25 },
    });
    const slider = await screen.findByRole("slider", { name: "Throttle" });
    // userEvent cannot set a range input.
    fireEvent.change(slider, { target: { value: "0.75" } });
    await waitFor(() => {
      const sent = fixture.transport.sentCommands.find(
        (c) =>
          c.command === "vessel.control.setThrottle" &&
          commandArgs<"vessel.control.setThrottle">(c.args).value === 0.75,
      );
      expect(sent).toBeDefined();
    });
  });

  it("re-seeds the commanded throttle from the new vessel's readback on a vessel switch, even after the old vessel's throttle was touched", async () => {
    // Touching the slider latches off readback seeding; the latch must reset per vessel.
    const { fixture } = renderNavball({ controlMode: true }, CONTROL_SIZE);
    openSections();
    emitReads(fixture, {
      comms: { controlState: 4 },
      control: { throttle: 0.25 },
      vesselId: "vessel-a",
    });
    const slider = await screen.findByRole("slider", { name: "Throttle" });
    await waitFor(() => expect(slider).toHaveValue("0.25"));

    fireEvent.change(slider, { target: { value: "0.75" } });

    emitReads(fixture, {
      comms: { controlState: 4 },
      control: { throttle: 0.6 },
      vesselId: "vessel-b",
    });
    await waitFor(() => expect(slider).toHaveValue("0.6"));
    act(() => {
      screen.getByRole("button", { name: "+10%" }).click();
    });
    await waitFor(() =>
      expect(
        fixture.transport.sentCommands
          .filter((c) => c.command === "vessel.control.setThrottle")
          .at(-1)?.args,
      ).toEqual({ value: 0.7 }),
    );
  });

  describe("FBW-under-delay warning", () => {
    // A status region takes no accessible name from its content, so it is found by text.
    function findDelayStatus(): HTMLElement | undefined {
      return screen
        .queryAllByRole("status")
        .find((el) => /High signal delay/i.test(el.textContent ?? ""));
    }

    async function armFbw(
      user: ReturnType<typeof userEvent.setup>,
      fixture: StreamFixture,
    ) {
      const armButton = await fbwSide("ARMED");
      await user.click(armButton);
      await waitFor(() => {
        expect(
          fixture.transport.sentCommands.find(
            (c) => c.command === "vessel.control.setFlyByWire",
          ),
        ).toBeDefined();
      });
    }

    it("shows the warning badge and live-region caution when FBW is armed and delay is above threshold", async () => {
      const user = userEvent.setup();
      const { fixture } = renderNavball({ controlMode: true }, CONTROL_SIZE);
      openSections();
      emitReads(fixture, { comms: { controlState: 4 }, delaySeconds: 2.5 });
      await armFbw(user, fixture);

      expect(screen.getByText(/FBW.*DELAY/)).toBeInTheDocument();
      const delayStatus = findDelayStatus();
      expect(delayStatus).toBeDefined();
      expect(delayStatus).toHaveAttribute("aria-live", "polite");
      // The delay figure ticks with every sample, so it sits outside the region that announces the warning.
      expect(delayStatus?.textContent).toBe("High signal delay");
    });

    it("warns of no delay aboard the craft, where stick input takes no time", async () => {
      const user = userEvent.setup();
      const { fixture } = renderNavball({ controlMode: true }, CONTROL_SIZE);
      openSections();
      act(() => {
        fixture.client.setVantage("vessel:abc");
      });
      emitReads(fixture, { comms: { controlState: 4 }, delaySeconds: 47 });
      act(() => {
        fixture.emit("vessel.orbit", { meta: { source: "vessel:abc" } });
      });
      await armFbw(user, fixture);

      expect(findDelayStatus()).toBeUndefined();
      expect(screen.queryByText(/FBW.*DELAY/)).not.toBeInTheDocument();
    });

    it("hides the warning when FBW is disarmed even if delay is high", async () => {
      const { fixture } = renderNavball({ controlMode: true }, CONTROL_SIZE);
      openSections();
      emitReads(fixture, { comms: { controlState: 4 }, delaySeconds: 2.5 });
      await fbwSide("ARMED");
      expect(screen.queryByText(/FBW.*DELAY/)).not.toBeInTheDocument();
      expect(findDelayStatus()).toBeUndefined();
    });

    it("hides the warning when FBW is armed but delay is at/below threshold", async () => {
      const user = userEvent.setup();
      const { fixture } = renderNavball({ controlMode: true }, CONTROL_SIZE);
      openSections();
      emitReads(fixture, { comms: { controlState: 4 }, delaySeconds: 0.2 });
      await armFbw(user, fixture);

      expect(screen.queryByText(/FBW.*DELAY/)).not.toBeInTheDocument();
      expect(findDelayStatus()).toBeUndefined();
    });

    it("has no axe violations when the warning is showing", async () => {
      const user = userEvent.setup();
      const { container, fixture } = renderNavball(
        { controlMode: true },
        CONTROL_SIZE,
      );
      emitReads(fixture, { comms: { controlState: 4 }, delaySeconds: 3 });
      await armFbw(user, fixture);
      await waitFor(() => {
        expect(screen.getByText(/FBW.*DELAY/)).toBeInTheDocument();
      });

      await expectNoA11yViolations(container);
    });
  });
});

describe("Navball: navball.badges augment slot (spec §4)", () => {
  let source: MockDataSource;
  let buffered: BufferedDataSource;
  const trees: Array<() => void> = [];

  beforeEach(async () => {
    clearRegistry();
    clearAugments();
    source = new MockDataSource({ keys: KEYS });
    buffered = new BufferedDataSource({ source, store: new MemoryStore() });
    registerDataSource(buffered);
    await buffered.connect();
  });

  afterEach(() => {
    // Unmounted before clearAugments() and disconnect(), which would re-render a mounted tree outside act().
    for (const unmount of trees) unmount();
    trees.length = 0;
    clearAugments();
    buffered.disconnect();
  });

  function renderNavball() {
    const fixture = setupStreamFixture({
      pinnedUt: 10,
      suspendFrames: true,
    });
    const result = render(
      <fixture.Provider>
        <DashboardItemContext.Provider value={{ instanceId: "nav" }}>
          <NavballComponent config={{}} id="nav" w={8} h={11} />
        </DashboardItemContext.Provider>
      </fixture.Provider>,
    );
    trees.push(result.unmount);
    return { ...result, fixture };
  }

  it("renders without an augment (empty slot is fine)", async () => {
    const { fixture } = renderNavball();
    emitReads(fixture, { control: { sas: true, sasMode: 1, rcs: false } });
    expect(await screen.findByText("SAS: PRO")).toBeInTheDocument();
    expect(litSide("RCS")).toBe("OFF");
    expect(screen.queryByTestId("autopilot-badge")).toBeNull();
  });
});
