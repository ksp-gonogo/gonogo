import type { ServerMessage } from "@ksp-gonogo/sitrep-sdk";
import { CommandErrorCode, FaultCode, Staleness } from "@ksp-gonogo/sitrep-sdk";
import {
  type RailedCommand,
  type RailRegistry,
  RailRegistryContext,
} from "@ksp-gonogo/sitrep-sdk/spine";
import {
  render as bareRender,
  installTestHost,
} from "@ksp-gonogo/sitrep-sdk/testing";
import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@ksp-gonogo/test-utils";
import { CommandDelay } from "@ksp-gonogo/ui-kit";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { LOSS_MARGIN, TelemetryClient } from "./client";
import type { Clock } from "./clock";
import { TelemetryProvider, useViewClockOptional } from "./context";
import { createFakeWallClock } from "./fake-wall-clock";
import { makeMeta, StubTransport } from "./stub-transport";
import { TimelineStore } from "./timeline-store";
import type {
  Transport,
  TransportStatus,
  UndeliveredCommand,
} from "./transport";
import { useCommand } from "./use-command";
import { ViewClock } from "./view-clock";

function Deploy() {
  const cmd = useCommand("deploy");
  return (
    <div>
      <button
        type="button"
        onClick={() => {
          // Fire-and-forget from a click handler, same as most real
          // dispatch call sites; `status` is what the test observes, not
          // the promise, but it still must be caught to avoid an unhandled
          // rejection when a command loses/errors.
          cmd.dangerouslySendWithoutInput(9).catch(() => {});
        }}
      >
        go
      </button>
      <span>phase:{cmd.status.phase}</span>
      <span>
        eta:{cmd.status.phase === "in-flight" ? cmd.status.etaConfirm : "none"}
      </span>
    </div>
  );
}

/** See client.test.ts for the identical double: kept local here so this
 * test file stays self-contained. */
class FakeClock implements Clock {
  private currentUt: number;
  private pending: { atUt: number; fn: () => void; cancelled: boolean }[] = [];

  constructor(startUt = 0) {
    this.currentUt = startUt;
  }

  now(): number {
    return this.currentUt;
  }

  schedule(atUt: number, fn: () => void): () => void {
    const callback = { atUt, fn, cancelled: false };
    this.pending.push(callback);
    return () => {
      callback.cancelled = true;
    };
  }

  advanceTo(ut: number): void {
    this.currentUt = ut;
    const due = this.pending.filter((cb) => !cb.cancelled && cb.atUt <= ut);
    this.pending = this.pending.filter((cb) => cb.cancelled || cb.atUt > ut);
    for (const cb of due) cb.fn();
  }
}

class EtaTransport implements Transport {
  readonly status: TransportStatus = "connected";
  private readonly messageListeners = new Set<
    (message: ServerMessage) => void
  >();
  private readonly undeliveredListeners = new Set<
    (command: UndeliveredCommand) => void
  >();

  constructor(private readonly eta: number | undefined) {}

  predictConfirmEta(): number | undefined {
    return this.eta;
  }

  send(): void {
    // Test drives responses manually, through `deliver`.
  }

  onMessage(listener: (message: ServerMessage) => void): () => void {
    this.messageListeners.add(listener);
    return () => this.messageListeners.delete(listener);
  }

  onStatusChange(): () => void {
    return () => {};
  }

  /** The late reply: what a real transport does when the socket comes back and
   *  it flushes what it queued while the link was down. */
  deliver(message: ServerMessage): void {
    for (const listener of this.messageListeners) listener(message);
  }

  onUndelivered(listener: (command: UndeliveredCommand) => void): () => void {
    this.undeliveredListeners.add(listener);
    return () => this.undeliveredListeners.delete(listener);
  }

  /** The give-up: what `WebSocketTransport` does with what it queued when the
   *  link never comes back and it stops retrying. */
  abandon(requestId: string, reason = "the link never came back"): void {
    for (const listener of this.undeliveredListeners) {
      listener({ requestId, reason });
    }
  }
}

// The rows these tests draw count down on the view clock, which the list reads through the host.
let removeHost: (() => void) | undefined;
beforeEach(() => {
  removeHost = installTestHost({ useViewClockOptional });
});
afterEach(() => {
  removeHost?.();
  removeHost = undefined;
});

describe("useCommand", () => {
  it("fires a command and reflects the lifecycle to confirmed", async () => {
    const t = new StubTransport();
    t.setCommandHandler((c, a) => ({ c, a }));
    const client = new TelemetryClient(t, undefined, { idPrefix: "t" });
    render(
      <TelemetryProvider client={client}>
        <Deploy />
      </TelemetryProvider>,
    );
    expect(screen.getByText("phase:idle")).toBeTruthy();
    fireEvent.click(screen.getByText("go"));
    await waitFor(() =>
      expect(screen.getByText("phase:confirmed")).toBeTruthy(),
    );
  });

  it("reports streamDown while the transport is not connected, and clears it when it is", async () => {
    const t = new StubTransport();
    const client = new TelemetryClient(t, undefined, { idPrefix: "t" });
    const wall = createFakeWallClock();
    const store = new TimelineStore(
      new ViewClock({
        nowWall: wall.now,
        warpRate: () => 1,
        delaySeconds: () => 0,
      }),
    );
    function Probe() {
      const cmd = useCommand("deploy");
      return <span>down:{String(cmd.streamDown)}</span>;
    }
    render(
      <TelemetryProvider client={client} store={store}>
        <Probe />
      </TelemetryProvider>,
    );
    expect(screen.getByText("down:false")).toBeTruthy();
    act(() => store.setTransportConnected(false));
    expect(screen.getByText("down:true")).toBeTruthy();
    act(() => store.setTransportConnected(true));
    expect(screen.getByText("down:false")).toBeTruthy();
  });

  it("surfaces the predicted etaConfirm while in-flight", () => {
    const clock = new FakeClock(0);
    const transport = new EtaTransport(4);
    const client = new TelemetryClient(transport, clock, { idPrefix: "t" });
    render(
      <TelemetryProvider client={client}>
        <Deploy />
      </TelemetryProvider>,
    );
    fireEvent.click(screen.getByText("go"));
    expect(screen.getByText("eta:4")).toBeTruthy();
  });

  it("surfaces lost after silence past etaConfirm + LOSS_MARGIN", async () => {
    const clock = new FakeClock(0);
    const transport = new EtaTransport(4);
    const client = new TelemetryClient(transport, clock, { idPrefix: "t" });
    render(
      <TelemetryProvider client={client}>
        <Deploy />
      </TelemetryProvider>,
    );
    fireEvent.click(screen.getByText("go"));

    // clock.advanceTo synchronously fires the loss-inference callback,
    // which synchronously updates the store: same as any direct
    // setState-driving call, this needs an explicit act() (fireEvent
    // wraps this automatically; a bare test-double clock advance doesn't).
    act(() => {
      clock.advanceTo(4 + LOSS_MARGIN);
    });

    expect(screen.getByText("phase:lost")).toBeTruthy();

    /* Losing the command REJECTS the promise `Deploy`'s click handler is
       holding, and its `.catch` runs a microtask later, after the act scope
       above has closed. The re-render that rides on it therefore lands outside
       act; this holds the scope open across that microtask. */
    await act(async () => {});
  });
});

// ── inFlight: this hook's own accumulated dispatch set ───────────────────

/**
 * Local, self-contained stream fixture: same `ViewClock` +
 * `StubTransport` pattern `use-route-commands.test.tsx` uses (sitrep-client
 * can't depend on `@ksp-gonogo/components`' `setupStreamFixture`, which
 * sits above it in the dependency graph).
 */
function setupFixture({ suspendFrames = false, warpRate = 1 } = {}) {
  const wall = createFakeWallClock();
  const transport = new StubTransport();
  const client = new TelemetryClient(transport, undefined, { idPrefix: "t" });
  const clock = new ViewClock({
    nowWall: wall.now,
    warpRate: () => warpRate,
    delaySeconds: () => 0,
  });
  if (suspendFrames) clock.suspendFrames();
  const store = new TimelineStore(clock);

  function Provider({ children }: { children: React.ReactNode }) {
    return (
      <TelemetryProvider client={client} store={store}>
        {children}
      </TelemetryProvider>
    );
  }

  return { transport, client, store, wall, Provider };
}

function DeployWithInFlight() {
  const cmd = useCommand("deploy");
  return (
    <div>
      <button
        type="button"
        onClick={() => void cmd.dangerouslySendWithoutInput(1).catch(() => {})}
      >
        go1
      </button>
      <button
        type="button"
        onClick={() => void cmd.dangerouslySendWithoutInput(2).catch(() => {})}
      >
        go2
      </button>
      <span>count:{cmd.inFlight.length}</span>
      <span>
        phases:{cmd.inFlight.map((item) => item.predictedPhase).join(",")}
      </span>
      <span>ids:{cmd.inFlight.map((item) => item.id).join(",")}</span>
      <CommandDelay handle={cmd} />
    </div>
  );
}

