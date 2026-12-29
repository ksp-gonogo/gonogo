import { ScreenProvider } from "@ksp-gonogo/core";
import { act, render, screen } from "@ksp-gonogo/test-utils";
import { describe, expect, it } from "vitest";
import { AlarmBanner } from "../alarms/AlarmBanner";
import { AlarmHostProvider } from "../alarms/AlarmHostContext";
import { AlarmHostService } from "../alarms/AlarmHostService";
import type { Alarm } from "../alarms/types";
import { GoNoGoHostProvider } from "../goNoGo/GoNoGoHostContext";
import {
  GoNoGoHostService,
  type GoNoGoSnapshot,
} from "../goNoGo/GoNoGoHostService";
import { MainPollHeader } from "../goNoGo/MainPollHeader";
import { asHostService } from "../test/peerFakes";
import { setupStreamFixture } from "../test/setupStreamFixture";
import { mustWait } from "./target";

const quiet = () => () => {};

function banner(state: Alarm["state"]) {
  const service = new AlarmHostService(null);
  service.subscribe = quiet;
  service.snapshot = () => ({
    alarms: [
      {
        id: "a1",
        name: "Node burn",
        trigger: { kind: "time", ut: 4000, leadSeconds: 10 },
        state,
        createdBy: "main",
        createdAt: 0,
      },
    ],
    ut: 4000,
    warp: { index: 0, rate: 1, mode: "UNKNOWN" },
    unscheduledWarp: null,
    warpTo: null,
    warpSafetyMarginSeconds: 10,
  });
  render(
    <AlarmHostProvider service={service}>
      <AlarmBanner />
    </AlarmHostProvider>,
  );
}

function poll(abort: GoNoGoSnapshot["abort"]) {
  const service = new GoNoGoHostService(
    asHostService({
      onPeerConnect: quiet,
      onPeerDisconnect: quiet,
      onStationInfo: quiet,
      onGonogoVote: quiet,
      onGonogoAbort: quiet,
      broadcast: () => {},
      sendToPeer: () => {},
    }),
  );
  const snapshot: GoNoGoSnapshot = {
    ...service.getSnapshot(),
    stations: [{ peerId: "a", name: "Flight Director", status: "go" }],
    launched: true,
    abort,
  };
  service.getSnapshot = () => snapshot;
  const fixture = setupStreamFixture({ suspendFrames: true });
  render(
    <ScreenProvider value="main">
      <GoNoGoHostProvider service={service}>
        <fixture.Provider>
          <MainPollHeader />
        </fixture.Provider>
      </GoNoGoHostProvider>
    </ScreenProvider>,
  );
  act(() => fixture.emit("spaceCenter.scene", { scene: "Flight" }));
  service.dispose();
}

describe("what a tour waits for", () => {
  it("is a fired alarm", () => {
    banner("fired");
    expect(screen.getByText("Node burn")).toBeInTheDocument();
    expect(mustWait()).toBe(true);
  });

  it("is an ABORT", () => {
    poll({ peerId: "a", stationName: "Flight Director", at: 0 });
    expect(screen.getByLabelText("Flight Director: ABORT")).toBeInTheDocument();
    expect(mustWait()).toBe(true);
  });

  it("is not a poll with no ABORT", () => {
    poll(null);
    expect(screen.getByLabelText(/^Flight Director/)).toBeInTheDocument();
    expect(mustWait()).toBe(false);
  });
});
