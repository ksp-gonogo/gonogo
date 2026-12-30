import {
  clearRegistry,
  ErrorBoundary,
  registerComponent,
} from "@ksp-gonogo/core";
import {
  act,
  fireEvent,
  render,
  StubTransport,
  screen,
} from "@ksp-gonogo/sitrep-sdk/testing";
import { ModalProvider } from "@ksp-gonogo/ui";
import { useState } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ANALYTICS_CONSENT_KEY } from "../analytics/AnalyticsConsentService";
import { MainScreen } from "../screens/MainScreen";
import { resetSitrepRuntimeForTests } from "../telemetry/sitrepRuntime";

/** A widget that keeps what the operator types in itself, and declares no Topic, as the Script Editor does. */
function Notepad() {
  const [text, setText] = useState("");
  return (
    <textarea
      aria-label="Notes"
      value={text}
      onChange={(e) => setText(e.target.value)}
    />
  );
}

const settle = () =>
  act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 60));
  });

describe("what the operator has typed in a widget, across a restart of the game", () => {
  beforeEach(() => {
    clearRegistry();
    resetSitrepRuntimeForTests();
    localStorage.clear();
    localStorage.setItem(ANALYTICS_CONSENT_KEY, "disabled");
    localStorage.setItem(
      "gonogo.missionProfiles.main",
      JSON.stringify([
        {
          id: "p",
          name: "Notes",
          screen: "main",
          items: [{ i: "n1", componentId: "notepad" }],
          layout: { lg: [{ i: "n1", x: 0, y: 0, w: 6, h: 6 }] },
          updatedAt: 1,
        },
      ]),
    );
    localStorage.setItem(
      "gonogo.missionProfiles.current.main",
      JSON.stringify("p"),
    );
    localStorage.setItem("gonogo.missionProfiles.schema.main", "2");
    vi.stubGlobal(
      "ResizeObserver",
      class {
        observe() {}
        unobserve() {}
        disconnect() {}
      },
    );
    registerComponent({
      id: "notepad",
      name: "Notepad",
      description: "Keeps notes.",
      tags: [],
      component: Notepad,
    });
  });
  afterEach(() => vi.unstubAllGlobals());

  const hello = (transport: StubTransport, bootId: string) =>
    act(() =>
      transport.emitRaw({
        type: "hello",
        bootId,
        timelineEpoch: 0,
        modVersion: "1",
        contractMajor: 52,
        contractMinor: 28,
      } as Parameters<StubTransport["emitRaw"]>[0]),
    );
  const scene = (transport: StubTransport, name: string, ut: number) =>
    act(() =>
      transport.emit(
        "spaceCenter.scene",
        { scene: name },
        { validAt: ut, deliveredAt: ut },
      ),
    );

  it("is still there once the new game has loaded its flight", async () => {
    const transport = new StubTransport();
    const { unmount } = render(
      <ErrorBoundary>
        <ModalProvider>
          <MainScreen transport={transport} />
        </ModalProvider>
      </ErrorBoundary>,
    );
    await settle();
    hello(transport, "first");
    await settle();
    scene(transport, "Flight", 10);
    await settle();
    fireEvent.change(screen.getByLabelText("Notes"), {
      target: { value: "print 1." },
    });

    hello(transport, "second");
    await settle();
    scene(transport, "MainMenu", 0);
    await settle();
    scene(transport, "Flight", 10);
    await settle();
    expect(screen.getByLabelText("Notes")).toHaveValue("print 1.");
    unmount();
    await act(async () => {});
  });
});