describe("useCommand inFlight", () => {
  it(
    "accumulates concurrent dispatches, drops one once past reply under a " +
      "connected path, and retains a comms-dropped one as lost even after " +
      "the queue ages it out",
    async () => {
      const fixture = setupFixture();
      render(
        <fixture.Provider>
          <DeployWithInFlight />
        </fixture.Provider>,
      );

      // Anchor nowUt at 0 and record an initial connected observation.
      act(() => {
        fixture.transport.emit(
          "comms.link",
          { connected: true },
          { validAt: 0, deliveredAt: 0 },
        );
      });

      fireEvent.click(screen.getByText("go1"));
      // The second goes unanswered: a reply would prove it arrived, which a dropped link cannot undo.
      fixture.transport.holdCommands();
      fireEvent.click(screen.getByText("go2"));
      expect(fixture.transport.sentCommands).toHaveLength(2);
      const [r1id, r2id] = fixture.transport.sentCommands.map(
        (c) => c.requestId,
      );

      // r1: short window [0,4]. r2: long window [0,12]. Both present, both
      // still in-transit at nowUt 0.
      act(() => {
        fixture.transport.emit(
          "system.uplink.pending",
          {
            pending: [
              {
                id: "engine-r1id",
                clientRequestId: r1id,
                command: "deploy",
                label: "",
                topic: "t",
                vantage: "ksc",
                dispatchedAt: 0,
                oneWaySeconds: 2,
              },
              {
                id: "engine-r2id",
                clientRequestId: r2id,
                command: "deploy",
                label: "",
                topic: "t",
                vantage: "ksc",
                dispatchedAt: 0,
                oneWaySeconds: 6,
              },
            ],
          },
          { validAt: 0, deliveredAt: 0 },
        );
      });
      await waitFor(() =>
        expect(screen.getByText("phases:in-transit,in-transit")).toBeTruthy(),
      );

      // Advance nowUt to 5 (past r1's reply at 4, before r2's reach at 6),
      // path still connected throughout [0,4] -> r1 resolves ("due") and
      // drops; r2 stays in-transit.
      act(() => {
        fixture.transport.emit(
          "system.uplink.pending",
          {
            pending: [
              {
                id: "engine-r1id",
                clientRequestId: r1id,
                command: "deploy",
                label: "",
                topic: "t",
                vantage: "ksc",
                dispatchedAt: 0,
                oneWaySeconds: 2,
              },
              {
                id: "engine-r2id",
                clientRequestId: r2id,
                command: "deploy",
                label: "",
                topic: "t",
                vantage: "ksc",
                dispatchedAt: 0,
                oneWaySeconds: 6,
              },
            ],
          },
          { validAt: 5, deliveredAt: 5 },
        );
      });
      await waitFor(() =>
        expect(screen.getByText("phases:in-transit")).toBeTruthy(),
      );
      expect(screen.getByText("count:1")).toBeTruthy();

      // Drop the path at nowUt 8: inside r2's [0,12] window.
      // classifyRetained's `lost` check evaluates pathConnectedDuring over
      // the FULL fixed window, so this reclassifies r2 as lost immediately
      // (not merely once nowUt reaches the reply), a stronger failure
      // signal than lateness, per the design's no-path/lost distinction.
      act(() => {
        fixture.transport.emit(
          "comms.link",
          { connected: false },
          { validAt: 8, deliveredAt: 8 },
        );
      });
      await waitFor(() => expect(screen.getByText("phases:lost")).toBeTruthy());

      // r2 ages out of the queue entirely (nowUt 20, past its reply at
      // 12): retained anyway (own-dispatch memory) and stays classified
      // "lost" because the path was down somewhere inside its [0,12] window.
      act(() => {
        fixture.transport.emit(
          "system.uplink.pending",
          { pending: [] },
          { validAt: 20, deliveredAt: 20 },
        );
      });
      await waitFor(() => expect(screen.getByText("phases:lost")).toBeTruthy());
      expect(screen.getByText("count:1")).toBeTruthy();
    },
  );

  it("keeps a never-acknowledged command on the rail as overdue, never as assumed-arrived", async () => {
    const fixture = setupFixture();
    render(
      <fixture.Provider>
        <DeployWithInFlight />
      </fixture.Provider>,
    );

    act(() => {
      fixture.transport.emit(
        "comms.link",
        { connected: true },
        { validAt: 0, deliveredAt: 0 },
      );
    });

    // Nothing will ever answer this dispatch: the up-path silence the delay UI has to be able to express.
    fixture.transport.holdCommands();
    fireEvent.click(screen.getByText("go1"));
    const [id] = fixture.transport.sentCommands.map((c) => c.requestId);

    act(() => {
      fixture.transport.emit(
        "system.uplink.pending",
        {
          pending: [
            {
              id: "engine-id",
              clientRequestId: id,
              command: "deploy",
              label: "",
              topic: "t",
              vantage: "ksc",
              dispatchedAt: 0,
              oneWaySeconds: 2,
            },
          ],
        },
        { validAt: 0, deliveredAt: 0 },
      );
    });
    await waitFor(() =>
      expect(screen.getByText("phases:in-transit")).toBeTruthy(),
    );

    // The mod prunes at exactly `DispatchedAt + 2*OneWaySeconds`, with no
    // margin (ChannelEngine.PrunePendingUplinks), so past the reply the entry
    // is gone from the queue whether or not anything answered. Queue presence
    // therefore cannot be what tells silence from arrival.
    act(() => {
      fixture.transport.emit(
        "system.uplink.pending",
        { pending: [] },
        { validAt: 4 + LOSS_MARGIN + 1, deliveredAt: 4 + LOSS_MARGIN + 1 },
      );
    });

    await waitFor(() =>
      expect(screen.getByText("phases:overdue")).toBeTruthy(),
    );
    expect(screen.getByText("count:1")).toBeTruthy();
  });

  it("takes a command sent with no route off the rail once the game has answered it", async () => {
    const fixture = setupFixture();
    fixture.transport.holdCommands();
    render(
      <fixture.Provider>
        <DeployWithInFlight />
      </fixture.Provider>,
    );
    act(() => {
      fixture.transport.emit(
        "comms.link",
        { connected: true },
        { validAt: 0, deliveredAt: 0 },
      );
    });

    fireEvent.click(screen.getByText("go1"));
    const [id] = fixture.transport.sentCommands.map((c) => c.requestId);
    act(() => {
      fixture.transport.emit(
        "system.uplink.pending",
        {
          pending: [
            {
              id: "engine-id",
              clientRequestId: id,
              command: "deploy",
              label: "",
              topic: "t",
              vantage: "ksc",
              dispatchedAt: 0,
              oneWaySeconds: null,
            },
          ],
        },
        { validAt: 0, deliveredAt: 0 },
      );
    });
    await waitFor(() =>
      expect(screen.getByText("phases:in-transit")).toBeTruthy(),
    );

    await act(async () => {
      fixture.transport.answerHeldCommands();
    });
    expect(fixture.client.getCommand(id).phase).toBe("confirmed");

    await waitFor(() => expect(screen.getByText("count:0")).toBeTruthy());
  });

  it("takes a command the game refused off the rail, never leaving it overdue", async () => {
    const fixture = setupFixture();
    fixture.transport.setCommandHandler(() => ({
      success: false,
      errorCode: "modeUnavailable",
    }));
    fixture.transport.holdCommands();
    render(
      <fixture.Provider>
        <DeployWithInFlight />
      </fixture.Provider>,
    );
    act(() => {
      fixture.transport.emit(
        "comms.link",
        { connected: true },
        { validAt: 0, deliveredAt: 0 },
      );
    });

    fireEvent.click(screen.getByText("go1"));
    const [id] = fixture.transport.sentCommands.map((c) => c.requestId);
    act(() => {
      fixture.transport.emit(
        "system.uplink.pending",
        {
          pending: [
            {
              id: "engine-id",
              clientRequestId: id,
              command: "deploy",
              label: "",
              topic: "t",
              vantage: "ksc",
              dispatchedAt: 0,
              oneWaySeconds: 2,
            },
          ],
        },
        { validAt: 0, deliveredAt: 0 },
      );
    });
    await waitFor(() =>
      expect(screen.getByText("phases:in-transit")).toBeTruthy(),
    );

    // The game answers, and its answer is no.
    await act(async () => {
      fixture.transport.answerHeldCommands();
    });
    expect(fixture.client.getCommand(id).phase).toBe("refused");

    act(() => {
      fixture.transport.emit(
        "system.uplink.pending",
        { pending: [] },
        { validAt: 4 + LOSS_MARGIN + 1, deliveredAt: 4 + LOSS_MARGIN + 1 },
      );
    });

    await waitFor(() => expect(screen.getByText("count:0")).toBeTruthy());
  });

  it("matches its own pending entry on the echoed requestId, never on the engine's id", async () => {
    const fixture = setupFixture();
    render(
      <fixture.Provider>
        <DeployWithInFlight />
      </fixture.Provider>,
    );
    act(() => {
      fixture.transport.emit(
        "comms.link",
        { connected: true },
        { validAt: 0, deliveredAt: 0 },
      );
    });
    fixture.transport.holdCommands();
    fireEvent.click(screen.getByText("go1"));
    const [id] = fixture.transport.sentCommands.map((c) => c.requestId);
    const entry = {
      command: "deploy",
      label: "",
      topic: "t",
      vantage: "ksc",
      dispatchedAt: 0,
      oneWaySeconds: 2,
    };

    /* Another client's dispatch whose engine counter happens to read like this client's requestId: drawn as theirs, never as ours. */
    act(() => {
      fixture.transport.emit(
        "system.uplink.pending",
        { pending: [{ ...entry, id, clientRequestId: "other-client" }] },
        { validAt: 0, deliveredAt: 0 },
      );
    });
    expect(screen.getByText("ids:other-client")).toBeTruthy();

    act(() => {
      fixture.transport.emit(
        "system.uplink.pending",
        { pending: [{ ...entry, id: "engine-7", clientRequestId: id }] },
        { validAt: 0, deliveredAt: 0 },
      );
    });
    await waitFor(() => expect(screen.getByText(`ids:${id}`)).toBeTruthy());
    expect(screen.getByText("phases:in-transit")).toBeTruthy();
  });

  it("draws a command another screen of the centre sent, until its entry leaves the queue", async () => {
    const fixture = setupFixture();
    render(
      <fixture.Provider>
        <DeployWithInFlight />
      </fixture.Provider>,
    );
    act(() => {
      fixture.transport.emit(
        "comms.link",
        { connected: true },
        { validAt: 0, deliveredAt: 0 },
      );
    });
    const entry = {
      id: "engine-3",
      clientRequestId: "station-ab12:c1",
      command: "deploy",
      label: "Deploy",
      topic: "",
      vantage: "ksc",
      dispatchedAt: 0,
      oneWaySeconds: 20,
    };
    act(() => {
      fixture.transport.emit(
        "system.uplink.pending",
        { pending: [entry, { ...entry, id: "engine-4", command: "other" }] },
        { validAt: 0, deliveredAt: 0 },
      );
    });
    expect(screen.getByText("ids:station-ab12:c1")).toBeTruthy();
    expect(screen.getByText("phases:in-transit")).toBeTruthy();

    act(() => {
      fixture.transport.emit(
        "system.uplink.pending",
        { pending: [] },
        { validAt: 0, deliveredAt: 0 },
      );
    });
    expect(screen.getByText("count:0")).toBeTruthy();
  });

  it("keeps another screen's command the queue shows overdue, until dismissed", async () => {
    const fixture = setupFixture();
    function Dismissing() {
      const cmd = useCommand("deploy");
      return (
        <div>
          <span>ids:{cmd.inFlight.map((item) => item.id).join(",")}</span>
          <span>
            phases:{cmd.inFlight.map((item) => item.predictedPhase).join(",")}
          </span>
          <button type="button" onClick={() => cmd.dismiss("station-ab12:c1")}>
            dismiss
          </button>
        </div>
      );
    }
    render(
      <fixture.Provider>
        <Dismissing />
      </fixture.Provider>,
    );
    act(() => {
      fixture.transport.emit(
        "system.uplink.pending",
        {
          pending: [
            {
              id: "engine-3",
              clientRequestId: "station-ab12:c1",
              command: "deploy",
              label: "Deploy",
              topic: "",
              vantage: "ksc",
              dispatchedAt: 0,
              oneWaySeconds: 20,
              laneSeq: 1,
              replyOverdueUt: -1,
            },
          ],
        },
        { validAt: 0, deliveredAt: 0 },
      );
    });
    expect(screen.getByText("phases:overdue")).toBeTruthy();

    act(() => {
      fixture.transport.emit(
        "system.uplink.pending",
        { pending: [] },
        { validAt: 0, deliveredAt: 0 },
      );
    });
    expect(screen.getByText("phases:overdue")).toBeTruthy();

    fireEvent.click(screen.getByText("dismiss"));
    await waitFor(() => expect(screen.getByText("ids:")).toBeTruthy());
  });

  it("stops tracking a dispatch that never gets a queue entry after five real seconds, with the game paused", async () => {
    const fixture = setupFixture({ warpRate: 0 });
    render(
      <fixture.Provider>
        <DeployWithInFlight />
      </fixture.Provider>,
    );
    act(() => {
      fixture.transport.emit(
        "comms.link",
        { connected: true },
        { validAt: 0, deliveredAt: 0 },
      );
    });

    fireEvent.click(screen.getByText("go1"));
    const [id] = fixture.transport.sentCommands.map((c) => c.requestId);
    expect(screen.getByText("count:0")).toBeTruthy();

    // The game's clock stands still while the page's runs on past the grace, and a queue snapshot without the command arrives.
    fixture.wall.advanceBy(10);
    act(() => {
      fixture.transport.emit(
        "system.uplink.pending",
        { pending: [] },
        { validAt: 0, deliveredAt: 0 },
      );
    });
    await act(async () => {});

    // A queue entry naming it now belongs to nothing this hook still tracks.
    act(() => {
      fixture.transport.emit(
        "system.uplink.pending",
        {
          pending: [
            {
              id: "engine-id",
              clientRequestId: id,
              command: "deploy",
              label: "",
              topic: "t",
              vantage: "ksc",
              dispatchedAt: 0,
              oneWaySeconds: 600,
            },
          ],
        },
        { validAt: 0, deliveredAt: 0 },
      );
    });
    await act(async () => {});
    expect(screen.getByText("count:0")).toBeTruthy();
  });
});

