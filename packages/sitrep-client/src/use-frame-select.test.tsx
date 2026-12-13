import { act, render } from "@ksp-gonogo/test-utils";
import { describe, expect, it } from "vitest";
import { TelemetryClient } from "./client";
import { TelemetryProvider } from "./context";
import { StubTransport } from "./stub-transport";
import { TimelineStore } from "./timeline-store";
import { useFrameSelect, utNowOf } from "./use-frame-select";
import { ViewClock } from "./view-clock";

describe("useFrameSelect", () => {
  it("renders its caller on a frame only when what it selects has changed", () => {
    const client = new TelemetryClient(new StubTransport());
    const clock = new ViewClock();
    clock.suspendFrames();
    const store = new TimelineStore(clock);
    let lit = false;
    let renders = 0;
    let seen: boolean | undefined;
    function Probe() {
      renders++;
      seen = useFrameSelect(() => lit);
      return null;
    }
    render(
      <TelemetryProvider client={client} store={store}>
        <Probe />
      </TelemetryProvider>,
    );
    const mounted = renders;
    act(() => {
      clock.emitFrame();
      clock.emitFrame();
    });
    expect(renders).toBe(mounted);
    expect(seen).toBe(false);

    lit = true;
    act(() => clock.emitFrame());
    expect(seen).toBe(true);
    expect(renders).toBeGreaterThan(mounted);
    const changed = renders;
    act(() => clock.emitFrame());
    expect(renders).toBe(changed);

    client.dispose();
  });

  it("hands select no clock when no provider is mounted", () => {
    let seen: number | undefined = 999;
    function Probe() {
      seen = useFrameSelect(utNowOf);
      return null;
    }
    render(<Probe />);
    expect(seen).toBeUndefined();
  });
});
