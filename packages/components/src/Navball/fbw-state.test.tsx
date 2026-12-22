import {
  clearActionHandlers,
  DashboardItemContext,
  dispatchAction,
} from "@ksp-gonogo/core";
import { act, render, screen, waitFor } from "@ksp-gonogo/test-utils";
import type { ReactElement, ReactNode } from "react";
import { afterEach, describe, expect, it } from "vitest";
import { fbwLit, fbwSide } from "../test/fbwSwitch";
import { isDisabled } from "../test/isDisabled";
import {
  type StreamFixture,
  setupStreamFixture,
} from "../test/setupStreamFixture";
import { NavballComponent } from "./index";

/**
 * The switch reads the outcome of the latest arm or disarm: armed only once the
 * craft has said yes, and never across a vessel switch, which the mod answers
 * by dropping the override. The mod's own `vessel.control.flyByWire` settles it
 * whenever no command is travelling, so a reload cannot show off while armed.
 */

afterEach(() => {
  clearActionHandlers();
});

const PRESS = { kind: "button", value: true } as const;

/** No telemetry provider: nothing can answer a command. */
function Bare({ children }: { children: ReactNode }) {
  return <>{children}</>;
}

function navball(
  instanceId: string,
  Provider: (props: { children: ReactNode }) => ReactElement = Bare,
) {
  return render(
    <Provider>
      <DashboardItemContext.Provider value={{ instanceId }}>
        <NavballComponent
          config={{ controlMode: true }}
          id={instanceId}
          w={10}
          h={20}
        />
      </DashboardItemContext.Provider>
    </Provider>,
  );
}

function mount(instanceId: string, reply: unknown = { success: true }) {
  const fixture = setupStreamFixture({ pinnedUt: 0, suspendFrames: true });
  fixture.transport.setCommandHandler(() => reply);
  navball(instanceId, fixture.Provider);
  act(() => {
    fixture.emit("vessel.comms", { controlState: 4 });
  });
  return fixture;
}

function identity(fixture: StreamFixture, vesselId: string) {
  act(() => {
    fixture.emit("vessel.identity", {
      vesselId,
      name: vesselId,
      vesselType: 0,
      situation: 0,
      parentBodyIndex: 1,
      launchUt: null,
    });
  });
}

function press(instanceId: string, action: "arm-fbw" | "disarm-fbw") {
  act(() => {
    dispatchAction(instanceId, action, PRESS);
  });
}

/** Waits for the switch to light a side, or neither for null. */
const fbwReads = (side: "ARMED" | "OFF" | null) =>
  waitFor(() => expect(fbwLit()).toBe(side));

const click = async (side: "ARMED" | "OFF") => {
  const pressed = await fbwSide(side);
  act(() => pressed.click());
};

/** Waits for the arm or disarm to be on its way, marked on the side it was sent for. */
const fbwSending = async (side: "ARMED" | "OFF") => {
  const pressed = await fbwSide(side);
  await waitFor(() => expect(pressed).toHaveTextContent("SENT"));
};

