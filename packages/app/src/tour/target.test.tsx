import { ScreenProvider } from "@ksp-gonogo/core";
import { act, render, screen } from "@ksp-gonogo/test-utils";
import { BannerStack } from "@ksp-gonogo/ui";
import { afterEach, describe, expect, it, vi } from "vitest";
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
import { keptClear, mustWait } from "./target";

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
      <BannerStack>
        <AlarmBanner />
        <span>Awaiting first signal</span>
      </BannerStack>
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

describe("what a tour never covers", () => {
  /** jsdom lays nothing out, so every element is given a size of its own. */
  const laidOut = () =>
    vi
      .spyOn(HTMLElement.prototype, "getBoundingClientRect")
      .mockImplementation(function (this: HTMLElement) {
        return new DOMRect(0, 0, this.textContent?.length, 10);
      });
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("is a fired alarm, and no banner that asks for nothing", () => {
    banner("fired");
    laidOut();
    const alarm = screen.getByRole("alert");
    expect(keptClear()).toEqual([alarm.getBoundingClientRect()]);
  });

  it("is an ABORT, and no other part of the poll", () => {
    poll({ peerId: "a", stationName: "Flight Director", at: 0 });
    laidOut();
    const box = screen.getByLabelText("Flight Director: ABORT");
    expect(keptClear()).toEqual([box.getBoundingClientRect()]);
  });

  it("is nothing in a poll with no ABORT", () => {
    poll(null);
    laidOut();
    expect(keptClear()).toEqual([]);
  });
});
