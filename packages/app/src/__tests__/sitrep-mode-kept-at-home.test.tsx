import { clearRegistry } from "@ksp-gonogo/core";
import { type ModeLayer, setModeLayer } from "@ksp-gonogo/sitrep-client";
import { stillTrue } from "@ksp-gonogo/sitrep-sdk";
import {
  resetModeViewForTests,
  useStream,
  useTelemetry,
} from "@ksp-gonogo/sitrep-sdk/spine";
import { act, render, screen, waitFor } from "@ksp-gonogo/test-utils";
import { ws } from "msw";
import { setupServer } from "msw/node";
import { afterAll, afterEach, beforeAll, beforeEach, expect, it } from "vitest";
import orbitFrame from "../modes/__fixtures__/orbit-frame.json";
import { ModeLayerProvider } from "../modes/ModeLayerProvider";
import { SitrepTelemetryProvider } from "../telemetry/SitrepTelemetryProvider";
import {
  getSitrepTransportStatus,
  resetSitrepRuntimeForTests,
} from "../telemetry/sitrepRuntime";

/*
 * Planning answers for the whole craft, so a craft Topic it does not model
 * reads as not known. A Topic an Uplink declares kept at home, and every Topic
 * under a prefix it declares so, stays on the live stream.
 */

const link = ws.link("ws://localhost:8090");
const server = setupServer();

beforeAll(() => server.listen());
beforeEach(() => {
  setModeLayer(undefined);
  resetModeViewForTests();
});
afterEach(() => {
  server.resetHandlers();
  clearRegistry();
  resetSitrepRuntimeForTests();
});
afterAll(() => server.close());

const AT = 1_000;

function frame(topic: string, payload: unknown, validAt = AT) {
  return JSON.stringify({
    type: "stream-data",
    topic,
    payload,
    meta: {
      source: "test",
      validAt,
      seq: 0,
      deliveredAt: validAt,
      vantage: "test",
      quality: 0,
      active: false,
      staleness: 0,
      timelineEpoch: 1,
    },
  });
}

const planning = {
  mode: "test.planning",
  name: "Planning",
  answers: "craft",
  modelled: true,
  inputs: [],
  timeline: null,
  noTimeline: "",
  entry: 1,
};

const roster = (keptAtHome: string[], keptAtHomePrefixes: string[]) => ({
  uplinks: [],
  delayRoles: {
    trueNow: [],
    heldAtHome: [],
    trueNowPrefixes: [],
    addressed: [],
    keptAtHome,
    keptAtHomePrefixes,
  },
});

function Read({ label, topic }: { label: string; topic: string }) {
  const value = stillTrue(useStream<{ tag?: string }>(topic), undefined);
  return <output aria-label={label}>{value ? "live" : "not known"}</output>;
}

function Tiles() {
  const identity = stillTrue(useTelemetry("vessel.identity"), undefined);
  return (
    <>
      <Read label="processors" topic="uplinktest.processors" />
      <Read label="terminal" topic="uplinktest.terminal.cpu1" />
      <Read label="scripts" topic="uplinktest.scripts" />
      <output aria-label="craft">{identity ? "live" : "not known"}</output>
    </>
  );
}

async function mountPlanning(keptAtHome: string[], prefixes: string[]) {
  server.use(
    link.addEventListener("connection", ({ client }) => {
      client.send(JSON.stringify({ type: "hello", bootId: "boot-0" }));
      client.send(frame("system.uplinks", roster(keptAtHome, prefixes)));
      client.send(frame("mode.state", planning));
      client.send(frame("uplinktest.processors", { tag: "cpu1" }));
      client.send(frame("uplinktest.terminal.cpu1", { tag: "cpu1" }));
      client.send(frame("uplinktest.scripts", { tag: "cpu1" }));
      client.send(
        frame("vessel.identity", {
          vesselId: "v1",
          name: "Hopper",
          vesselType: 0,
          situation: 6,
          parentBodyIndex: 1,
          launchUt: 0,
        }),
      );
    }),
  );
  render(
    <SitrepTelemetryProvider enabled host="localhost" port={8090}>
      <ModeLayerProvider>
        <Tiles />
      </ModeLayerProvider>
    </SitrepTelemetryProvider>,
  );
  await waitFor(() => expect(getSitrepTransportStatus()).toBe("connected"));
  await waitFor(() =>
    expect(screen.getByLabelText("craft").textContent).toBe("live"),
  );
  const layer: ModeLayer = {
    mode: "test.planning",
    entry: 1,
    modelled: true,
    frames: [
      JSON.stringify({
        ...orbitFrame,
        meta: { ...orbitFrame.meta, validAt: AT, mode: "test.planning" },
      }),
    ],
  };
  act(() => setModeLayer(layer));
}

it("keeps a Topic and a namespace an Uplink declares kept at home on the live stream while planning answers for the craft", async () => {
  await mountPlanning(["uplinktest.processors"], ["uplinktest.terminal."]);

  await waitFor(() =>
    expect(screen.getByLabelText("craft").textContent).toBe("not known"),
  );
  expect(screen.getByLabelText("processors").textContent).toBe("live");
  expect(screen.getByLabelText("terminal").textContent).toBe("live");
  expect(screen.getByLabelText("scripts").textContent).toBe("not known");
  await act(async () => {});
});

it("reads every craft Topic as not known while planning answers for the craft, when nothing is declared kept at home", async () => {
  await mountPlanning([], []);

  await waitFor(() =>
    expect(screen.getByLabelText("craft").textContent).toBe("not known"),
  );
  expect(screen.getByLabelText("processors").textContent).toBe("not known");
  expect(screen.getByLabelText("terminal").textContent).toBe("not known");
  await act(async () => {});
});
