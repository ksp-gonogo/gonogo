import {
  TelemetryClient,
  TelemetryProvider,
  TimelineStore,
  ViewClock,
} from "@ksp-gonogo/sitrep-client";
import {
  createFakeWallClock,
  StubTransport,
} from "@ksp-gonogo/sitrep-sdk/testing";
import { act, render, screen } from "@ksp-gonogo/test-utils";
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  forgetHeldSignalLoss,
  SignalLossIndicator,
} from "./SignalLossIndicator";

const DELAY_SECONDS = 5;

function setupStream() {
  const wall = createFakeWallClock();
  const transport = new StubTransport();
  const client = new TelemetryClient(transport);
  const clock = new ViewClock({
    nowWall: wall.now,
    warpRate: () => 1,
    delaySeconds: () => DELAY_SECONDS,
  });
  const store = new TimelineStore(clock);

  function Provider({ children }: { children: ReactNode }) {
    return (
      <TelemetryProvider client={client} store={store}>
        {children}
      </TelemetryProvider>
    );
  }

  let ut = 0;
  let epoch = 0;
  const emit = (topic: string, payload: unknown, validAt = ut) =>
    transport.emit(topic, payload, {
      validAt,
      deliveredAt: validAt,
      timelineEpoch: epoch,
    });
  /* A live topic keeps arriving through a blackout and moves the view clock's horizon on. */
  const advance = async (seconds: number) => {
    await act(async () => {
      ut += seconds;
      wall.advanceBy(seconds);
      emit("vessel.comms", { connected: true, signalStrength: 0.5 });
      store.beginFrame();
      vi.advanceTimersByTime(seconds * 1000);
    });
  };
  const rejoin = () => {
    epoch += 1;
  };
  /* A quickload: a new timeline whose clock reads the save's time. */
  const load = (to: number) => {
    epoch += 1;
    ut = to;
  };
  return { Provider, emit, advance, rejoin, load };
}

function elapsedSeconds(): number {
  const text = screen.getByRole("status").textContent ?? "";
  const minutes = /(\d+)\s*min/.exec(text);
  const seconds = /(\d+)\s*s\b/.exec(text);
  return Number(minutes?.[1] ?? 0) * 60 + Number(seconds?.[1] ?? 0);
}

beforeEach(() => {
  vi.useFakeTimers({
    toFake: ["setTimeout", "clearTimeout", "setInterval", "clearInterval"],
  });
});

afterEach(() => {
  forgetHeldSignalLoss();
  vi.useRealTimers();
});

