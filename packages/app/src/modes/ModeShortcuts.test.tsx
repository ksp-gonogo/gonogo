import "@ksp-gonogo/core";
import {
  TelemetryClient,
  TelemetryProvider,
  TimelineStore,
  ViewClock,
} from "@ksp-gonogo/sitrep-client";
import {
  getScreenMode,
  resetScreenModeForTests,
} from "@ksp-gonogo/sitrep-sdk/spine";
import {
  createFakeWallClock,
  StubTransport,
} from "@ksp-gonogo/sitrep-sdk/testing";
import { act, render } from "@ksp-gonogo/test-utils";
import { afterEach, describe, expect, it } from "vitest";
import { ModeShortcuts } from "./ModeShortcuts";

function setup(scene: string) {
  const wall = createFakeWallClock();
  const transport = new StubTransport();
  const client = new TelemetryClient(transport);
  const clock = new ViewClock({
    nowWall: wall.now,
    warpRate: () => 1,
    delaySeconds: () => 0,
  });
  const store = new TimelineStore(clock);
  clock.scrubTo(10);
  render(
    <TelemetryProvider client={client} store={store}>
      <ModeShortcuts />
      <input aria-label="Name" />
    </TelemetryProvider>,
  );
  act(() => {
    transport.emit("spaceCenter.scene", { scene });
    store.beginFrame();
  });
}

/** Presses Ctrl+P (this test browser is not a Mac) on `target`, and says whether the browser was kept from printing. */
function pressCtrlP(target: EventTarget = window): boolean {
  const e = new KeyboardEvent("keydown", {
    key: "p",
    ctrlKey: true,
    bubbles: true,
    cancelable: true,
  });
  act(() => {
    target.dispatchEvent(e);
  });
  return e.defaultPrevented;
}

describe("a mode's keyboard shortcut", () => {
  afterEach(() => {
    act(() => resetScreenModeForTests());
  });

  it("enters Planning on this screen in flight, and leaves it on a second press", () => {
    setup("Flight");
    expect(pressCtrlP()).toBe(true);
    expect(getScreenMode()?.mode).toBe("planning");
    pressCtrlP();
    expect(getScreenMode()).toBeUndefined();
  });

  it("enters Planning in the vehicle editor too", () => {
    setup("Editor");
    pressCtrlP();
    expect(getScreenMode()?.mode).toBe("planning");
  });

  it("leaves the browser to print in a scene Planning cannot be entered in", () => {
    setup("SpaceCenter");
    expect(pressCtrlP()).toBe(false);
    expect(getScreenMode()).toBeUndefined();
  });

  it("does nothing while the operator types in a field", () => {
    setup("Flight");
    const field = document.querySelector("input");
    expect(pressCtrlP(field ?? window)).toBe(false);
    expect(getScreenMode()).toBeUndefined();
  });
});
