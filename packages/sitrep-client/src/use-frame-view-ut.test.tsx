import { act, renderHook } from "@ksp-gonogo/test-utils";
import type { ReactNode } from "react";
import { describe, expect, it } from "vitest";
import { TelemetryClient } from "./client";
import { TelemetryProvider } from "./context";
import { makeMeta, StubTransport } from "./stub-transport";
import { TimelineStore } from "./timeline-store";
import { useFrameViewUt } from "./use-frame-view-ut";
import { useStream } from "./use-stream";
import { ViewClock } from "./view-clock";

const TOPIC = "vessel.target";

function mount() {
  const clock = new ViewClock({ warpRate: () => 1, delaySeconds: () => 0 });
  clock.suspendFrames();
  const store = new TimelineStore(clock);
  const client = new TelemetryClient(new StubTransport());
  const wrapper = ({ children }: { children: ReactNode }) => (
    <TelemetryProvider client={client} store={store}>
      {children}
    </TelemetryProvider>
  );
  return { clock, store, wrapper };
}

describe("useFrameViewUt", () => {
  it("is undefined with no provider mounted", () => {
    expect(renderHook(() => useFrameViewUt()).result.current).toBeUndefined();
  });

  it("moves with the store's frame, in the one draw the readings change in", () => {
    const { clock, store, wrapper } = mount();
    let draws = 0;
    const { result } = renderHook(
      () => {
        draws++;
        return { ut: useFrameViewUt(), reading: useStream<number>(TOPIC) };
      },
      { wrapper },
    );
    const arrive = (validAt: number) =>
      act(() => {
        store.ingest(TOPIC, {
          validAt,
          payload: validAt,
          meta: makeMeta({ validAt, deliveredAt: validAt }),
          epoch: 0,
        });
        clock.emitFrame();
        store.beginFrame();
      });
    arrive(10);
    draws = 0;

    arrive(20);

    expect(result.current.ut?.magnitude).toBe(20);
    expect(result.current.reading).toMatchObject({ value: 20 });
    expect(draws).toBe(1);
  });
});