describe("useCommand inFlight under time warp", () => {
  it("still shows a held command whose queue entry arrives a moment later, many game seconds on", async () => {
    // A hundred game seconds pass in each real one.
    const fixture = setupFixture({ warpRate: 100 });
    fixture.transport.holdCommands();
    render(
      <fixture.Provider>
        <DeployWithInFlight />
      </fixture.Provider>,
    );
    act(() => {
      fixture.transport.emit(
        "comms.link",
        { connected: true },
        { validAt: 0, deliveredAt: 0 },
      );
    });
    fireEvent.click(screen.getByText("go1"));
    const [id] = fixture.transport.sentCommands.map((c) => c.requestId);

    // A third of a real second later the game's clock reads 30, and the queue snapshot that was already on its way does not hold the command yet.
    fixture.wall.advanceBy(0.3);
    act(() => {
      fixture.transport.emit(
        "system.uplink.pending",
        { pending: [] },
        { validAt: 30, deliveredAt: 30 },
      );
    });
    await act(async () => {});

    act(() => {
      fixture.transport.emit(
        "system.uplink.pending",
        {
          pending: [
            {
              id: "engine-id",
              clientRequestId: id,
              command: "deploy",
              label: "",
              topic: "t",
              vantage: "ksc",
              dispatchedAt: 0,
              oneWaySeconds: 600,
            },
          ],
        },
        { validAt: 31, deliveredAt: 31 },
      );
    });

    await waitFor(() => expect(screen.getByText("count:1")).toBeTruthy());
  });
});

describe("useCommand inFlight through a blackout", () => {
  function HeldProbe() {
    const cmd = useCommand("deploy");
    return (
      <div>
        <button
          type="button"
          onClick={() =>
            void cmd.dangerouslySendWithoutInput(1).catch(() => {})
          }
        >
          go1
        </button>
        <span>count:{cmd.inFlight.length}</span>
        <span>held:{cmd.inFlight.map((c) => String(c.held)).join(",")}</span>
        <span>
          phases:{cmd.inFlight.map((c) => c.predictedPhase).join(",")}
        </span>
      </div>
    );
  }

  const queued = (id: string, over: Record<string, unknown> = {}) => ({
    pending: [
      {
        id: "engine-id",
        clientRequestId: id,
        command: "deploy",
        label: "",
        topic: "t",
        vantage: "ksc",
        dispatchedAt: 10,
        oneWaySeconds: 27,
        laneSeq: 1,
        craft: "vessel:abc",
        expiresAtUt: 3610,
        predictedHeldAt: "relay-1",
        predictedHeldUntilUt: 500,
        predictedArrivalUt: 527,
        predictedReplyUt: 554,
        ...over,
      },
    ],
  });

  it("keeps a command pressed in a blackout on the rail, held, until its reply arrives", async () => {
    const fixture = setupFixture();
    fixture.transport.holdCommands();
    render(
      <fixture.Provider>
        <HeldProbe />
      </fixture.Provider>,
    );
    act(() => {
      fixture.transport.emit(
        "comms.link",
        { connected: false },
        { validAt: 10, deliveredAt: 10 },
      );
    });
    fireEvent.click(screen.getByText("go1"));
    const [id] = fixture.transport.sentCommands.map((c) => c.requestId);

    act(() => {
      fixture.transport.emit("system.uplink.pending", queued(id), {
        validAt: 11,
        deliveredAt: 11,
      });
    });
    await waitFor(() => expect(screen.getByText("count:1")).toBeTruthy());
    expect(screen.getByText("held:true")).toBeTruthy();

    // Contact returns and the centre re-predicts the route straight through.
    act(() => {
      fixture.transport.emit(
        "comms.link",
        { connected: true },
        { validAt: 500, deliveredAt: 500 },
      );
      fixture.transport.emit(
        "system.uplink.pending",
        queued(id, {
          predictedHeldAt: null,
          predictedHeldUntilUt: null,
          predictedArrivalUt: 527,
          predictedReplyUt: 554,
        }),
        { validAt: 501, deliveredAt: 501 },
      );
    });
    await act(async () => {});
    expect(screen.getByText("count:1")).toBeTruthy();
    expect(screen.getByText("held:undefined")).toBeTruthy();

    await act(async () => {
      fixture.transport.answerHeldCommands();
    });
    await waitFor(() => expect(screen.getByText("count:0")).toBeTruthy());
  });
});

// ── losses: a dispatch nothing ever answered ─────────────────────────────

/**
 * The comms-loss drop, exactly as the engine performs it: a command dispatched
 * while the subject's link is down is dropped at `ChannelEngine`'s
 * `if (!SubjectConnected(NodeId))` gate, which sits before the pending-uplink
 * bookkeeping and before `Courier.DispatchCommand`. So no queue entry is ever
 * minted, no `command-response` and no `error` frame ever comes back, and the
 * only thing that ever settles the dispatch is the client's own loss timer.
 *
 * `EtaTransport` reproduces that precisely: it predicts a confirm eta (so the
 * timer arms) and its `send` answers nothing, ever.
 */
function DeployWithLosses() {
  const cmd = useCommand("deploy");
  return (
    <div>
      <button
        type="button"
        onClick={() => void cmd.dangerouslySendWithoutInput(1).catch(() => {})}
      >
        go
      </button>
      <span>phase:{cmd.status.phase}</span>
      <span>losses:{cmd.losses.length}</span>
      <span>lostCommands:{cmd.losses.map((l) => l.command).join(",")}</span>
      <span>lostArgs:{cmd.losses.map((l) => String(l.args)).join(",")}</span>
      <span>inflight:{cmd.inFlight.length}</span>
      <button
        type="button"
        onClick={() => cmd.dismiss(cmd.losses[0]?.id ?? "")}
      >
        clear
      </button>
      <CommandDelay handle={cmd} />
    </div>
  );
}

describe("useCommand losses", () => {
  function renderDropped() {
    const clock = new FakeClock(0);
    const client = new TelemetryClient(new EtaTransport(4), clock, {
      idPrefix: "t",
    });
    render(
      <TelemetryProvider client={client}>
        <DeployWithLosses />
      </TelemetryProvider>,
    );
    fireEvent.click(screen.getByText("go"));
    return clock;
  }

  it("collects a comms-dropped dispatch, which has no queue entry to render", async () => {
    const clock = renderDropped();
    expect(screen.getByText("losses:0")).toBeTruthy();

    /*
     * `handleLoss` sets the status synchronously but REJECTS the promise, and
     * the collection rides that rejection's microtask: the act scope has to
     * stay open across it.
     */
    await act(async () => {
      clock.advanceTo(4 + LOSS_MARGIN);
    });

    // The client always knew. What it had no way of TELLING anyone is the
    // defect: `inFlight` is empty because the engine minted no queue entry, so
    // every delay surface derived from that queue rendered nothing at all.
    expect(screen.getByText("phase:lost")).toBeTruthy();
    expect(screen.getByText("inflight:0")).toBeTruthy();
    expect(screen.getByText("losses:1")).toBeTruthy();
  });

  it("names the command in the loss, so a surface can say WHICH one went quiet", async () => {
    const clock = renderDropped();
    await act(async () => {
      clock.advanceTo(4 + LOSS_MARGIN);
    });
    expect(screen.getByText("lostCommands:deploy")).toBeTruthy();
    expect(screen.getByText("lostArgs:1")).toBeTruthy();
  });

  it("collects nothing from a command that answered", async () => {
    const t = new StubTransport();
    t.setCommandHandler(() => ({ ok: true }));
    const client = new TelemetryClient(t, undefined, { idPrefix: "t" });
    render(
      <TelemetryProvider client={client}>
        <DeployWithLosses />
      </TelemetryProvider>,
    );
    fireEvent.click(screen.getByText("go"));
    await waitFor(() =>
      expect(screen.getByText("phase:confirmed")).toBeTruthy(),
    );
    expect(screen.getByText("losses:0")).toBeTruthy();
  });

  it("clears one through the same dismiss the refusals and the queue use", async () => {
    const clock = renderDropped();
    await act(async () => {
      clock.advanceTo(4 + LOSS_MARGIN);
    });
    expect(screen.getByText("losses:1")).toBeTruthy();

    fireEvent.click(screen.getByText("clear"));
    expect(screen.getByText("losses:0")).toBeTruthy();
  });
});

