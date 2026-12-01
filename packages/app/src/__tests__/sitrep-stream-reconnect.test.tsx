import { ActionGroupComponent } from "@ksp-gonogo/components";
import {
  clearRegistry,
  DashboardItemContext,
  useTelemetry,
} from "@ksp-gonogo/core";
import {
  act,
  probeText,
  render,
  screen,
  waitFor,
  within,
} from "@ksp-gonogo/test-utils";
import { NULL_DISPLAY } from "@ksp-gonogo/ui-kit";
import { expectNoA11yViolations } from "@ksp-gonogo/ui-kit/testing";
import { ws } from "msw";
import { setupServer } from "msw/node";
import {
  afterAll,
  afterEach,
  beforeAll,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import { SitrepTelemetryProvider } from "../telemetry/SitrepTelemetryProvider";
import {
  getSitrepTransportStatus,
  resetSitrepRuntimeForTests,
} from "../telemetry/sitrepRuntime";
import type { LinkClient } from "../test/peerFakes";

/**
 * A page left open across a game restart: the stream goes quiet (with or
 * without a close), a new server answers, and the widget must recover without
 * a reload. The new server's frames carry an older timeline epoch and clock,
 * as a restarted mod's do.
 */

const link = ws.link("ws://localhost:8090");
const server = setupServer();

beforeAll(() => server.listen());
afterEach(() => {
  server.resetHandlers();
  clearRegistry();
  resetSitrepRuntimeForTests();
  vi.useRealTimers();
});
afterAll(() => server.close());

function throttleFrame(throttle: number, epoch: number, validAt: number) {
  return JSON.stringify({
    type: "stream-data",
    topic: "vessel.control",
    payload: { throttle },
    meta: {
      source: "test",
      validAt,
      seq: 0,
      deliveredAt: validAt,
      vantage: "test",
      quality: 0,
      active: false,
      staleness: 0,
      timelineEpoch: epoch,
    },
  });
}

function Throttle() {
  const reading = useTelemetry("vessel.control");
  const throttle =
    reading.state === "observed" || reading.state === "held"
      ? reading.value.throttle
      : undefined;
  return (
    <div>throttle:{throttle == null ? NULL_DISPLAY : probeText(throttle)}</div>
  );
}

interface Connection {
  client: LinkClient;
  received: string[];
}

function track(connections: Connection[], bootIds: string[] = []) {
  return link.addEventListener("connection", ({ client }) => {
    const bootId = bootIds[connections.length] ?? `boot-${connections.length}`;
    client.send(JSON.stringify({ type: "hello", bootId }));
    const received: string[] = [];
    client.addEventListener("message", (event) =>
      received.push(String(event.data)),
    );
    connections.push({ client, received });
  });
}

async function advance(ms: number) {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(ms);
  });
}

async function mountAndReceiveFirstGame(
  connections: Connection[],
  bootIds: string[] = [],
) {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  server.use(track(connections, bootIds));
  const view = render(
    <SitrepTelemetryProvider enabled host="localhost" port={8090}>
      <Throttle />
    </SitrepTelemetryProvider>,
  );
  await waitFor(() => expect(connections).toHaveLength(1));
  await waitFor(() => expect(getSitrepTransportStatus()).toBe("connected"));
  await act(async () => {
    connections[0].client.send(throttleFrame(0.75, 5, 1000));
  });
  expect(await screen.findByText("throttle:0.75")).toBeTruthy();
  return view;
}