describe("SignalLossIndicator: a rejoin in the middle of a loss", () => {
  it("keeps counting from the start of the loss while the link report is awaited again", async () => {
    const fixture = setupStream();
    render(
      <fixture.Provider>
        <SignalLossIndicator />
      </fixture.Provider>,
    );

    await act(async () => {
      fixture.emit("comms.link", { connected: true });
    });
    await fixture.advance(DELAY_SECONDS);
    await act(async () => {
      fixture.emit("comms.link", { connected: false });
    });
    await fixture.advance(DELAY_SECONDS);
    await fixture.advance(60);
    expect(screen.getByText("SIGNAL LOSS")).toBeTruthy();
    const before = elapsedSeconds();
    expect(before).toBeGreaterThanOrEqual(55);

    fixture.rejoin();
    await fixture.advance(2);
    expect(screen.queryByText("SIGNAL LOSS")).toBeNull();

    await act(async () => {
      fixture.emit("comms.link", { connected: false });
    });
    await fixture.advance(DELAY_SECONDS);
    expect(screen.getByText("SIGNAL LOSS")).toBeTruthy();
    expect(elapsedSeconds()).toBeGreaterThanOrEqual(before);
  });

  it("keeps counting when the indicator is unmounted and mounted again, as a host change does", async () => {
    const fixture = setupStream();
    const view = render(
      <fixture.Provider>
        <SignalLossIndicator />
      </fixture.Provider>,
    );

    await act(async () => {
      fixture.emit("comms.link", { connected: true });
    });
    await fixture.advance(DELAY_SECONDS);
    await act(async () => {
      fixture.emit("comms.link", { connected: false });
    });
    await fixture.advance(DELAY_SECONDS);
    await fixture.advance(60);
    const before = elapsedSeconds();
    expect(before).toBeGreaterThanOrEqual(55);

    view.unmount();
    await fixture.advance(2);
    render(
      <fixture.Provider>
        <SignalLossIndicator />
      </fixture.Provider>,
    );
    await fixture.advance(DELAY_SECONDS);
    expect(screen.getByText("SIGNAL LOSS")).toBeTruthy();
    expect(elapsedSeconds()).toBeGreaterThanOrEqual(before);
  });

  it("forgets a loss after a load to a save made before it began", async () => {
    const fixture = setupStream();
    const link = async (connected: boolean, seconds: number) => {
      await act(async () => {
        fixture.emit("comms.link", { connected });
      });
      await fixture.advance(seconds);
    };
    fixture.load(980);
    render(
      <fixture.Provider>
        <SignalLossIndicator />
      </fixture.Provider>,
    );
    await link(true, DELAY_SECONDS);
    await link(false, DELAY_SECONDS);
    await fixture.advance(30);
    expect(screen.getByText("SIGNAL LOSS")).toBeTruthy();

    fixture.load(700);
    await link(true, 2);
    expect(screen.queryByText("SIGNAL LOSS")).toBeNull();
    await link(true, DELAY_SECONDS);

    await link(false, DELAY_SECONDS);
    await fixture.advance(30);
    expect(screen.getByText("SIGNAL LOSS")).toBeTruthy();
    expect(elapsedSeconds()).toBeGreaterThanOrEqual(25);
    expect(elapsedSeconds()).toBeLessThan(60);
  });

  it("keeps a loss after a load to a save made inside it", async () => {
    const fixture = setupStream();
    render(
      <fixture.Provider>
        <SignalLossIndicator />
      </fixture.Provider>,
    );
    await act(async () => {
      fixture.emit("comms.link", { connected: true });
    });
    await fixture.advance(DELAY_SECONDS);
    await act(async () => {
      fixture.emit("comms.link", { connected: false });
    });
    await fixture.advance(DELAY_SECONDS);
    await fixture.advance(60);

    fixture.load(40);
    await act(async () => {
      fixture.emit("comms.link", { connected: false });
    });
    await fixture.advance(DELAY_SECONDS);
    await fixture.advance(60);
    expect(screen.getByText("SIGNAL LOSS")).toBeTruthy();
    expect(elapsedSeconds()).toBeGreaterThanOrEqual(90);
  });

  it("starts a new count when the link reports up and goes down again", async () => {
    const fixture = setupStream();
    render(
      <fixture.Provider>
        <SignalLossIndicator />
      </fixture.Provider>,
    );

    await act(async () => {
      fixture.emit("comms.link", { connected: true });
    });
    await fixture.advance(DELAY_SECONDS);
    await act(async () => {
      fixture.emit("comms.link", { connected: false });
    });
    await fixture.advance(DELAY_SECONDS);
    await fixture.advance(60);
    expect(screen.getByText("SIGNAL LOSS")).toBeTruthy();
    const first = elapsedSeconds();

    await act(async () => {
      fixture.emit("comms.link", { connected: true });
    });
    await fixture.advance(DELAY_SECONDS);
    expect(screen.queryByText("SIGNAL LOSS")).toBeNull();

    await act(async () => {
      fixture.emit("comms.link", { connected: false });
    });
    await fixture.advance(DELAY_SECONDS);
    expect(screen.getByText("SIGNAL LOSS")).toBeTruthy();
    expect(elapsedSeconds()).toBeLessThan(first);
  });

  const flying = { vesselId: "craft-a", name: "Craft A" };

  /* A loss a minute old on a craft the screen knows it is flying. */
  async function loseContact(fixture: ReturnType<typeof setupStream>) {
    await act(async () => {
      fixture.emit("vessel.identity", flying);
      fixture.emit("comms.link", { connected: true });
    });
    await fixture.advance(DELAY_SECONDS);
    await act(async () => {
      fixture.emit("comms.link", { connected: false });
    });
    await fixture.advance(DELAY_SECONDS);
    await fixture.advance(60);
    expect(screen.getByText("SIGNAL LOSS")).toBeTruthy();
  }

  function mount(fixture: ReturnType<typeof setupStream>) {
    return render(
      <fixture.Provider>
        <SignalLossIndicator />
      </fixture.Provider>,
    );
  }

  it.each([
    ["withdrawn", null],
    ["reported as nothing", { connected: null }],
    ["left reading down", { connected: false }],
  ])("shows no banner once no craft is being flown, with the link %s", async (_, link) => {
    const fixture = setupStream();
    mount(fixture);
    await loseContact(fixture);

    await act(async () => {
      fixture.emit("comms.link", link);
      fixture.emit("vessel.identity", null);
    });
    await fixture.advance(DELAY_SECONDS);
    expect(screen.queryByText("SIGNAL LOSS")).toBeNull();
    await fixture.advance(60);
    expect(screen.queryByText("SIGNAL LOSS")).toBeNull();
  });

  it("drops a loss at once when a load takes the game back to before it", async () => {
    const fixture = setupStream();
    fixture.load(980);
    mount(fixture);
    await loseContact(fixture);

    fixture.load(700);
    await act(async () => {
      fixture.emit("vessel.identity", flying);
      fixture.emit("comms.link", { connected: null });
    });
    await fixture.advance(DELAY_SECONDS);
    expect(screen.queryByText("SIGNAL LOSS")).toBeNull();
  });

  it("does not carry a loss to a craft switched to before that craft's link is in", async () => {
    const fixture = setupStream();
    mount(fixture);
    await loseContact(fixture);

    await act(async () => {
      fixture.emit("comms.link", null);
      fixture.emit("vessel.identity", { vesselId: "craft-b", name: "B" });
    });
    await fixture.advance(DELAY_SECONDS);
    expect(screen.queryByText("SIGNAL LOSS")).toBeNull();
  });

  it("keeps the banner and its count over a reload of the screen", async () => {
    const fixture = setupStream();
    const view = mount(fixture);
    await loseContact(fixture);
    const before = elapsedSeconds();

    view.unmount();
    // A second instance of the module, as a reloaded page has, over the same tab storage.
    const reloadedPage = "./SignalLossIndicator?reloaded";
    const reloaded: typeof import("./SignalLossIndicator") = await import(
      /* @vite-ignore */ reloadedPage
    );
    render(
      <fixture.Provider>
        <reloaded.SignalLossIndicator />
      </fixture.Provider>,
    );
    await fixture.advance(DELAY_SECONDS);
    expect(screen.getByText("SIGNAL LOSS")).toBeTruthy();
    expect(elapsedSeconds()).toBeGreaterThanOrEqual(before);
    reloaded.forgetHeldSignalLoss();
  });
});