// ── founds: a dispatch that was called lost and then answered ────────────

/**
 * The other half of the comms-loss story, and the one the app could not tell.
 *
 * `lost` gives the operator permission to stop waiting; it guarantees nothing
 * about execution. A queued command really is re-sent when the socket comes
 * back (`WebSocketTransport` flushes `pendingCommands` with no expiry check), and a
 * reply really can just be slow, so the command can execute after we called it
 * lost. `EtaTransport` reproduces exactly that: the loss timer fires with
 * nothing back, and then a reply arrives.
 */
function DeployWithFounds() {
  const cmd = useCommand("deploy");
  return (
    <div>
      <button
        type="button"
        onClick={() => void cmd.dangerouslySendWithoutInput(1).catch(() => {})}
      >
        go
      </button>
      <span>losses:{cmd.losses.length}</span>
      <span>founds:{cmd.founds.length}</span>
      <span>outcomes:{cmd.founds.map((f) => f.outcome).join(",")}</span>
      <span>foundCommands:{cmd.founds.map((f) => f.command).join(",")}</span>
      <button
        type="button"
        onClick={() => cmd.dismiss(cmd.founds[0]?.id ?? "")}
      >
        clear
      </button>
      <CommandDelay handle={cmd} />
    </div>
  );
}

describe("useCommand founds", () => {
  async function renderLost() {
    const clock = new FakeClock(0);
    const transport = new EtaTransport(4);
    const client = new TelemetryClient(transport, clock, { idPrefix: "t" });
    render(
      <TelemetryProvider client={client}>
        <DeployWithFounds />
      </TelemetryProvider>,
    );
    fireEvent.click(screen.getByText("go"));
    await act(async () => {
      clock.advanceTo(4 + LOSS_MARGIN);
    });
    expect(screen.getByText("losses:1")).toBeTruthy();
    expect(screen.getByText("founds:0")).toBeTruthy();
    return { transport, client };
  }

  /** The requestId the one dispatch got. Monotonic `c${n}` from a fresh client,
   *  counting from zero. */
  const ONLY_REQUEST = "t-0";

  it("promotes a loss to a found when the reply finally lands", async () => {
    const { transport } = await renderLost();

    await act(async () => {
      transport.deliver({
        type: "command-response",
        requestId: ONLY_REQUEST,
        result: { success: true },
        meta: makeMeta(),
      });
    });

    // Moved, not duplicated: the two are the same dispatch at different moments, so a surface never draws both.
    expect(screen.getByText("losses:0")).toBeTruthy();
    expect(screen.getByText("founds:1")).toBeTruthy();
    expect(screen.getByText("outcomes:ran")).toBeTruthy();
    expect(screen.getByText("foundCommands:deploy")).toBeTruthy();
  });

  it("keeps a late refusal apart from a late success", async () => {
    const { transport } = await renderLost();

    await act(async () => {
      transport.deliver({
        type: "command-response",
        requestId: ONLY_REQUEST,
        result: { success: false, errorCode: CommandErrorCode.WrongState },
        meta: makeMeta(),
      });
    });

    expect(screen.getByText("outcomes:refused")).toBeTruthy();
  });

  it("calls a late error frame errored: the mod heard us and then broke", async () => {
    const { transport } = await renderLost();

    await act(async () => {
      transport.deliver({
        type: "error",
        requestId: ONLY_REQUEST,
        code: "commandUnavailable",
        message: "threw",
      });
    });

    expect(screen.getByText("outcomes:errored")).toBeTruthy();
  });

  it("clears one through the same dismiss the losses and refusals use", async () => {
    const { transport } = await renderLost();
    await act(async () => {
      transport.deliver({
        type: "command-response",
        requestId: ONLY_REQUEST,
        result: { success: true },
        meta: makeMeta(),
      });
    });
    expect(screen.getByText("founds:1")).toBeTruthy();

    fireEvent.click(screen.getByText("clear"));
    expect(screen.getByText("founds:0")).toBeTruthy();
  });
});

// ── undelivered: a dispatch that never left this machine ─────────────────

/**
 * The third way a dispatch ends without an answer, and the only one that is
 * good news.
 *
 * A command pressed while the link is down is held by the transport for the
 * next open. If the link comes back it goes, late (that is the `founds` story
 * above). If it never comes back, the transport eventually stops retrying, and
 * what it is still holding can now never be sent by anyone. The operator has
 * been looking at "no reply, may have run" the whole time, and the
 * truth is stronger: it never left, so nothing ran it, so pressing it again
 * cannot do it twice.
 */
function DeployWithUndelivered() {
  const cmd = useCommand("deploy");
  return (
    <div>
      <button
        type="button"
        onClick={() => void cmd.dangerouslySendWithoutInput(1).catch(() => {})}
      >
        go
      </button>
      <span>phase:{cmd.status.phase}</span>
      <span>losses:{cmd.losses.length}</span>
      <span>undelivered:{cmd.undelivered.length}</span>
      <span>
        unsentCommands:{cmd.undelivered.map((u) => u.command).join(",")}
      </span>
      <span>
        unsentReasons:{cmd.undelivered.map((u) => u.reason).join(",")}
      </span>
      <button
        type="button"
        onClick={() => cmd.dismiss(cmd.undelivered[0]?.id ?? "")}
      >
        clear
      </button>
      <CommandDelay handle={cmd} />
    </div>
  );
}

describe("useCommand undelivered", () => {
  /** The requestId the one dispatch got, as in the founds suite above. */
  const ONLY_REQUEST = "t-0";

  function renderQueued() {
    const clock = new FakeClock(0);
    const transport = new EtaTransport(4);
    const client = new TelemetryClient(transport, clock, { idPrefix: "t" });
    render(
      <TelemetryProvider client={client}>
        <DeployWithUndelivered />
      </TelemetryProvider>,
    );
    fireEvent.click(screen.getByText("go"));
    return { clock, transport };
  }

  it("promotes a loss when the transport says the command never left", async () => {
    const { clock, transport } = renderQueued();
    await act(async () => {
      clock.advanceTo(4 + LOSS_MARGIN);
    });
    expect(screen.getByText("losses:1")).toBeTruthy();

    await act(async () => {
      transport.abandon(ONLY_REQUEST, "the link never came back");
    });

    // Moved, not duplicated, exactly as a found is: one dispatch, one box, one dismiss.
    expect(screen.getByText("losses:0")).toBeTruthy();
    expect(screen.getByText("undelivered:1")).toBeTruthy();
    expect(screen.getByText("phase:undelivered")).toBeTruthy();
    // It carries what the loss carried, so a surface can still say WHICH command, plus the one thing the loss never had: why.
    expect(screen.getByText("unsentCommands:deploy")).toBeTruthy();
    expect(
      screen.getByText("unsentReasons:the link never came back"),
    ).toBeTruthy();
  });

  it("collects one that never became a loss, because nothing armed a deadline", async () => {
    const clock = new FakeClock(0);
    // No prediction and no delay authority: nothing can settle this dispatch on
    // silence, so it is still in flight when the link is abandoned. It used to
    // stay that way for the life of the tab.
    const transport = new EtaTransport(undefined);
    const client = new TelemetryClient(transport, clock, { idPrefix: "t" });
    render(
      <TelemetryProvider client={client}>
        <DeployWithUndelivered />
      </TelemetryProvider>,
    );
    fireEvent.click(screen.getByText("go"));
    expect(screen.getByText("phase:in-flight")).toBeTruthy();

    await act(async () => {
      transport.abandon(ONLY_REQUEST);
    });

    expect(screen.getByText("losses:0")).toBeTruthy();
    expect(screen.getByText("undelivered:1")).toBeTruthy();
    expect(screen.getByText("phase:undelivered")).toBeTruthy();
  });

  it.each([
    ["the host has no connection to the game", FaultCode.NoClient],
    ["a station has no link to its host", FaultCode.PeerDisconnected],
  ])("collects one refused before it was sent because %s", async (reason, code) => {
    const { transport } = renderQueued();
    await act(async () => {
      transport.deliver({
        type: "error",
        requestId: ONLY_REQUEST,
        code,
        message: reason,
      });
    });

    expect(screen.getByText("losses:0")).toBeTruthy();
    expect(screen.getByText("undelivered:1")).toBeTruthy();
    expect(screen.getByText("unsentCommands:deploy")).toBeTruthy();
    expect(screen.getByText(`unsentReasons:${reason}`)).toBeTruthy();
  });

  it("collects none from a handle off the rail, whose sends may repeat many times a second", async () => {
    const transport = new EtaTransport(4);
    const client = new TelemetryClient(transport, new FakeClock(0), {
      idPrefix: "t",
    });
    function OffTheRail() {
      const cmd = useCommand("deploy", { rail: false });
      return (
        <button
          type="button"
          onClick={() => void cmd.dangerouslySendWithoutInput(1)}
        >
          {`undelivered:${cmd.undelivered.length}`}
        </button>
      );
    }
    render(
      <TelemetryProvider client={client}>
        <OffTheRail />
      </TelemetryProvider>,
    );
    fireEvent.click(screen.getByText("undelivered:0"));
    await act(async () => {
      transport.deliver({
        type: "error",
        requestId: ONLY_REQUEST,
        code: FaultCode.NoClient,
        message: "the host has no connection to the game",
      });
    });

    expect(screen.getByText("undelivered:0")).toBeTruthy();
  });

  it("clears one through the same dismiss the losses and founds use", async () => {
    const { clock, transport } = renderQueued();
    await act(async () => {
      clock.advanceTo(4 + LOSS_MARGIN);
    });
    await act(async () => {
      transport.abandon(ONLY_REQUEST);
    });
    expect(screen.getByText("undelivered:1")).toBeTruthy();

    fireEvent.click(screen.getByText("clear"));
    expect(screen.getByText("undelivered:0")).toBeTruthy();
  });

  it("collects nothing from a command that answered", async () => {
    const t = new StubTransport();
    t.setCommandHandler(() => ({ ok: true }));
    const client = new TelemetryClient(t, undefined, { idPrefix: "t" });
    render(
      <TelemetryProvider client={client}>
        <DeployWithUndelivered />
      </TelemetryProvider>,
    );
    fireEvent.click(screen.getByText("go"));
    await waitFor(() =>
      expect(screen.getByText("phase:confirmed")).toBeTruthy(),
    );
    expect(screen.getByText("undelivered:0")).toBeTruthy();
  });
});

