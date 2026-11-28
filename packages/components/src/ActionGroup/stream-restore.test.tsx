import { clearActionHandlers, DashboardItemContext } from "@ksp-gonogo/core";
import { act, render } from "@ksp-gonogo/test-utils";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  paddleMark,
  paddleOf,
  paddleWord,
  pressOpposite,
} from "../test/actionGroupPaddle";
import { isDisabled } from "../test/isDisabled";
import { setupStreamFixture } from "../test/setupStreamFixture";
import { ActionGroupComponent } from "./index";

const CONTROL = {
  sas: true,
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

afterEach(() => {
  clearActionHandlers();
  vi.useRealTimers();
});

describe("ActionGroup across a stream drop and restore", () => {
  it("never draws the disabled dash, greys the press while the stream is down, and keeps the last value pressable while it is drawn held with the stream up", async () => {
    vi.useFakeTimers();
    const fixture = setupStreamFixture({ suspendFrames: true });
    const commandHandler = vi.fn(() => ({ ok: true }));
    fixture.transport.setCommandHandler(commandHandler);
    render(
      <fixture.Provider>
        <DashboardItemContext.Provider value={{ instanceId: "ag-restore" }}>
          <ActionGroupComponent
            config={{ actionGroupId: "SAS" }}
            id="ag-restore"
            w={6}
            h={6}
          />
        </DashboardItemContext.Provider>
      </fixture.Provider>,
    );
    const frames: string[] = [];
    const sample = () =>
      frames.push(
        `${paddleWord("SAS")}|${paddleMark("SAS") ? "held" : "current"}|${isDisabled(paddleOf("SAS")) ? "disabled" : "enabled"}`,
      );

    act(() => {
      fixture.emit("vessel.control", CONTROL);
    });
    sample();

    act(() => {
      fixture.store.setTransportConnected(false);
      vi.advanceTimersByTime(20000);
      fixture.emitFrame();
    });
    sample();

    act(() => {
      fixture.store.setTransportConnected(true);
      fixture.store.setGameState("loading", "FLIGHT");
      vi.advanceTimersByTime(1000);
      fixture.emitFrame();
    });
    sample();

    act(() => {
      fixture.store.setGameState("ready", "FLIGHT");
      fixture.emitFrame();
    });
    sample();

    act(() => {
      fixture.emit("vessel.control", { ...CONTROL, sas: false });
    });
    sample();

    expect(frames.some((f) => f.startsWith("null"))).toBe(false);
    expect(frames[0]).toBe("ON|current|enabled");
    expect(frames[1]).toBe("ON|held|disabled");
    expect(frames[2]).toBe("ON|held|enabled");
    expect(frames[4]).toBe("OFF|current|enabled");
    act(() => {
      fixture.store.setTransportConnected(false);
      fixture.emitFrame();
    });
    act(() => {
      pressOpposite("SAS");
    });
    // Nothing is sent while the stream is down, however often it is pressed.
    await act(async () => {});
    expect(commandHandler).not.toHaveBeenCalled();

    act(() => {
      fixture.store.setTransportConnected(true);
      fixture.emitFrame();
    });
    act(() => {
      pressOpposite("SAS");
    });
    // With the stream back the press goes, naming the explicit opposite of the last value (OFF); the reply lands a microtask later.
    await act(async () => {});
    expect(commandHandler).toHaveBeenCalledTimes(1);
    expect(commandHandler).toHaveBeenCalledWith("vessel.control.setSas", {
      enabled: true,
    });
  });
});
