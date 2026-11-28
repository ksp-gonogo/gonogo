import { clearActionHandlers, DashboardItemContext } from "@ksp-gonogo/core";
import {
  act,
  render as rtlRender,
  screen,
  waitFor,
} from "@ksp-gonogo/test-utils";
import { STREAM_DOWN_TIP } from "@ksp-gonogo/ui-kit";
import { visibleText } from "@ksp-gonogo/ui-kit/testing";
import type { ReactElement } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { AlarmsLauncherProvider } from "../shared/AlarmsLauncher";
import {
  litSide,
  litText,
  paddleMark,
  paddleOf,
  paddleWord,
  pressSide,
} from "../test/actionGroupPaddle";
import { isDisabled } from "../test/isDisabled";
import { setupStreamFixture } from "../test/setupStreamFixture";
import { ActionGroupComponent } from "./index";

/**
 * A group's state pill is withheld, and says so, once its state stops being
 * current, since the toggle inverts it to build its command. Which groups exist,
 * and Stage's number, are facts and stay held.
 */

const CONTROL_ALL_OFF = {
  sas: false,
  sasMode: 0,
  rcs: false,
  gear: false,
  brakes: false,
  lights: false,
  abort: false,
  precisionControl: false,
  throttle: 0,
  actionGroups: [],
};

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

function mount(groupId: string, instanceId = `ag-stale-${groupId}`) {
  const fixture = setupStreamFixture({
    pinnedUt: 0,
    suspendFrames: true,
  });
  const commandHandler = vi.fn(() => ({ ok: true }));
  fixture.transport.setCommandHandler(commandHandler);
  const launcher = vi.fn();
  const rendered = render(
    <fixture.Provider>
      <AlarmsLauncherProvider launcher={launcher}>
        <DashboardItemContext.Provider value={{ instanceId }}>
          <ActionGroupComponent
            config={{ actionGroupId: groupId }}
            id={instanceId}
            w={6}
            h={6}
          />
        </DashboardItemContext.Provider>
      </AlarmsLauncherProvider>
    </fixture.Provider>,
  );
  return { fixture, commandHandler, ...rendered };
}

/** Stop the stream delivering, so what has already arrived goes stale. */
function stopDelivering(fixture: ReturnType<typeof mount>["fixture"]) {
  act(() => {
    fixture.store.setTransportConnected(false);
    fixture.store.beginFrame();
  });
}

describe("ActionGroup when the group's state is held", () => {
  it("shows the state while it is current", async () => {
    // Control: without it a widget that never shows a state would pass.
    const { fixture } = mount("SAS");
    act(() => {
      fixture.emit("vessel.control", { ...CONTROL_ALL_OFF, sas: true });
    });

    await waitFor(() => expect(paddleWord("SAS")).toBe("ON"));
    expect(
      paddleOf("SAS").closest("[data-tooltip]")?.getAttribute("data-tooltip"),
    ).toBe("Toggle SAS");
    expect(isDisabled(paddleOf("SAS"))).toBe(false);
  });

  it("keeps the last state drawn held once it stops arriving, and greys the press while the stream is down", async () => {
    const { fixture, container } = mount("SAS");
    act(() => {
      fixture.emit("vessel.control", { ...CONTROL_ALL_OFF, sas: true });
    });
    await waitFor(() => expect(paddleWord("SAS")).toBe("ON"));

    stopDelivering(fixture);

    await waitFor(() => expect(paddleMark("SAS")).not.toBeNull());
    expect(litText("SAS")).toContain("ON");
    expect(isDisabled(paddleOf("SAS"))).toBe(true);
    expect(
      document.querySelector(`[data-tooltip="${STREAM_DOWN_TIP}"]`),
    ).not.toBeNull();
    // Time is only ever shown through Unit, so the widget writes no currency wording of its own.
    expect(visibleText(container)).not.toMatch(/last contact/i);
    expect(screen.queryByRole("status")).toBeNull();
  });

  it("sends the explicit opposite of the held state when it is pressed", async () => {
    const { fixture, commandHandler } = mount("SAS");
    act(() => {
      fixture.emit("vessel.control", { ...CONTROL_ALL_OFF, sas: true });
    });
    await waitFor(() => expect(paddleWord("SAS")).toBe("ON"));

    // Late updates with the stream up: a held state that is still pressable.
    act(() => {
      fixture.wall.advanceBy(120);
      fixture.emit(
        "comms.link",
        { connected: true },
        { validAt: 120, deliveredAt: 120 },
      );
    });
    await waitFor(() => expect(paddleMark("SAS")).not.toBeNull());

    act(() => {
      pressSide("SAS", "OFF");
    });
    // The command names the target state outright, so a stale value cannot flip it the wrong way.
    await waitFor(() =>
      expect(commandHandler).toHaveBeenCalledWith("vessel.control.setSas", {
        enabled: false,
      }),
    );
  });

  it("says nothing about a withheld state before anything has ever arrived", async () => {
    // A cold start is not a dropped link, though both read NULL_DISPLAY.
    mount("SAS");
    await waitFor(() => expect(isDisabled(paddleOf("SAS"))).toBe(true));
    expect(litSide("SAS")).toBeNull();
    expect(paddleWord("SAS")).toBeNull();
    expect(
      paddleOf("SAS").closest("[data-tooltip]")?.getAttribute("data-tooltip"),
    ).toBe("Toggle SAS unavailable: its state has not been read yet.");
    // Nothing is lit yet, so no press is offered; the tooltip says the state is unread and nothing about a held one.
  });
});

describe("ActionGroup: what a stale link does NOT take away", () => {
  it("keeps the group the vessel reported, toggle key and all", async () => {
    // The bell renders only for a group with a toggle key, so it proves the key survived.
    const { fixture } = mount("Radiators", "ag-stale-agx");
    act(() => {
      fixture.emit("vessel.control", {
        ...CONTROL_ALL_OFF,
        actionGroups: [{ index: 5, name: "Radiators", state: true }],
      });
    });
    await waitFor(() => expect(paddleWord("Radiators")).toBe("ON"));
    expect(
      screen.getByRole("button", { name: "Set alarm to fire Radiators" }),
    ).toBeTruthy();

    stopDelivering(fixture);

    await waitFor(() => expect(paddleMark("Radiators")).not.toBeNull());
    expect(screen.queryByText("No action group configured")).toBeNull();
    expect(
      screen.getByRole("button", { name: "Set alarm to fire Radiators" }),
    ).toBeTruthy();
    expect(
      screen.getByRole("button", { name: "Rename Radiators" }),
    ).toBeTruthy();
  });

  it("keeps Stage's number, and greys staging while the stream is down", async () => {
    const { fixture, commandHandler } = mount("Stage", "ag-stale-stage");
    act(() => {
      fixture.emit("vessel.structure", { currentStage: 4 });
    });
    const toggle = () => screen.getByRole("button", { name: "Toggle Stage" });
    await waitFor(() => expect(toggle().textContent).toBe("3"));

    stopDelivering(fixture);

    // Stage's render does not change, so prove the reading did go stale.
    await waitFor(() =>
      expect(fixture.store.sampleReading("vessel.structure").state).toBe(
        "held",
      ),
    );
    expect(toggle().textContent).toBe("3");
    expect(isDisabled(toggle())).toBe(true);

    act(() => {
      toggle().click();
    });
    await act(async () => {});
    expect(commandHandler).not.toHaveBeenCalled();
  });
});