// ── failures: a dispatch the mod answered with a fault ───────────────────

function DeployWithFailures() {
  const cmd = useCommand("deploy");
  return (
    <div>
      <button
        type="button"
        onClick={() => void cmd.dangerouslySendWithoutInput(1).catch(() => {})}
      >
        go
      </button>
      <span>phase:{cmd.status.phase}</span>
      <span>losses:{cmd.losses.length}</span>
      <span>failures:{cmd.failures.length}</span>
      <span>codes:{cmd.failures.map((f) => f.code).join(",")}</span>
      <span>commands:{cmd.failures.map((f) => f.command).join(",")}</span>
      <button
        type="button"
        onClick={() => cmd.dismiss(cmd.failures[0]?.id ?? "")}
      >
        clear
      </button>
    </div>
  );
}

/**
 * The mod can answer a command with a fault that says what became of it: it
 * expired or was cancelled on its way, or a game load undid it. Dropped with
 * the promise, the control simply cleared and nothing anywhere said why.
 */
describe("useCommand failures", () => {
  const ONLY_REQUEST = "t-0";

  function renderSent() {
    const clock = new FakeClock(0);
    const transport = new EtaTransport(4);
    const client = new TelemetryClient(transport, clock, { idPrefix: "t" });
    render(
      <TelemetryProvider client={client}>
        <DeployWithFailures />
      </TelemetryProvider>,
    );
    fireEvent.click(screen.getByText("go"));
    return { clock, transport };
  }

  it("keeps a fault the mod answered with, naming the command and the fault", async () => {
    const { transport } = renderSent();
    await act(async () => {
      transport.deliver({
        type: "error",
        requestId: ONLY_REQUEST,
        code: "undoneByLoad",
        message:
          "A game load started a new timeline that does not carry it, so it will not run.",
      });
    });

    expect(screen.getByText("phase:failed")).toBeTruthy();
    expect(screen.getByText("failures:1")).toBeTruthy();
    expect(screen.getByText("codes:undoneByLoad")).toBeTruthy();
    expect(screen.getByText("commands:deploy")).toBeTruthy();
    expect(screen.getByText("losses:0")).toBeTruthy();
  });

  it("clears one through the same dismiss the other outcomes use", async () => {
    const { transport } = renderSent();
    await act(async () => {
      transport.deliver({
        type: "error",
        requestId: ONLY_REQUEST,
        code: "commandExpired",
        message: "It expired at ground:Home before it could run.",
      });
    });
    expect(screen.getByText("failures:1")).toBeTruthy();

    fireEvent.click(screen.getByText("clear"));
    expect(screen.getByText("failures:0")).toBeTruthy();
  });
});

/**
 * `StubTransport` answers a command on a later microtask, so a test whose only
 * assertion is about the click itself returns before the response lands and the
 * resulting `in-flight` update falls outside every act scope. This holds one
 * open across the microtask that carries it.
 */
async function settleDispatch() {
  await act(async () => {});
}

describe("useCommand registers every handle with the command rail", () => {
  function makeClient(reply: unknown = { ok: true }) {
    const transport = new StubTransport();
    transport.setCommandHandler(() => reply);
    return new TelemetryClient(transport, undefined, { idPrefix: "t" });
  }

  function Unlock({ rail }: { rail?: false }) {
    const cmd = useCommand(
      "career.tech.unlock",
      rail === false ? { rail } : {},
    );
    return (
      <button
        type="button"
        onClick={() => void cmd.dangerouslySendWithoutInput({ techId: "n" })}
      >
        unlock
      </button>
    );
  }

  /** A rail that records what it is handed, standing in for the panel's. */
  function recordingRail() {
    const entries = new Map<string, RailedCommand>();
    const rail: RailRegistry = {
      register(entry) {
        entries.set(entry.id, entry);
        return () => entries.delete(entry.id);
      },
      update(id, next) {
        if (entries.has(id)) entries.set(id, { id, ...next });
      },
    };
    return { rail, entries };
  }

  it("throws in dev when a command is dispatched with no rail mounted", () => {
    bareRender(
      <TelemetryProvider client={makeClient()}>
        <Unlock />
      </TelemetryProvider>,
    );
    expect(() => {
      fireEvent.click(screen.getByText("unlock"));
    }).toThrow(/no command rail/);
  });

  it("dispatches with no rail when the handle is kept off it", async () => {
    bareRender(
      <TelemetryProvider client={makeClient()}>
        <Unlock rail={false} />
      </TelemetryProvider>,
    );
    expect(() => {
      fireEvent.click(screen.getByText("unlock"));
    }).not.toThrow();
    await settleDispatch();
  });

  it("hands the rail each refusal, and leaves it on unmount", async () => {
    const { rail, entries } = recordingRail();
    const refusing = makeClient({
      success: false,
      errorCode: CommandErrorCode.NotClearToProceed,
      detail: "no",
    });
    const { unmount } = bareRender(
      <TelemetryProvider client={refusing}>
        <RailRegistryContext.Provider value={rail}>
          <Unlock />
        </RailRegistryContext.Provider>
      </TelemetryProvider>,
    );
    expect(entries.size).toBe(1);
    fireEvent.click(screen.getByText("unlock"));
    await waitFor(() =>
      expect([...entries.values()][0]?.refusals).toHaveLength(1),
    );
    unmount();
    expect(entries.size).toBe(0);
  });

  it("keeps a handle passed rail: false off the rail", () => {
    const { rail, entries } = recordingRail();
    bareRender(
      <TelemetryProvider client={makeClient()}>
        <RailRegistryContext.Provider value={rail}>
          <Unlock rail={false} />
        </RailRegistryContext.Provider>
      </TelemetryProvider>,
    );
    expect(entries.size).toBe(0);
  });
});

function DeployWithDismiss() {
  const cmd = useCommand("deploy");
  return (
    <div>
      <button
        type="button"
        onClick={() => void cmd.dangerouslySendWithoutInput(1).catch(() => {})}
      >
        go
      </button>
      <button
        type="button"
        onClick={() => {
          const first = cmd.inFlight[0];
          if (first) cmd.dismiss(first.id);
        }}
      >
        dismiss
      </button>
      <span>count:{cmd.inFlight.length}</span>
      <CommandDelay handle={cmd} />
    </div>
  );
}

describe("useCommand dismiss", () => {
  it("dismiss(id) clears a retained command from inFlight", async () => {
    const fixture = setupFixture();
    render(
      <fixture.Provider>
        <DeployWithDismiss />
      </fixture.Provider>,
    );
    act(() => {
      fixture.transport.emit(
        "comms.link",
        { connected: true },
        { validAt: 0, deliveredAt: 0 },
      );
    });
    fireEvent.click(screen.getByText("go"));
    const [rid] = fixture.transport.sentCommands.map((c) => c.requestId);
    act(() => {
      fixture.transport.emit(
        "system.uplink.pending",
        {
          pending: [
            {
              id: "engine-rid",
              clientRequestId: rid,
              command: "deploy",
              label: "",
              topic: "t",
              vantage: "ksc",
              dispatchedAt: 0,
              oneWaySeconds: 6,
            },
          ],
        },
        { validAt: 0, deliveredAt: 0 },
      );
    });
    await waitFor(() => expect(screen.getByText("count:1")).toBeTruthy());
    fireEvent.click(screen.getByText("dismiss"));
    await waitFor(() => expect(screen.getByText("count:0")).toBeTruthy());
  });

  it("stops asking about a command once it is dismissed", async () => {
    const fixture = setupFixture();
    fixture.transport.holdCommands();
    render(
      <fixture.Provider>
        <DeployWithDismiss />
      </fixture.Provider>,
    );
    act(() => {
      fixture.transport.emit(
        "comms.link",
        { connected: true },
        { validAt: 0, deliveredAt: 0 },
      );
    });
    // Two sends: the handle's own status follows the later one, so the earlier is tracked only for the rail.
    fireEvent.click(screen.getByText("go"));
    fireEvent.click(screen.getByText("go"));
    const [first, second] = fixture.transport.sentCommands.map(
      (c) => c.requestId,
    );
    const held = (clientRequestId: string) => ({
      id: `engine-${clientRequestId}`,
      clientRequestId,
      command: "deploy",
      label: "",
      topic: "t",
      vantage: "ksc",
      dispatchedAt: 0,
      oneWaySeconds: 6,
    });
    const pending = (ut: number) =>
      act(() => {
        fixture.transport.emit(
          "system.uplink.pending",
          { pending: [held(first), held(second)] },
          { validAt: ut, deliveredAt: ut },
        );
      });
    pending(0);
    await waitFor(() => expect(screen.getByText("count:2")).toBeTruthy());
    fireEvent.click(screen.getByText("dismiss"));
    await waitFor(() => expect(screen.getByText("count:1")).toBeTruthy());
    await act(async () => {});

    // The hook asks the client about every command it still tracks, on each render.
    const asked = vi.spyOn(fixture.client, "getCommand");
    pending(1);
    pending(2);
    expect(asked.mock.calls.filter(([id]) => id === first)).toHaveLength(0);
    expect(screen.getByText("count:1")).toBeTruthy();
  });
});

/**
 * A refusal rejects the dispatch promise, and almost every real call site is
 * `void someCmd.send(...)` with no local `catch`. `send` marks its own
 * rejection handled for exactly that reason; this is the check that the
 * marking still covers the newest rejecting path, rather than the assumption
 * that it does.
 */
describe("useCommand fire-and-forget refusals", () => {
  function VoidDeploy() {
    const cmd = useCommand("deploy");
    return (
      <button
        type="button"
        onClick={() => {
          // Deliberately NO .catch() here: the whole point is the uncaught fire-and-forget shape that eight Uplink call sites use.
          void cmd.dangerouslySendWithoutInput(9);
        }}
      >
        go
      </button>
    );
  }

  it("does not raise an unhandled rejection when the command is refused", async () => {
    const seen: unknown[] = [];
    const onUnhandled = (reason: unknown) => seen.push(reason);
    process.on("unhandledRejection", onUnhandled);
    try {
      const t = new StubTransport();
      t.setCommandHandler(() => ({ success: false, errorCode: "noVessel" }));
      const client = new TelemetryClient(t, undefined, { idPrefix: "t" });
      render(
        <TelemetryProvider client={client}>
          <VoidDeploy />
        </TelemetryProvider>,
      );
      fireEvent.click(screen.getByText("go"));

      // An unhandled rejection is reported a macrotask after the microtask
      // queue drains, so awaiting a timer (not just a tick) is what makes
      // this observable at all.
      await act(async () => {
        await new Promise((resolve) => setTimeout(resolve, 0));
      });
      expect(seen).toEqual([]);
    } finally {
      process.off("unhandledRejection", onUnhandled);
    }
  });
});