describe("Sitrep stream recovers across a game restart without a reload", () => {
  it("a reconnect to the same run keeps what the page holds, and sets the subscription up again", async () => {
    const connections: Connection[] = [];
    const { container } = await mountAndReceiveFirstGame(connections, [
      "same-run",
      "same-run",
    ]);

    await act(async () => {
      connections[0].client.close();
    });
    await advance(5_000);
    await waitFor(() => expect(connections).toHaveLength(2));
    await waitFor(() => expect(getSitrepTransportStatus()).toBe("connected"));
    await waitFor(() =>
      expect(connections[1].received.join("")).toContain("vessel.control"),
    );
    expect(screen.getByText("throttle:0.75")).toBeTruthy();

    await act(async () => {
      connections[1].client.send(throttleFrame(0.5, 5, 1010));
    });
    expect(await screen.findByText("throttle:0.5")).toBeTruthy();
    await expectNoA11yViolations(container);
  });

  it("a socket that goes silent without closing is replaced and the new game's frames are shown", async () => {
    const connections: Connection[] = [];
    const { container } = await mountAndReceiveFirstGame(connections);

    // 3 s of silence plus the 2 s unanswered probe drops the socket, one second ahead of its first retry.
    await advance(5_000);
    expect(getSitrepTransportStatus()).toBe("reconnecting");
    expect(screen.getByText("throttle:0.75")).toBeTruthy();

    await advance(1_000);
    await waitFor(() => expect(connections).toHaveLength(2));
    await waitFor(() => expect(getSitrepTransportStatus()).toBe("connected"));
    await waitFor(() =>
      expect(connections[1].received.join("")).toContain("vessel.control"),
    );
    expect(screen.getByText(`throttle:${NULL_DISPLAY}`)).toBeTruthy();

    await act(async () => {
      connections[1].client.send(throttleFrame(0.25, 0, 10));
    });
    expect(await screen.findByText("throttle:0.25")).toBeTruthy();
    await expectNoA11yViolations(container);
  });

  it("an idle but healthy server for 90 seconds causes no reconnect and keeps what the page holds", async () => {
    const connections: Connection[] = [];
    const { container } = await mountAndReceiveFirstGame(connections);
    // A server that has nothing to publish still answers the transport's ping, as the mod does.
    connections[0].client.addEventListener("message", (event) => {
      const message = JSON.parse(String(event.data));
      if (message.type !== "ping") return;
      connections[0].client.send(
        JSON.stringify({ type: "pong", nonce: message.nonce }),
      );
    });

    for (let i = 0; i < 9; i++) await advance(10_000);

    expect(connections).toHaveLength(1);
    expect(getSitrepTransportStatus()).toBe("connected");
    expect(screen.getByText("throttle:0.75")).toBeTruthy();
    await expectNoA11yViolations(container);
  });

  it("a plain close and reopen shows the new game's frames", async () => {
    const connections: Connection[] = [];
    const { container } = await mountAndReceiveFirstGame(connections);

    await act(async () => {
      connections[0].client.close();
    });
    await advance(5_000);
    await waitFor(() => expect(connections).toHaveLength(2));
    await waitFor(() => expect(getSitrepTransportStatus()).toBe("connected"));
    await waitFor(() =>
      expect(connections[1].received.join("")).toContain("vessel.control"),
    );

    await act(async () => {
      connections[1].client.send(throttleFrame(0.25, 0, 10));
    });
    expect(await screen.findByText("throttle:0.25")).toBeTruthy();
    await expectNoA11yViolations(container);
  });

  it("an action group with a command in flight survives the game restarting under it", async () => {
    const connections: Connection[] = [];
    vi.useFakeTimers({ shouldAdvanceTime: true });
    server.use(track(connections));
    const errors = vi.spyOn(console, "error");
    render(
      <SitrepTelemetryProvider enabled host="localhost" port={8090}>
        <DashboardItemContext.Provider value={{ instanceId: "ag" }}>
          <ActionGroupComponent
            config={{ actionGroupId: "SAS" }}
            id="ag"
            w={6}
            h={6}
          />
        </DashboardItemContext.Provider>
      </SitrepTelemetryProvider>,
    );
    await waitFor(() => expect(connections).toHaveLength(1));
    await waitFor(() => expect(getSitrepTransportStatus()).toBe("connected"));
    const controlFrame = (sas: boolean, epoch: number, validAt: number) =>
      JSON.stringify({
        type: "stream-data",
        topic: "vessel.control",
        payload: {
          sas,
          sasMode: 0,
          throttle: 0,
          rcs: false,
          gear: false,
          brakes: false,
          lights: false,
          abort: false,
          precisionControl: false,
          actionGroups: [],
        },
        meta: {
          source: "test",
          validAt,
          seq: 0,
          deliveredAt: validAt,
          vantage: "test",
          quality: 0,
          active: false,
          staleness: 0,
          timelineEpoch: epoch,
        },
      });
    await act(async () => {
      connections[0].client.send(controlFrame(true, 5, 1000));
    });
    /* Delivery takes a turn of the clock, and the paddle drawn from it must commit inside act. */
    await advance(100);
    const toggle = await screen.findByRole("group", { name: "Toggle SAS" });
    const side = (name: "ON" | "OFF") =>
      within(toggle).getByRole("button", { name });
    await waitFor(() =>
      expect(side("ON")).toHaveAttribute("aria-pressed", "true"),
    );

    await act(async () => {
      side("OFF").click();
    });

    await act(async () => {
      connections[0].client.close();
    });
    await advance(5_000);
    await waitFor(() => expect(connections).toHaveLength(2));
    await waitFor(() => expect(getSitrepTransportStatus()).toBe("connected"));
    await act(async () => {
      connections[1].client.send(
        JSON.stringify({
          type: "game-state",
          bootId: "run-a",
          timelineEpoch: 0,
          state: "loading",
          scene: "FLIGHT",
        }),
      );
    });
    await advance(1_000);
    await act(async () => {
      connections[1].client.send(
        JSON.stringify({
          type: "game-state",
          state: "ready",
          scene: "FLIGHT",
          bootId: "run-a",
          timelineEpoch: 0,
        }),
      );
      connections[1].client.send(controlFrame(false, 0, 10));
    });

    await waitFor(() =>
      expect(side("OFF")).toHaveAttribute("aria-pressed", "true"),
    );
    expect(
      errors.mock.calls
        .map((call) => String(call[0]))
        .filter((message) => /Maximum update|getSnapshot/.test(message)),
    ).toEqual([]);
  });
});
