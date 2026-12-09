import { clearRegistry, isAwaitingFirstSignal } from "@ksp-gonogo/core";
import { type ModeLayer, setModeLayer } from "@ksp-gonogo/sitrep-client";
import { stillTrue } from "@ksp-gonogo/sitrep-sdk";
import {
  resetModeViewForTests,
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
 * reads as not known. The link to the craft is not modelled, and stays the
 * live game's.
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
  mode: "planning",
  name: "Planning",
  answers: "craft",
  modelled: true,
  inputs: [],
  timeline: null,
  noTimeline: "",
  entry: 1,
};

function Tiles() {
  const identity = stillTrue(useTelemetry("vessel.identity"), undefined);
  const link = useTelemetry("comms.link");
  return (
    <>
      <output aria-label="craft">{identity ? "live" : "not known"}</output>
      <output aria-label="link">{link.state}</output>
      <output aria-label="awaiting">
        {String(isAwaitingFirstSignal(link))}
      </output>
    </>
  );
}

it("reads the live link while planning answers for the craft and holds none of its own", async () => {
  server.use(
    link.addEventListener("connection", ({ client }) => {
      client.send(JSON.stringify({ type: "hello", bootId: "boot-0" }));
      client.send(frame("mode.state", planning));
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
      client.send(frame("comms.link", { connected: true }));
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
    mode: "planning",
    entry: 1,
    modelled: true,
    frames: [
      JSON.stringify({
        ...orbitFrame,
        meta: { ...orbitFrame.meta, validAt: AT, mode: "planning" },
      }),
    ],
  };
  act(() => setModeLayer(layer));

  await waitFor(() =>
    expect(screen.getByLabelText("craft").textContent).toBe("not known"),
  );
  expect(screen.getByLabelText("link").textContent).toBe("observed");
  expect(screen.getByLabelText("awaiting").textContent).toBe("false");
  await act(async () => {});
});