/**
 * What the widget layer gets to render. A refusal is terminal and never appears
 * in `system.uplink.pending`, so `inFlight` cannot carry it and `status` only
 * tracks the latest `requestId`; without its own channel a refusal reached the
 * operator as nothing at all.
 */
describe("useCommand refusals", () => {
  function Hire({
    onDismiss,
  }: {
    onDismiss?: (fn: (id: string) => void) => void;
  }) {
    const cmd = useCommand("career.crew.hire");
    onDismiss?.(cmd.dismiss);
    return (
      <div>
        <button
          type="button"
          onClick={() => {
            cmd
              .dangerouslySendWithoutInput({
                applicantName: "Valentina Kerman",
              })
              .catch(() => {});
          }}
        >
          hire
        </button>
        <span>count:{cmd.refusals.length}</span>
        {cmd.refusals.map((r) => (
          <span key={r.id}>
            refusal:{r.errorCode}:{r.breach?.facilityName ?? "none"}
          </span>
        ))}
      </div>
    );
  }

  function renderWith(
    handler: () => unknown,
    capture?: (fn: (id: string) => void) => void,
  ) {
    const t = new StubTransport();
    t.setCommandHandler(handler);
    const client = new TelemetryClient(t, undefined, { idPrefix: "t" });
    return render(
      <TelemetryProvider client={client}>
        <Hire onDismiss={capture} />
      </TelemetryProvider>,
    );
  }

  it("collects a refusal with the reason and the numbers behind it", async () => {
    renderWith(() => ({
      success: false,
      errorCode: "limitReached",
      breach: {
        facility: "AstronautComplex",
        facilityName: "Astronaut Complex",
        quantity: "activeCrew",
        limit: 16,
        actual: 16,
        unit: "count",
      },
    }));
    fireEvent.click(screen.getByText("hire"));
    await waitFor(() =>
      expect(
        screen.getByText("refusal:limitReached:Astronaut Complex"),
      ).toBeTruthy(),
    );
  });

  it("keeps every refusal, not just the latest dispatch's", async () => {
    // `status` tracks one requestId, so a widget fired twice would lose the first refusal entirely if this were derived from it.
    renderWith(() => ({ success: false, errorCode: "limitReached" }));
    fireEvent.click(screen.getByText("hire"));
    fireEvent.click(screen.getByText("hire"));
    await waitFor(() => expect(screen.getByText("count:2")).toBeTruthy());
  });

  it("collects nothing from a command that succeeded", async () => {
    // The negative: without it this would pass just as well if every dispatch were recorded as a refusal.
    renderWith(() => ({ success: true }));
    fireEvent.click(screen.getByText("hire"));
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    expect(screen.getByText("count:0")).toBeTruthy();
  });

  it("collects nothing from a command that BROKE, which is not the game saying no", async () => {
    renderWith(() => {
      throw { code: "E_BOOM", message: "handler exploded" };
    });
    fireEvent.click(screen.getByText("hire"));
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    expect(screen.getByText("count:0")).toBeTruthy();
  });

  it("clears one through the same dismiss the delay queue uses", async () => {
    let dismiss: ((id: string) => void) | undefined;
    renderWith(
      () => ({ success: false, errorCode: "limitReached" }),
      (fn) => {
        dismiss = fn;
      },
    );
    fireEvent.click(screen.getByText("hire"));
    await waitFor(() => expect(screen.getByText("count:1")).toBeTruthy());
    const id = screen.getByText(/^refusal:/).textContent as string;
    expect(id).toBeTruthy();
    act(() => {
      // The refusal's id is the dispatch's own requestId, the first the stub client mints.
      dismiss?.("t-0");
    });
    await waitFor(() => expect(screen.getByText("count:0")).toBeTruthy());
  });
});

// ── gate: what the mod says BEFORE anything is dispatched ────────────────

function DeployWithGate() {
  const cmd = useCommand("deploy");
  return (
    <div>
      <span>blocked:{String(cmd.gate?.blocked ?? "none")}</span>
      <span>detail:{cmd.gate?.detail ?? "none"}</span>
      <span>command:{cmd.gate?.command ?? "none"}</span>
      <CommandDelay handle={cmd} />
    </div>
  );
}

