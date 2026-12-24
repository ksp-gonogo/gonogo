import { DashboardItemContext } from "@ksp-gonogo/core";
import { act, render } from "@ksp-gonogo/test-utils";
import type { ReactElement } from "react";
import { vi } from "vitest";
import { setupStreamFixture } from "./setupStreamFixture";

/** A widget fed a fixture's emits, and the game then starting a scene load over it. */
export function acrossSceneLoad(
  widget: ReactElement,
  emits: readonly { channel: string; value: unknown }[],
  pinnedUt = 10,
) {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  const fixture = setupStreamFixture({ pinnedUt, suspendFrames: true });
  const { container } = render(
    <fixture.Provider>
      <DashboardItemContext.Provider value={{ instanceId: "load" }}>
        {widget}
      </DashboardItemContext.Provider>
    </fixture.Provider>,
  );
  act(() => {
    for (const { channel, value } of emits) fixture.emit(channel, value);
    fixture.emitFrame();
  });
  return {
    container,
    fixture,
    load() {
      act(() => {
        fixture.store.setGameState("loading", "FLIGHT");
        vi.advanceTimersByTime(1000);
        fixture.emitFrame();
      });
    },
  };
}
