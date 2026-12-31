import { clearRegistry, useTelemetry } from "@ksp-gonogo/core";
import { act, render, screen, waitFor } from "@ksp-gonogo/test-utils";
import { ws } from "msw";
import { setupServer } from "msw/node";
import { afterAll, afterEach, beforeAll, expect, it, vi } from "vitest";
import { SitrepTelemetryProvider } from "../telemetry/SitrepTelemetryProvider";
import {
  getSitrepTransportStatus,
  resetSitrepRuntimeForTests,
} from "../telemetry/sitrepRuntime";
import {
  REVERT_TO_LAUNCH_FLYING,
  REVERT_TO_LAUNCH_LOADED,
  REVERT_TO_LAUNCH_LOADING,
} from "./fixtures/revertToLaunch";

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

function shown<T>(
  reading: { state: string; grade?: string; value?: T },
  pick: (value: T) => string,
) {
  if (reading.state === "observed" && reading.value !== undefined) {
    return pick(reading.value);
  }
  if (reading.state === "held" && reading.value !== undefined) {
    return `${pick(reading.value)} held:${reading.grade}`;
  }
  return reading.state;
}

function Probe() {
  const scene = useTelemetry("spaceCenter.scene");
  const vessel = useTelemetry("ksp.activeVessel");
  const flight = useTelemetry("vessel.flight");
  return (
    <div>
      <span>scene: {shown(scene, (v) => String(v.scene))}</span>
      <span>vessel: {shown(vessel, (v) => String(v.name))}</span>
      <span>
        altitude:{" "}
        {shown(flight, (v) => String(Math.round(Number(v.altitudeAsl))))}
      </span>
    </div>
  );
}

async function advance(ms: number) {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(ms);
  });
}

it("keeps the flight on screen, marked LOADING, through a revert to launch", async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  let socket: { send: (data: string) => void } | undefined;
  server.use(
    link.addEventListener("connection", ({ client }) => {
      socket = client;
    }),
  );
  render(
    <SitrepTelemetryProvider enabled host="localhost" port={8090}>
      <Probe />
    </SitrepTelemetryProvider>,
  );
  await waitFor(() => expect(getSitrepTransportStatus()).toBe("connected"));
  const send = async (frames: typeof REVERT_TO_LAUNCH_FLYING) => {
    await act(async () => {
      for (const frame of frames) socket?.send(JSON.stringify(frame));
    });
  };

  await send(REVERT_TO_LAUNCH_FLYING);
  await advance(100);
  expect(screen.getByText("scene: Flight")).toBeTruthy();
  expect(screen.getByText("altitude: 2950")).toBeTruthy();

  await send(REVERT_TO_LAUNCH_LOADING);
  await advance(1500);
  expect(screen.getByText("scene: Flight held:loading")).toBeTruthy();
  expect(screen.getByText("vessel: Kerbal X held:loading")).toBeTruthy();
  expect(screen.getByText("altitude: 2950 held:loading")).toBeTruthy();

  await send(REVERT_TO_LAUNCH_LOADED);
  await advance(100);
  expect(screen.getByText("vessel: Kerbal X")).toBeTruthy();
  expect(screen.getByText("altitude: 96")).toBeTruthy();
});