describe("useCommand gate", () => {
  it("carries the mod's standing verdict for THIS command off system.uplink.gates", async () => {
    const fixture = setupFixture();
    render(
      <fixture.Provider>
        <DeployWithGate />
      </fixture.Provider>,
    );

    // Nothing published yet: the hook knows nothing in advance, which is where every control was before the channel existed.
    expect(screen.getByText("blocked:none")).toBeTruthy();

    act(() => {
      fixture.transport.emit(
        "system.uplink.gates",
        {
          gates: [
            {
              command: "stow",
              verdict: { outcome: 0, detail: "" },
            },
            {
              command: "deploy",
              verdict: {
                // GateOutcome.Fail / CommandErrorCode.NotClearToProceed
                outcome: 1,
                errorCode: "wrongScene",
                detail: "the craft is throttled up",
              },
            },
          ],
        },
        { validAt: 0, deliveredAt: 0 },
      );
    });

    await waitFor(() => {
      expect(screen.getByText("blocked:true")).toBeTruthy();
    });
    expect(screen.getByText("detail:the craft is throttled up")).toBeTruthy();
    // The subject the mod never sends: without it the sentence names no control.
    expect(screen.getByText("command:deploy")).toBeTruthy();
  });

  it("lets the control back up when the next sample says the gate opened", async () => {
    const fixture = setupFixture();
    render(
      <fixture.Provider>
        <DeployWithGate />
      </fixture.Provider>,
    );

    act(() => {
      fixture.transport.emit(
        "system.uplink.gates",
        {
          gates: [
            {
              command: "deploy",
              verdict: {
                outcome: 1,
                errorCode: "wrongScene",
                detail: "throttled up",
              },
            },
          ],
        },
        { validAt: 0, deliveredAt: 0 },
      );
    });
    await waitFor(() => {
      expect(screen.getByText("blocked:true")).toBeTruthy();
    });

    act(() => {
      fixture.transport.emit(
        "system.uplink.gates",
        {
          gates: [
            {
              command: "deploy",
              verdict: { outcome: 0, detail: "" },
            },
          ],
        },
        { validAt: 1, deliveredAt: 1 },
      );
    });

    await waitFor(() => {
      expect(screen.getByText("blocked:false")).toBeTruthy();
    });
  });

  it("sends a delayed command while its own gate blocks it, for the game to decide on arrival", async () => {
    const fixture = setupFixture();
    const captured: {
      handle?: ReturnType<typeof useCommand<unknown, unknown>>;
    } = {};
    function Captured() {
      const handle = useCommand("deploy");
      captured.handle = handle;
      return <CommandDelay handle={handle} />;
    }
    render(
      <fixture.Provider>
        <Captured />
      </fixture.Provider>,
    );
    act(() => {
      fixture.transport.emit(
        "system.uplink.gates",
        {
          gates: [
            {
              command: "deploy",
              verdict: {
                outcome: 1,
                errorCode: "wrongScene",
                detail: "throttled up",
              },
            },
          ],
        },
        { validAt: 0, deliveredAt: 0 },
      );
    });
    await waitFor(() => {
      expect(captured.handle?.gate?.blocked).toBe(true);
    });
    expect(captured.handle?.gateStopsPress).toBe(false);

    act(() => {
      // biome-ignore lint/style/noNonNullAssertion: asserted by the waitFor above
      void captured
        .handle!.dangerouslySendWithoutInput(1, { label: "Deploy" })
        .catch(() => undefined);
    });

    expect(fixture.transport.sentCommands).toHaveLength(1);
    expect(captured.handle?.refusals).toHaveLength(0);
    // Holds the scope open across the stub's answer, which settles after the body.
    await act(async () => {});
  });

  it.each([
    "system.uplink.gates.home",
    "system.uplink.gates.craft",
  ])("reads a delayed command's verdict from %s as it reads the live topic", async (topic) => {
    const fixture = setupFixture();
    const captured: {
      handle?: ReturnType<typeof useCommand<unknown, unknown>>;
    } = {};
    function Captured() {
      const handle = useCommand("deploy");
      captured.handle = handle;
      return <CommandDelay handle={handle} />;
    }
    render(
      <fixture.Provider>
        <Captured />
      </fixture.Provider>,
    );
    expect(captured.handle?.gate).toBeUndefined();

    act(() => {
      fixture.transport.emit(
        topic,
        {
          gates: [
            {
              command: "deploy",
              verdict: { outcome: 1, errorCode: "wrongScene", detail: topic },
            },
          ],
        },
        { validAt: 0, deliveredAt: 0 },
      );
    });
    await waitFor(() => {
      expect(captured.handle?.gate?.detail).toBe(topic);
    });
    expect(captured.handle?.gate?.blocked).toBe(true);
  });

  it("sends a career command from the meta-vantage while its gate blocks it, since the verdict it holds is delayed", async () => {
    const fixture = setupFixture();
    const captured: {
      handle?: ReturnType<typeof useCommand<unknown, unknown>>;
    } = {};
    function Captured() {
      const handle = useCommand("career.tech.unlock");
      captured.handle = handle;
      return <CommandDelay handle={handle} />;
    }
    render(
      <fixture.Provider>
        <Captured />
      </fixture.Provider>,
    );
    act(() => {
      fixture.transport.emit(
        "system.uplink.gates.home",
        {
          gates: [
            {
              command: "career.tech.unlock",
              verdict: {
                outcome: 1,
                errorCode: "insufficientScience",
                detail: "short",
              },
            },
          ],
        },
        { validAt: 0, deliveredAt: 0 },
      );
    });
    await waitFor(() => {
      expect(captured.handle?.gate?.blocked).toBe(true);
    });
    expect(captured.handle?.gateStopsPress).toBe(false);

    act(() => {
      // biome-ignore lint/style/noNonNullAssertion: asserted by the waitFor above
      void captured
        // biome-ignore lint/suspicious/noExplicitAny: the args of an arbitrary command
        .handle!.dangerouslySendWithoutInput({ techId: "x" } as any)
        .catch(() => undefined);
    });
    expect(fixture.transport.sentCommands).toHaveLength(1);
    await act(async () => {});
  });

  it.each([
    [0, true],
    [4.9, true],
    [5, false],
    [10, false],
    [null, false],
  ])("stops a blocked press only when the verdict is held under five seconds (%s s)", async (seconds, stops) => {
    const fixture = setupFixture();
    const captured: {
      handle?: ReturnType<typeof useCommand<unknown, unknown>>;
    } = {};
    function Captured() {
      const handle = useCommand("career.tech.unlock");
      captured.handle = handle;
      return <CommandDelay handle={handle} />;
    }
    render(
      <fixture.Provider>
        <Captured />
      </fixture.Provider>,
    );
    act(() => {
      fixture.transport.emit(
        "system.uplink.delays",
        {
          activeVessel: [],
          elsewhere: [
            {
              command: "career.tech.unlock",
              centre: "ground:Cape",
              oneWaySeconds: seconds,
            },
          ],
        },
        { validAt: 0, deliveredAt: 0 },
      );
      fixture.transport.emit(
        "system.uplink.gates.home",
        {
          gates: [
            {
              command: "career.tech.unlock",
              verdict: {
                outcome: 1,
                errorCode: "insufficientScience",
                detail: "short",
              },
            },
          ],
        },
        { validAt: 0, deliveredAt: 0 },
      );
    });
    await waitFor(() => {
      expect(captured.handle?.gate?.blocked).toBe(true);
    });
    expect(captured.handle?.gateStopsPress).toBe(stops);

    let sent: Promise<unknown> | undefined;
    act(() => {
      sent = captured.handle
        // biome-ignore lint/suspicious/noExplicitAny: the args of an arbitrary command
        ?.dangerouslySendWithoutInput({ techId: "x" } as any);
      sent?.catch(() => undefined);
    });
    expect(fixture.transport.sentCommands).toHaveLength(stops ? 0 : 1);
    await act(async () => {
      await new Promise((resolve) => requestAnimationFrame(resolve));
    });
  });

  it("refuses an instant command locally, sending nothing, while its own gate blocks it", async () => {
    const fixture = setupFixture();
    const captured: {
      handle?: ReturnType<typeof useCommand<unknown, unknown>>;
    } = {};
    function Captured() {
      const handle = useCommand("time.setWarpIndex");
      captured.handle = handle;
      return (
        <div>
          <span>refusals:{handle.refusals.length}</span>
          <CommandDelay handle={handle} />
        </div>
      );
    }
    render(
      <fixture.Provider>
        <Captured />
      </fixture.Provider>,
    );
    act(() => {
      fixture.transport.emit(
        "system.uplink.gates",
        {
          gates: [
            {
              command: "time.setWarpIndex",
              verdict: {
                outcome: 1,
                errorCode: "wrongScene",
                detail: "throttled up",
              },
            },
          ],
        },
        { validAt: 0, deliveredAt: 0 },
      );
    });
    await waitFor(() => {
      expect(captured.handle?.gate?.blocked).toBe(true);
    });
    expect(captured.handle?.gateStopsPress).toBe(true);

    let sent: Promise<unknown> | undefined;
    act(() => {
      // biome-ignore lint/style/noNonNullAssertion: asserted by the waitFor above
      sent = captured.handle!.dangerouslySendWithoutInput(
        // biome-ignore lint/suspicious/noExplicitAny: the args of an arbitrary command
        { index: 1 } as any,
        { label: "Warp" },
      );
    });

    await expect(sent).rejects.toMatchObject({
      code: "E_REFUSED",
      errorCode: "wrongScene",
      command: "time.setWarpIndex",
      detail: "throttled up",
    });
    expect(fixture.transport.sentCommands).toHaveLength(0);
    await waitFor(() => {
      expect(screen.getByText("refusals:1")).toBeTruthy();
    });
  });

  it("sends the call naming the item its gate refuses, as advice, and the rest as usual", async () => {
    const fixture = setupFixture();
    const captured: {
      handle?: ReturnType<typeof useCommand<unknown, unknown>>;
    } = {};
    function Captured() {
      const handle = useCommand("upgrade");
      captured.handle = handle;
      return <CommandDelay handle={handle} />;
    }
    render(
      <fixture.Provider>
        <Captured />
      </fixture.Provider>,
    );
    act(() => {
      fixture.transport.emit(
        "system.uplink.gates",
        {
          gates: [
            {
              command: "upgrade",
              verdict: { outcome: 2, detail: "" },
              itemSets: [
                {
                  argument: "facilityId",
                  items: [
                    {
                      value: "LaunchPad",
                      verdict: {
                        outcome: 1,
                        errorCode: "insufficientFunds",
                        detail: "short of funds",
                      },
                    },
                  ],
                },
              ],
            },
          ],
        },
        { validAt: 0, deliveredAt: 0 },
      );
    });
    await waitFor(() => {
      expect(
        captured.handle?.gateFor({ facilityId: "LaunchPad" })?.blocked,
      ).toBe(true);
    });
    expect(captured.handle?.gate?.blocked).toBe(false);
    expect(captured.handle?.gateFor({ facilityId: "Runway" })?.blocked).toBe(
      false,
    );

    act(() => {
      // biome-ignore lint/style/noNonNullAssertion: asserted by the waitFor above
      void captured
        .handle!.dangerouslySendWithoutInput({ facilityId: "LaunchPad" })
        .catch(() => undefined);
    });
    expect(fixture.transport.sentCommands).toHaveLength(1);

    act(() => {
      // biome-ignore lint/style/noNonNullAssertion: asserted by the waitFor above
      void captured
        .handle!.dangerouslySendWithoutInput({ facilityId: "Runway" })
        .catch(() => undefined);
    });
    expect(fixture.transport.sentCommands).toHaveLength(2);
    // Holds the scope open across the stub's answer, which settles after the body.
    await act(async () => {});
  });

  it("dispatches once the gate reopens", async () => {
    const fixture = setupFixture();
    const captured: {
      handle?: ReturnType<typeof useCommand<unknown, unknown>>;
    } = {};
    function Captured() {
      const handle = useCommand("deploy");
      captured.handle = handle;
      return <CommandDelay handle={handle} />;
    }
    render(
      <fixture.Provider>
        <Captured />
      </fixture.Provider>,
    );
    act(() => {
      fixture.transport.emit(
        "system.uplink.gates",
        {
          gates: [
            {
              command: "deploy",
              verdict: { outcome: 0, detail: "" },
            },
          ],
        },
        { validAt: 0, deliveredAt: 0 },
      );
    });
    await waitFor(() => {
      expect(captured.handle?.gate?.blocked).toBe(false);
    });

    act(() => {
      // biome-ignore lint/style/noNonNullAssertion: asserted by the waitFor above
      void captured
        .handle!.dangerouslySendWithoutInput(1)
        .catch(() => undefined);
    });

    expect(fixture.transport.sentCommands).toHaveLength(1);
    // Holds the scope open across the stub's answer, which settles after the body.
    await act(async () => {});
  });

  /**
   * A press with nothing mounted must not resolve `send()` with `undefined`:
   * that would make every control that awaits it settle back at rest and
   * render exactly as it does for a command that worked. Nothing was
   * dispatched, so nothing decided: that is a loss, which is what the
   * controls are already built to draw.
   */
  it("rejects a dispatch made with no provider mounted rather than resolving it", async () => {
    let handle: ReturnType<typeof useCommand<unknown, unknown>> | null = null;
    function Unmounted() {
      handle = useCommand("deploy");
      return null;
    }
    render(<Unmounted />);

    expect(handle).not.toBeNull();
    // biome-ignore lint/style/noNonNullAssertion: asserted non-null on the line above
    await expect(handle!.dangerouslySendWithoutInput(1)).rejects.toMatchObject({
      code: "E_LOST",
    });
  });
});

/**
 * `comms.delay.oneWaySeconds` carries a null that is not a zero: the contract
 * (`Sitrep.Contract/Comms.cs:CommsDelay`) splits "no measurable path home" from
 * "the delay feature is off and the craft is connected" by that value alone,
 * and `delay-authority.ts` names zero the one direction the read must never
 * fail in. So the handle reports what it knows and no more: `null` when there
 * is nothing to measure, `0` only when a zero was actually measured or the
 * command is instant by construction.
 */
