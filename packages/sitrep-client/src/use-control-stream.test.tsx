import { act, render, screen, waitFor } from "@ksp-gonogo/test-utils";
import { afterEach, describe, expect, it, vi } from "vitest";
import { TelemetryClient } from "./client";
import { TelemetryProvider } from "./context";
import * as controlStreamModel from "./control-stream-model";
import { createFakeWallClock } from "./fake-wall-clock";
import { StubTransport } from "./stub-transport";
import { TimelineStore } from "./timeline-store";
import { useControlStream } from "./use-control-stream";
import { ViewClock } from "./view-clock";

/**
 * Local, self-contained stream fixture: same pattern `use-route-commands.
 * test.tsx` and `use-command.test.tsx` use (sitrep-client can't depend on
 * `@ksp-gonogo/components`' `setupStreamFixture`, which sits above it in
 * the dependency graph).
 */
function setupFixture({ suspendFrames = false } = {}) {
  const wall = createFakeWallClock();
  const transport = new StubTransport();
  const client = new TelemetryClient(transport);
  const clock = new ViewClock({
    nowWall: wall.now,
    warpRate: () => 1,
    delaySeconds: () => 0,
  });
  const store = new TimelineStore(clock);
  if (suspendFrames) clock.suspendFrames();

  function Provider({ children }: { children: React.ReactNode }) {
    return (
      <TelemetryProvider client={client} store={store}>
        {children}
      </TelemetryProvider>
    );
  }

  /** One frame through the clock and the store both, which is what a live animation frame delivers. */
  function emitFrame() {
    clock.emitFrame();
    store.beginFrame();
  }

  return { transport, client, store, wall, Provider, emitFrame };
}

// A probe that renders the hook's return as inspectable text.
function Probe({ value }: { value: number | null }) {
  const s = useControlStream("vessel.control.throttle", value, {
    label: "Throttle",
    range: "unit",
  });
  return (
    <div>
      <span data-testid="delay">{String(s.oneWaySeconds)}</span>
      <span data-testid="label">{s.label}</span>
      <span data-testid="echo-count">{s.echo.length}</span>
      <span data-testid="in-transit-count">{s.inTransit.length}</span>
    </div>
  );
}

/** The newest commanded sample on the strip, the one drawn at the left edge. */
function NewestProbe({ value }: { value: number | null }) {
  const s = useControlStream("vessel.control.throttle", value, {
    label: "Throttle",
    range: "unit",
  });
  return <span data-testid="newest">{String(s.inTransit[0]?.value)}</span>;
}

function mountProbe(value: number | null) {
  const fixture = setupFixture();
  render(
    <fixture.Provider>
      <Probe value={value} />
    </fixture.Provider>,
  );
  return fixture;
}

