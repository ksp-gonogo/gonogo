import {
  TelemetryClient,
  TelemetryProvider,
  TimelineStore,
  ViewClock,
} from "@ksp-gonogo/sitrep-client";
import { StubTransport } from "@ksp-gonogo/sitrep-sdk/testing";
import { act, render } from "@ksp-gonogo/test-utils";
import { describe, expect, it } from "vitest";
import { useTimelineKey } from "./useTimelineKey";

function game() {
  const transport = new StubTransport();
  const client = new TelemetryClient(transport);
  const clock = new ViewClock({
    nowWall: () => 0,
    warpRate: () => 1,
    delaySeconds: () => 0,
  });
  const store = new TimelineStore(clock);
  clock.suspendFrames();
  client.attachStore(store);
  client.subscribe("vessel.orbit", () => {});
  const report = (validAt: number, timelineEpoch: number) =>
    act(() => {
      transport.emit("vessel.orbit", {}, { validAt, timelineEpoch });
      store.beginFrame();
      clock.emitFrame();
    });
  return { client, store, report };
}

describe("useTimelineKey", () => {
  const seen: Record<string, number | undefined> = {};
  function Probe({ id }: { id: string }) {
    seen[id] = useTimelineKey();
    return null;
  }
  const tree = ({ client, store }: ReturnType<typeof game>) => (
    <TelemetryProvider client={client} store={store}>
      <Probe id="a" />
      <Probe id="b" />
    </TelemetryProvider>
  );

  it("is nothing with no provider mounted", () => {
    render(<Probe id="none" />);
    expect(seen.none).toBeUndefined();
  });

  it("goes up at a load and at a restart, and is one number for every reader", () => {
    const first = game();
    const { rerender } = render(tree(first));
    first.report(10, 0);
    const start = seen.a as number;
    first.report(11, 0);
    expect(seen.a).toBe(start);

    first.report(5, 1);
    const loaded = seen.a as number;
    expect(loaded).toBeGreaterThan(start);
    expect(seen.b).toBe(loaded);

    const second = game();
    rerender(tree(second));
    second.report(5, 1);
    expect(seen.a).toBeGreaterThan(loaded);
    expect(seen.b).toBe(seen.a);
  });
});
