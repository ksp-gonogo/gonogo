import { act, render, screen } from "@ksp-gonogo/test-utils";
import { afterEach, describe, expect, it, vi } from "vitest";
import { setupStreamFixture } from "../test/setupStreamFixture";
import { CommSignalComponent } from "./index";

describe("CommNet Signal while the game loads a scene", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  async function loading(connected: boolean) {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    const fixture = setupStreamFixture({ pinnedUt: 10, suspendFrames: true });
    const { container } = render(
      <fixture.Provider>
        <CommSignalComponent config={{}} id="comms" w={12} h={16} />
      </fixture.Provider>,
    );
    act(() => {
      fixture.emit("comms.link", { connected });
      fixture.emit("vessel.comms", {
        connected,
        signalStrength: 0.87,
        controlState: 2,
      });
      fixture.emit("comms.signal", { strength: 0.87 });
      fixture.emit("comms.delay", { oneWaySeconds: 60 });
      fixture.emit("comms.commandCentre", { displayName: "KSC" });
      fixture.emit("comms.path", {
        hops: [{ from: "probe", to: "KSC", toIsHome: true }],
      });
    });
    const before = container.textContent;
    act(() => {
      fixture.store.setGameState("loading", "FLIGHT");
      vi.advanceTimersByTime(1000);
      fixture.emitFrame();
    });
    return { container, before };
  }

  it("keeps the last figures, marked held, and never claims the signal is lost", async () => {
    const { container, before } = await loading(true);

    expect(before).toContain("87");
    expect(screen.getByRole("img", { name: "Signal 4 of 4" })).toBeTruthy();
    expect(container.textContent).toContain("87");
    expect(container.textContent).toContain("Signal to KSC");
    expect(container.textContent).toContain("1min");
    expect(container.textContent).not.toMatch(/no signal|awaiting/i);
    expect(container.textContent).toMatch(/, loading/i);
  });

  it("goes on saying the link is down when that was the last report", async () => {
    const { container } = await loading(false);

    expect(container.textContent).toContain("LOS");
  });
});