describe("useControlStream", () => {
  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it("does not render again for a delay report that carries the same figure", async () => {
    const { transport, Provider } = setupFixture({ suspendFrames: true });
    let renders = 0;
    function CountedStream() {
      renders += 1;
      /* Commands nothing: a value is sent on a timer, and its own send and answer are renders. */
      const { oneWaySeconds } = useControlStream(
        "vessel.control.throttle",
        null,
        { label: "Throttle", range: "unit" },
      );
      return <span data-testid="one-way">{String(oneWaySeconds)}</span>;
    }
    render(
      <Provider>
        <CountedStream />
      </Provider>,
    );
    /* Holds on for the frame the report is drawn on, so a render it causes is counted. */
    const report = (seconds: number) =>
      act(async () => {
        transport.emit("comms.delay", { oneWaySeconds: seconds });
        await new Promise((resolve) => requestAnimationFrame(resolve));
        await new Promise((resolve) => requestAnimationFrame(resolve));
      });
    await report(4);
    expect(screen.getByTestId("one-way").textContent).toBe("4");
    const before = renders;
    await report(4);
    expect(renders).toBe(before);
    await report(5);
    expect(screen.getByTestId("one-way").textContent).toBe("5");
  });

  it("draws an input queued from another screen of the centre on a strip this screen never touched", async () => {
    vi.useFakeTimers();
    const { transport, wall } = mountProbe(null);
    act(() => {
      transport.emit("comms.delay", { oneWaySeconds: 20 });
      transport.emit("system.uplink.pending", {
        pending: [
          {
            id: "engine-1",
            clientRequestId: "station-ab12:c9",
            command: "vessel.control.setThrottle",
            label: "Throttle",
            topic: "",
            vantage: "ground:Kerbin: KSC",
            dispatchedAt: 0,
            oneWaySeconds: 20,
            commandedValue: 0.8,
          },
        ],
      });
    });
    for (let i = 0; i < 5; i++) {
      wall.advanceBy(0.1);
      // eslint-disable-next-line no-await-in-loop
      await act(async () => {
        await vi.advanceTimersByTimeAsync(100);
      });
    }
    expect(transport.sentCommands).toEqual([]);
    expect(
      Number(screen.getByTestId("in-transit-count").textContent),
    ).toBeGreaterThan(0);
  });

  it("keeps drawing another screen's newer input once it has left the queue, rather than this screen's older one", async () => {
    vi.useFakeTimers();
    const fixture = setupFixture();
    render(
      <fixture.Provider>
        <NewestProbe value={1} />
      </fixture.Provider>,
    );
    const { transport, wall } = fixture;
    const zero = {
      id: "engine-2",
      clientRequestId: "main-cd34:c1",
      command: "vessel.control.setThrottle",
      label: "Throttle",
      topic: "",
      vantage: "ground:Kerbin: KSC",
      dispatchedAt: 5,
      oneWaySeconds: 20,
      commandedValue: 0,
    };
    let ut = 0;
    const tick = async (n: number) => {
      for (let i = 0; i < n; i++) {
        ut += 0.1;
        wall.advanceBy(0.1);
        // eslint-disable-next-line no-await-in-loop
        await act(async () => {
          await vi.advanceTimersByTimeAsync(100);
        });
      }
    };
    const at = () => ({ validAt: ut, deliveredAt: ut });
    act(() => {
      transport.emit("comms.delay", { oneWaySeconds: 20 }, at());
    });
    await tick(5);
    // The main screen's ZERO, sent after this screen's FULL.
    act(() => {
      transport.emit(
        "system.uplink.pending",
        { pending: [{ ...zero, dispatchedAt: ut }] },
        at(),
      );
    });
    await tick(5);
    expect(screen.getByTestId("newest").textContent).toBe("0");
    // Answered: the ZERO leaves the queue, and the craft was last told 0.
    act(() => {
      transport.emit("system.uplink.pending", { pending: [] }, at());
    });
    await tick(5);
    expect(screen.getByTestId("newest").textContent).toBe("0");
  });

  it("sends nothing and logs no command while the value is null, even with a readback arriving", async () => {
    vi.useFakeTimers();
    const { transport, wall } = mountProbe(null);
    act(() => {
      transport.emit("comms.delay", { oneWaySeconds: 1 });
      transport.emit("vessel.control", { throttle: 0.42 });
    });
    for (let i = 0; i < 10; i++) {
      wall.advanceBy(0.1);
      // eslint-disable-next-line no-await-in-loop
      await act(async () => {
        await vi.advanceTimersByTimeAsync(50);
      });
    }
    expect(transport.sentCommands).toEqual([]);
    expect(screen.getByTestId("in-transit-count").textContent).toBe("0");
  });

  it("sends a value it is given, so the null case above is not passing on a stream that never sends", async () => {
    vi.useFakeTimers();
    const { transport } = mountProbe(0.5);
    expect(transport.sentCommands).toEqual([]);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(300);
    });
    expect(transport.sentCommands).toEqual([
      expect.objectContaining({
        command: "vessel.control.setThrottle",
        args: { value: 0.5 },
      }),
    ]);
  });

  it("sends a value equal to the last one sent once the value has been withdrawn and given again", async () => {
    vi.useFakeTimers();
    const fixture = setupFixture();
    const { rerender } = render(
      <fixture.Provider>
        <Probe value={0} />
      </fixture.Provider>,
    );
    await act(async () => {
      await vi.advanceTimersByTimeAsync(300);
    });
    expect(fixture.transport.sentCommands).toHaveLength(1);

    rerender(
      <fixture.Provider>
        <Probe value={null} />
      </fixture.Provider>,
    );
    await act(async () => {
      await vi.advanceTimersByTimeAsync(300);
    });
    rerender(
      <fixture.Provider>
        <Probe value={0} />
      </fixture.Provider>,
    );
    await act(async () => {
      await vi.advanceTimersByTimeAsync(300);
    });
    expect(fixture.transport.sentCommands).toHaveLength(2);
  });

  it.each([
    ["a station's link to the main screen dropped", "peerDisconnected"],
    ["the transport gave up on it", "undelivered"],
    ["the transport's queue was full", "sendQueueFull"],
    ["the client was shut down", "disposed"],
  ])("sends the same value again when a send never reached the mod because %s", async (_name, code) => {
    vi.useFakeTimers();
    const fixture = setupFixture();
    let answered = 0;
    fixture.transport.setCommandHandler(() => {
      answered += 1;
      if (answered === 1) {
        throw Object.assign(new Error("never reached the mod"), { code });
      }
      return { success: true };
    });
    render(
      <fixture.Provider>
        <Probe value={0} />
      </fixture.Provider>,
    );
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1000);
    });
    expect(fixture.transport.sentCommands).toHaveLength(2);
  });

  it.each([
    ["dropped at a relay", "continuousInputWouldWait"],
    ["refused by the mod", "commandUnavailable"],
  ])("sends once when the mod answers a send as %s", async (_name, code) => {
    vi.useFakeTimers();
    const fixture = setupFixture();
    fixture.transport.setCommandHandler(() => {
      throw Object.assign(new Error("answered"), { code });
    });
    render(
      <fixture.Provider>
        <Probe value={0} />
      </fixture.Provider>,
    );
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1000);
    });
    expect(fixture.transport.sentCommands).toHaveLength(1);
  });

  it("surfaces the channel label and the one-way delay from comms.delay", async () => {
    // Fake timers, as every sibling test does: a non-null value makes the hook's 100ms coalescing interval (use-control-stream.tsx) dispatch a command on its first tick, and left on the real clock that tick lands after this test body returns, updating Probe outside act().
    vi.useFakeTimers();
    const { transport } = mountProbe(0.5);
    expect(screen.getByTestId("label").textContent).toBe("Throttle");

    act(() => {
      transport.emit("comms.delay", { oneWaySeconds: 1.6 });
    });

    expect(screen.getByTestId("delay").textContent).toBe("1.6");
  });

  it("collects the readback topic field as echo samples", async () => {
    // Fake timers active before mount (see the two tests below for why):
    // the echo lands in the ring via the coalescing interval, and the
    // derived strip only re-samples the ring on the next `nowUt` tick, so
    // both the interval AND the wall clock need to keep moving, not just
    // advance once.
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const { transport, wall } = mountProbe(0.5);
    act(() => {
      transport.emit("comms.delay", { oneWaySeconds: 1 });
      transport.emit("vessel.control", { throttle: 0.42 });
    });
    for (let i = 0; i < 10; i++) {
      wall.advanceBy(0.1);
      // eslint-disable-next-line no-await-in-loop
      await act(async () => {
        await vi.advanceTimersByTimeAsync(50);
      });
    }
    expect(
      Number(screen.getByTestId("echo-count").textContent),
    ).toBeGreaterThan(0);
  });

  it("keeps no record of an input that went unanswered", async () => {
    vi.useFakeTimers();
    const fixture = setupFixture();
    // Nothing answers, and the round trip is two seconds, so each input is given up on.
    fixture.transport.holdCommands();
    fixture.client.setDelaySource(() => 1);
    const { rerender } = render(
      <fixture.Provider>
        <Probe value={0.1} />
      </fixture.Provider>,
    );
    for (const value of [0.3, 0.5, 0.7]) {
      // eslint-disable-next-line no-await-in-loop
      await act(async () => {
        await vi.advanceTimersByTimeAsync(300);
      });
      rerender(
        <fixture.Provider>
          <Probe value={value} />
        </fixture.Provider>,
      );
    }
    await act(async () => {
      await vi.advanceTimersByTimeAsync(10_000);
    });
    const sent = fixture.transport.sentCommands.map((c) => c.requestId);
    // An input that is given up on is sent again, so the newest is always still on its way.
    const lost = sent.filter(
      (id) => fixture.client.getCommand(id).phase === "lost",
    );
    expect(lost.length).toBeGreaterThanOrEqual(3);

    // A kept loss is asked about on every change the client reports, for as long as the widget is mounted.
    const asked = vi.spyOn(fixture.client, "getCommand");
    act(() => {
      fixture.transport.emit("comms.delay", { oneWaySeconds: 1 });
      fixture.transport.emit("comms.delay", { oneWaySeconds: 2 });
    });
    expect(asked.mock.calls.filter(([id]) => lost.includes(id))).toHaveLength(
      0,
    );
  });

  it("follows the clock only while a delay long enough to draw a strip is in force", async () => {
    const fixture = setupFixture({ suspendFrames: true });
    let renders = 0;
    function Counted() {
      renders++;
      useControlStream("vessel.control.throttle", 0.5, {
        label: "Throttle",
        range: "unit",
      });
      return null;
    }
    const at = { validAt: 100, deliveredAt: 100 };
    render(
      <fixture.Provider>
        <Counted />
      </fixture.Provider>,
    );
    await act(async () => {
      fixture.transport.emit("comms.delay", { oneWaySeconds: 0.001 }, at);
    });
    // The first frame carries the sample to every reader of it.
    await act(async () => fixture.emitFrame());
    const settled = renders;
    for (let frame = 0; frame < 5; frame++) {
      await act(async () => {
        fixture.wall.advanceBy(0.016);
        fixture.emitFrame();
      });
    }
    expect(renders).toBe(settled);

    await act(async () => {
      fixture.transport.emit("comms.delay", { oneWaySeconds: 20 }, at);
    });
    const delayed = renders;
    for (let frame = 0; frame < 5; frame++) {
      await act(async () => {
        fixture.wall.advanceBy(0.016);
        fixture.emitFrame();
      });
    }
    expect(renders).toBeGreaterThanOrEqual(delayed + 5);
    await act(async () => {});
  });

  it("bounds the ring on every coalesced tick even while the channel sits on a direct/no-delay link", async () => {
    // Regression for the bug: the derived-strip memo early-returns before
    // ever calling `trimBySpan` while `oneWaySeconds` is null/low, so a cap
    // that only lived in that branch let `commandRing` grow forever on a
    // direct link. The real fix is `recordSample`, which caps unconditionally
    // on every push (proven directly, no timers needed, in
    // `control-stream-model.test.ts`); this test proves the WIRING: the
    // interval calls it regardless of delay state, by spying on the shared
    // export the interval and the derived-strip path both go through. Fake
    // timers must be active BEFORE mount, so the effect's `setInterval` is
    // registered against the fake clock (registering it first, then faking
    // timers, would leave it running on real time, unaffected by
    // `advanceTimersByTimeAsync`).
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const recordSpy = vi.spyOn(controlStreamModel, "recordSample");
    mountProbe(0.5); // no comms.delay ever emitted -> oneWaySeconds stays null

    // Far more coalesced ticks (100ms cadence) than MAX_SAMPLES (600) would allow if nothing capped them.
    await act(async () => {
      await vi.advanceTimersByTimeAsync(700 * 100);
    });

    // The command push happens on every tick regardless of delay: it was
    // called, capping as it went, not skipped because the widget never
    // looked at the result.
    expect(recordSpy.mock.calls.length).toBeGreaterThanOrEqual(700);
  });

  it("keeps sampling the readback on the same coalesced cadence as the command ring, not only on change", async () => {
    // Regression for the bug: the readback effect used to fire only when
    // `echoRaw` CHANGED, so a steady confirmed value produced exactly one
    // echo sample, which ages out of the [2T,3T] confirmed zone the moment
    // more than 3T of simulated time passes with no further change, leaving
    // the confirmed zone (and `hasDeviation`) permanently empty at a held
    // value. Sampling every tick keeps it populated. Fake timers active
    // before mount, same reason as the test above.
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const { transport, wall } = mountProbe(0.5);
    const oneWaySeconds = 0.1; // span = 0.3s: short, so the test needn't run long

    act(() => {
      transport.emit("comms.delay", { oneWaySeconds });
      transport.emit("vessel.control", { throttle: 0.42 }); // steady: never changes again
    });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(50);
    });
    expect(screen.getByTestId("delay").textContent).toBe(String(oneWaySeconds));

    // Advance simulated UT well past the 3T (0.3s) span while the
    // coalescing interval keeps ticking, in lockstep (`wall` + the fake
    // clock), so `nowUt` genuinely moves and old samples really do age out.
    for (let i = 0; i < 10; i++) {
      wall.advanceBy(0.05);
      // eslint-disable-next-line no-await-in-loop
      await act(async () => {
        await vi.advanceTimersByTimeAsync(50);
      });
    }

    // 0.5s of simulated time has passed (> the 0.3s confirmed-zone span)
    // since the single change-triggered echo would have arrived: a
    // change-only sampler would have let it age out, leaving the confirmed
    // zone empty.
    expect(
      Number(screen.getByTestId("echo-count").textContent),
    ).toBeGreaterThan(0);
  });
});