describe("useCommand delay reading", () => {
  function DelayReadout() {
    const cmd = useCommand("deploy");
    return (
      <div>
        <span>delay:{String(cmd.effectiveDelaySeconds)}</span>
        <span>mode:{String(cmd.delayMode)}</span>
        <span>reading:{String(cmd.delayReading?.state ?? null)}</span>
        <CommandDelay handle={cmd} />
      </div>
    );
  }

  function renderReadout() {
    // Frames suspended: every transition here is driven by an explicit `transport.emit(...)` inside `act()`, never by wall time passing, and the view clock's frame loop has no stopping condition of its own (view-clock.ts): left running it keeps ticking on real time past the test body and updates DelayReadout outside act().
    const fixture = setupFixture({ suspendFrames: true });
    render(
      <fixture.Provider>
        <DelayReadout />
      </fixture.Provider>,
    );
    act(() => {
      fixture.transport.emit("system.uplink.delays", {
        activeVessel: ["deploy"],
        elsewhere: [],
      });
    });
    return fixture;
  }

  /**
   * Drains the one animation frame `TelemetryProvider`'s ingest-coalescing
   * effect always arms after a `transport.emit` (`context.tsx`'s
   * `scheduleFrame`, real under vitest's jsdom `pretendToBeVisual`), inside
   * `act()`. Left undrained it fires during test teardown instead, updating
   * `DelayReadout` (a fresh `delayReading` object every `beginFrame`) outside
   * any `act()` scope.
   */
  async function settleIngestFrame() {
    await act(async () => {
      await new Promise((resolve) => requestAnimationFrame(resolve));
    });
  }

  it("reports a null one-way as no-path, never as zero delay", async () => {
    const fixture = renderReadout();
    act(() => {
      fixture.transport.emit(
        "comms.delay",
        { source: 0, oneWaySeconds: null },
        { validAt: 0, deliveredAt: 0 },
      );
    });

    await waitFor(() => {
      expect(screen.getByText("mode:no-path")).toBeTruthy();
    });
    expect(screen.getByText("delay:null")).toBeTruthy();
    await settleIngestFrame();
  });

  it("reports a measured zero as a live zero, which is a different answer", async () => {
    const fixture = renderReadout();
    act(() => {
      fixture.transport.emit(
        "comms.delay",
        { source: 0, oneWaySeconds: 0 },
        { validAt: 0, deliveredAt: 0 },
      );
    });

    await waitFor(() => {
      expect(screen.getByText("mode:live")).toBeTruthy();
    });
    expect(screen.getByText("delay:0")).toBeTruthy();
    await settleIngestFrame();
  });

  it("reports a measured light-time as itself", async () => {
    const fixture = renderReadout();
    act(() => {
      fixture.transport.emit(
        "comms.delay",
        { source: 1, oneWaySeconds: 240 },
        { validAt: 0, deliveredAt: 0 },
      );
    });

    await waitFor(() => {
      expect(screen.getByText("mode:staged")).toBeTruthy();
    });
    expect(screen.getByText("delay:240")).toBeTruthy();
    await settleIngestFrame();
  });

  /**
   * No reading at all is its own answer, and it is not "no path": a widget that
   * does not carry `comms.delay` has heard nothing about the link, which is why
   * `delayMode` is null here rather than `"no-path"`. What it must not do is
   * claim a zero, for the same reason the no-path case must not.
   */
  it("hands out the measured one-way as a reading, held once comms.delay goes quiet", async () => {
    const fixture = renderReadout();
    act(() => {
      fixture.transport.emit(
        "comms.delay",
        { source: 1, oneWaySeconds: 240 },
        { validAt: 0, deliveredAt: 0 },
      );
    });
    await waitFor(() => {
      expect(screen.getByText("reading:observed")).toBeTruthy();
    });

    act(() => {
      fixture.transport.emit(
        "comms.delay",
        { source: 1, oneWaySeconds: 240 },
        { validAt: 0, deliveredAt: 0, staleness: Staleness.Held },
      );
    });
    await waitFor(() => {
      expect(screen.getByText("reading:held")).toBeTruthy();
    });
  });

  it("hands out no delay reading where there is no path to measure", async () => {
    const fixture = renderReadout();
    act(() => {
      fixture.transport.emit(
        "comms.delay",
        { source: 0, oneWaySeconds: null },
        { validAt: 0, deliveredAt: 0 },
      );
    });
    await waitFor(() => {
      expect(screen.getByText("mode:no-path")).toBeTruthy();
    });
    expect(screen.getByText("reading:null")).toBeTruthy();
    await settleIngestFrame();
  });

  it("reports no delay reading at all as unknown, not as zero and not as no-path", async () => {
    renderReadout();
    expect(screen.getByText("delay:null")).toBeTruthy();
    expect(screen.getByText("mode:null")).toBeTruthy();
    await settleIngestFrame();
  });
});

describe("useCommand send status", () => {
  function SendStatusReadout() {
    const cmd = useCommand("deploy");
    const status = cmd.sendStatus;
    return (
      <div>
        <span>sends:{status?.sends ?? "unknown"}</span>
        <span>contact:{status?.contact.kind ?? "unknown"}</span>
        <span>delay:{status?.signalDelay ? "quoted" : "absent"}</span>
      </div>
    );
  }

  function renderReadout() {
    const fixture = setupFixture({ suspendFrames: true });
    render(
      <fixture.Provider>
        <SendStatusReadout />
      </fixture.Provider>,
    );
    return fixture;
  }

  async function settleIngestFrame() {
    await act(async () => {
      await new Promise((resolve) => requestAnimationFrame(resolve));
    });
  }

  function emitRoute(
    fixture: ReturnType<typeof setupFixture>,
    route: Record<string, unknown>,
  ) {
    act(() => {
      fixture.transport.emit(
        "comms.route",
        {
          routes: [
            { from: "ground:ksc", to: "vessel:probe", sentUt: 0, ...route },
          ],
        },
        { validAt: 0, deliveredAt: 0 },
      );
    });
  }

  it("knows nothing before a route arrives", async () => {
    renderReadout();
    expect(screen.getByText("sends:unknown")).toBeTruthy();
    await settleIngestFrame();
  });

  it("sends at once on a live route", async () => {
    const fixture = renderReadout();
    emitRoute(fixture, { arrivalUt: 480, live: true, holds: [] });
    await waitFor(() => {
      expect(screen.getByText("sends:now")).toBeTruthy();
    });
    expect(screen.getByText("delay:quoted")).toBeTruthy();
    await settleIngestFrame();
  });

  it("holds for a predicted contact", async () => {
    const fixture = renderReadout();
    emitRoute(fixture, {
      arrivalUt: 900,
      live: false,
      holds: [{ at: "ground:ksc", arriveUt: 0, departUt: 400 }],
    });
    await waitFor(() => {
      expect(screen.getByText("sends:held")).toBeTruthy();
    });
    expect(screen.getByText("contact:back-in")).toBeTruthy();
    await settleIngestFrame();
  });

  it("reports no route as no route, never a zero delay", async () => {
    const fixture = renderReadout();
    emitRoute(fixture, { live: false, holds: [] });
    await waitFor(() => {
      expect(screen.getByText("contact:none")).toBeTruthy();
    });
    expect(screen.getByText("delay:absent")).toBeTruthy();
    await settleIngestFrame();
  });
});

describe("useCommand: a refusal the mod's check returned, then the state it was about changes", () => {
  const upgradeGates = (outcome: number) => ({
    gates: [
      {
        command: "upgrade",
        verdict: { outcome: 2, detail: "" },
        itemSets: [
          {
            argument: "facilityId",
            items: [
              {
                value: "LaunchPad",
                verdict: {
                  outcome,
                  errorCode: "insufficientFunds",
                  detail: "",
                },
              },
            ],
          },
        ],
      },
    ],
  });

  it("stops holding the control dark once the engine publishes the item as allowed", async () => {
    const fixture = setupFixture();
    fixture.transport.setCommandHandler(() => ({
      success: true,
      payload: {
        outcome: 1,
        errorCode: "insufficientFunds",
        detail: "short of funds",
      },
    }));
    const captured: {
      handle?: ReturnType<typeof useCommand<unknown, unknown>>;
    } = {};
    function Captured() {
      captured.handle = useCommand("upgrade", { rail: false });
      return null;
    }
    render(
      <fixture.Provider>
        <Captured />
      </fixture.Provider>,
    );
    const args = { facilityId: "LaunchPad" };
    act(() => {
      fixture.transport.emit("system.uplink.gates", upgradeGates(0), {
        validAt: 0,
        deliveredAt: 0,
      });
    });
    await act(async () => {
      await captured.handle?.check?.(args);
    });
    expect(captured.handle?.gateFor(args)?.blocked).toBe(true);

    act(() => {
      fixture.transport.emit("system.uplink.gates", upgradeGates(0), {
        validAt: 1,
        deliveredAt: 1,
      });
    });
    await waitFor(() => {
      expect(captured.handle?.gateFor(args)?.blocked).toBe(false);
    });
  });
});

describe("useCommand acceptance and warnings", () => {
  function Throttle() {
    const cmd = useCommand("deploy");
    const accepted =
      cmd.status.phase === "in-flight" ? String(cmd.status.accepted) : "-";
    return (
      <div>
        <button
          type="button"
          onClick={() =>
            void cmd.dangerouslySendWithoutInput(1).catch(() => {})
          }
        >
          go
        </button>
        <span>accepted:{accepted}</span>
        <span>warnings:{cmd.warnings.map((w) => w.warning).join("|")}</span>
      </div>
    );
  }

  it("marks a send accepted when the mod accepts it, and lists its warning while it is in flight", async () => {
    const fixture = setupFixture();
    render(
      <fixture.Provider>
        <Throttle />
      </fixture.Provider>,
    );
    fixture.transport.holdCommands();
    fireEvent.click(screen.getByText("go"));
    const [id] = fixture.transport.sentCommands.map((c) => c.requestId);
    expect(screen.getByText("accepted:undefined")).toBeTruthy();
    expect(screen.getByText("warnings:")).toBeTruthy();

    act(() => {
      fixture.transport.emitRaw({
        type: "command-accepted",
        requestId: id,
        oneWaySeconds: 20,
        warning: "lost if it has to wait at Duna Relay",
      });
    });
    await waitFor(() => expect(screen.getByText("accepted:true")).toBeTruthy());
    expect(
      screen.getByText("warnings:lost if it has to wait at Duna Relay"),
    ).toBeTruthy();

    act(() => fixture.transport.answerHeldCommands());
    await waitFor(() => expect(screen.getByText("warnings:")).toBeTruthy());
  });

  const queued = (clientRequestId: string, warning?: string) => ({
    id: `engine-${clientRequestId}`,
    clientRequestId,
    command: "deploy",
    label: "Throttle",
    topic: "",
    vantage: "ground:Kerbin: KSC",
    dispatchedAt: 1000,
    oneWaySeconds: null,
    predictedHeldAt: "relay-1",
    predictedReplyUt: 1100,
    ...(warning ? { warning } : {}),
  });

  it("lists the warning on a command another screen of the centre sent, while it is on the queue", async () => {
    const fixture = setupFixture();
    render(
      <fixture.Provider>
        <Throttle />
      </fixture.Provider>,
    );
    act(() => {
      fixture.transport.emit(
        "system.uplink.pending",
        {
          pending: [
            queued("station-ab12:c1", "lost if it has to wait at Duna Relay"),
          ],
        },
        { validAt: 1000, deliveredAt: 1000 },
      );
    });
    await waitFor(() =>
      expect(
        screen.getByText("warnings:lost if it has to wait at Duna Relay"),
      ).toBeTruthy(),
    );

    act(() => {
      fixture.transport.emit(
        "system.uplink.pending",
        { pending: [] },
        { validAt: 1000, deliveredAt: 1000 },
      );
    });
    await waitFor(() => expect(screen.getByText("warnings:")).toBeTruthy());
  });

  it("lists its own warning once when the mod says it both in the acceptance and on the queue", async () => {
    const fixture = setupFixture();
    render(
      <fixture.Provider>
        <Throttle />
      </fixture.Provider>,
    );
    fixture.transport.holdCommands();
    fireEvent.click(screen.getByText("go"));
    const [id] = fixture.transport.sentCommands.map((c) => c.requestId);
    act(() => {
      fixture.transport.emitRaw({
        type: "command-accepted",
        requestId: id,
        warning: "lost if it has to wait at Duna Relay",
      });
      fixture.transport.emit(
        "system.uplink.pending",
        {
          pending: [queued(id, "lost if it has to wait at Duna Relay")],
        },
        { validAt: 1000, deliveredAt: 1000 },
      );
    });
    await waitFor(() =>
      expect(
        screen.getByText("warnings:lost if it has to wait at Duna Relay"),
      ).toBeTruthy(),
    );
  });
});
