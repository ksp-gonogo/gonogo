import {
  TelemetryClient,
  TelemetryProvider,
  TimelineStore,
  ViewClock,
} from "@ksp-gonogo/sitrep-client";
import { makeMeta, StubTransport } from "@ksp-gonogo/sitrep-sdk/testing";
import { act, render, screen, waitFor } from "@ksp-gonogo/test-utils";
import { expect, it } from "vitest";
import { MissionBanner } from "../components/MissionBanner";

const identity = {
  vesselId: "aaaaaaaa-0000-0000-0000-000000000000",
  name: "LFV-1b",
  vesselType: 0,
  situation: 2,
  parentBodyIndex: 1,
  launchUt: null,
};

it("names the craft from the reading a revert sends while the game is still loading", async () => {
  const transport = new StubTransport();
  const client = new TelemetryClient(transport);
  const store = new TimelineStore(new ViewClock());
  render(
    <TelemetryProvider client={client} store={store}>
      <MissionBanner />
    </TelemetryProvider>,
  );
  const gameState = (state: "loading" | "ready", timelineEpoch: number) =>
    transport.emitRaw({
      type: "game-state",
      state,
      scene: "FLIGHT",
      bootId: "boot",
      timelineEpoch,
    });

  act(() => {
    gameState("ready", 0);
    transport.emit("vessel.identity", identity, {
      validAt: 1300,
      deliveredAt: 1300,
    });
  });
  await screen.findByText("LFV-1b");

  act(() => {
    gameState("loading", 0);
    transport.emitRaw({
      type: "event",
      topic: "vessel.identity",
      name: "timeline-reset",
      keptThroughUt: 1000,
      meta: makeMeta({ validAt: 1000, timelineEpoch: 1 }),
    });
  });
  await waitFor(() => expect(screen.queryByText("LFV-1b")).toBeNull());

  act(() => {
    transport.emit("vessel.identity", identity, {
      validAt: 1000,
      deliveredAt: 1000,
      timelineEpoch: 1,
    });
  });
  await screen.findByText("LFV-1b");
  await act(async () => {});
});