/**
 * `comms.delay` reports the active craft's path home, whoever is asking, and
 * this hook reads it straight off the topic rather than through the view
 * clock. So a pilot at the craft's own vantage, whose commands execute with no
 * light-time at all, would still be drawn seconds of in-transit flight on a
 * control that has already answered.
 */
describe("useControlStream at the craft's own vantage", () => {
  const CRAFT = "vessel:abc-123";

  function mountAtVantage(vantage: string | undefined) {
    const fixture = setupFixture({ suspendFrames: true });
    render(
      <fixture.Provider>
        <Probe value={0.5} />
      </fixture.Provider>,
    );
    act(() => {
      fixture.transport.emit("comms.delay", { oneWaySeconds: 1.6 });
      /*
       * Two samples a light-time apart: the confirmed edge sits a delay behind
       * the newest, so a lone point leaves `vessel.orbit` unreadable at view
       * time for reasons that have nothing to do with the vantage.
       */
      for (const validAt of [0, 10]) {
        fixture.transport.emit(
          "vessel.orbit",
          {
            referenceBodyIndex: 1,
            sma: 700_000,
            ecc: 0.01,
            inc: 0,
            lan: 0,
            argPe: 0,
            meanAnomalyAtEpoch: 0,
            epoch: 10,
            mu: 3.5316e12,
            meta: { source: CRAFT, quality: 0 },
          },
          { validAt, deliveredAt: validAt },
        );
      }
      if (vantage) fixture.client.setVantage(vantage);
      fixture.emitFrame();
    });
    return fixture;
  }

  it("reports no delay when the session is standing on the craft it commands", async () => {
    mountAtVantage(CRAFT);
    await waitFor(() =>
      expect(screen.getByTestId("delay").textContent).toBe("0"),
    );
  });

  it("still reports the ground's light-time for an operator at a centre", async () => {
    mountAtVantage("ground:Kerbal Space Center");
    await waitFor(() =>
      expect(screen.getByTestId("delay").textContent).toBe("1.6"),
    );
  });
});