describe("Navball's FBW state follows the command outcome", () => {
  it("stays on OFF while the arm travels and reads ARMED only once the craft confirms", async () => {
    const fixture = mount("fbw-travel");
    act(() => {
      fixture.emit("vessel.control", { flyByWire: false });
    });
    fixture.transport.holdCommands();
    await click("ARMED");
    await fbwSending("ARMED");
    expect(fbwLit()).toBe("OFF");

    act(() => fixture.transport.answerHeldCommands());
    await fbwReads("ARMED");
  });

  it("returns to OFF when the craft refuses the arm", async () => {
    const fixture = mount("fbw-refused", {
      success: false,
      errorCode: 9,
      detail: "the vessel is not controllable",
    });
    act(() => {
      fixture.emit("vessel.control", { flyByWire: false });
    });
    press("fbw-refused", "arm-fbw");
    await waitFor(() =>
      expect(document.body.textContent).toContain("Arm FBW refused"),
    );
    await fbwReads("OFF");
  });

  it("ends disarmed when a disarm is pressed while the arm travels", async () => {
    const fixture = mount("fbw-latest");
    fixture.transport.holdCommands();
    press("fbw-latest", "arm-fbw");
    await click("OFF");
    await fbwSending("OFF");

    act(() => fixture.transport.answerHeldCommands());
    await fbwReads("OFF");
  });

  it("clears ARMED on a vessel switch", async () => {
    const fixture = mount("fbw-switch");
    identity(fixture, "craft-a");
    press("fbw-switch", "arm-fbw");
    await fbwReads("ARMED");

    identity(fixture, "craft-b");
    await fbwReads("OFF");
  });

  it("stays armed when the same vessel's identity arrives again", async () => {
    const fixture = mount("fbw-same");
    identity(fixture, "craft-a");
    press("fbw-same", "arm-fbw");
    await fbwReads("ARMED");

    identity(fixture, "craft-a");
    await act(async () => {});
    expect(fbwLit()).toBe("ARMED");
  });

  it("lights neither side when the arm gets no answer, and can still be turned off", async () => {
    navball("fbw-lost");
    press("fbw-lost", "arm-fbw");
    expect(
      await screen.findByText("Stick inputs may be live"),
    ).toBeInTheDocument();
    expect(fbwLit()).toBeNull();
    expect(isDisabled(await fbwSide("OFF"))).toBe(false);
  });

  it("lights neither side before the mod has said anything, and turning it off still sends the disarm", async () => {
    const fixture = mount("fbw-unread");
    expect(fbwLit()).toBeNull();
    expect(await fbwSide("OFF")).toBeEnabled();

    const off = await fbwSide("OFF");
    act(() => off.click());
    await fbwReads("OFF");
    expect(fixture.transport.sentCommands).toEqual([
      expect.objectContaining({
        command: "vessel.control.setFlyByWire",
        args: { enabled: false },
      }),
    ]);
  });

  it("sends no disarm on unmount when nothing was ever read", async () => {
    const fixture = setupStreamFixture({ pinnedUt: 0, suspendFrames: true });
    navball("fbw-unread-unmount", fixture.Provider).unmount();
    await act(async () => {});
    expect(fixture.transport.sentCommands).toEqual([]);
  });

  it("reads ARMED on a fresh mount when the mod reports the override armed", async () => {
    const fixture = setupStreamFixture({ pinnedUt: 0, suspendFrames: true });
    navball("fbw-reload", fixture.Provider);
    act(() => {
      fixture.emit("vessel.comms", { controlState: 4 });
      fixture.emit("vessel.control", { flyByWire: true });
    });
    await fbwReads("ARMED");
  });

  it("follows the mod when it drops an override the page armed", async () => {
    const fixture = mount("fbw-dropped");
    press("fbw-dropped", "arm-fbw");
    await fbwReads("ARMED");

    act(() => {
      fixture.emit("vessel.control", { flyByWire: false });
    });
    await fbwReads("OFF");
  });

  it("holds OFF while the arm travels, whatever the mod last reported", async () => {
    const fixture = mount("fbw-travel-readback");
    act(() => {
      fixture.emit("vessel.control", { flyByWire: false });
    });
    fixture.transport.holdCommands();
    await click("ARMED");
    await fbwSending("ARMED");

    act(() => {
      fixture.emit("vessel.control", { flyByWire: true });
    });
    await act(async () => {});
    expect(fbwLit()).toBe("OFF");
  });
});

describe("Navball says fly-by-wire is armed when the control surface is out of sight", () => {
  function plain(instanceId: string, fixture: StreamFixture) {
    return render(
      <fixture.Provider>
        <DashboardItemContext.Provider value={{ instanceId }}>
          <NavballComponent config={{}} id={instanceId} w={6} h={8} />
        </DashboardItemContext.Provider>
      </fixture.Provider>,
    );
  }

  it("shows the state and a disarm control on a tile with no control mode, and drops the override from it", async () => {
    const fixture = setupStreamFixture({ pinnedUt: 0, suspendFrames: true });
    fixture.transport.setCommandHandler(() => ({ success: true }));
    plain("fbw-banner", fixture);
    act(() => {
      fixture.emit("vessel.comms", { controlState: 4 });
    });
    expect(fbwLit()).toBeUndefined();

    press("fbw-banner", "arm-fbw");
    await fbwReads("ARMED");

    const off = await fbwSide("OFF");
    act(() => off.click());
    await waitFor(() => expect(fbwLit()).toBeUndefined());
  });

  it("keeps the armed state and a disarm press on the smallest tile, beside the three figures", async () => {
    const fixture = setupStreamFixture({ pinnedUt: 0, suspendFrames: true });
    fixture.transport.setCommandHandler(() => ({ success: true }));
    render(
      <fixture.Provider>
        <DashboardItemContext.Provider value={{ instanceId: "fbw-micro" }}>
          <NavballComponent config={{}} id="fbw-micro" w={3} h={3} />
        </DashboardItemContext.Provider>
      </fixture.Provider>,
    );
    act(() => {
      fixture.emit("vessel.comms", { controlState: 4 });
    });

    press("fbw-micro", "arm-fbw");
    await fbwReads("ARMED");
    expect(screen.getByText("HDG")).toBeInTheDocument();

    const off = await fbwSide("OFF");
    act(() => off.click());
    await waitFor(() => expect(fbwLit()).toBeUndefined());
  });
});

describe("Navball renews the mod's lease on the override it armed", () => {
  it("sends a hold while armed and none after the disarm", async () => {
    const fixture = setupStreamFixture({ pinnedUt: 0, suspendFrames: true });
    const seen: string[] = [];
    fixture.transport.setCommandHandler((command: string) => {
      seen.push(command);
      return { success: true };
    });
    navball("fbw-hold", fixture.Provider);
    act(() => {
      fixture.emit("vessel.comms", { controlState: 4 });
    });
    press("fbw-hold", "arm-fbw");
    await fbwReads("ARMED");

    await waitFor(
      () => expect(seen).toContain("vessel.control.holdFlyByWire"),
      { timeout: 4000 },
    );

    press("fbw-hold", "disarm-fbw");
    await fbwReads("OFF");
    const holds = seen.filter((c) => c === "vessel.control.holdFlyByWire");
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 2000));
    });
    expect(seen.filter((c) => c === "vessel.control.holdFlyByWire")).toEqual(
      holds,
    );
  });
});
