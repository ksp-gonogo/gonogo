import { memoryStorage } from "@ksp-gonogo/core/test";
import { LocalStorageStore } from "@ksp-gonogo/data";
import { getActiveTelemetryClient } from "@ksp-gonogo/sitrep-client";
import type { ClientMessage } from "@ksp-gonogo/sitrep-sdk";
import { makeMeta, StubTransport } from "@ksp-gonogo/sitrep-sdk/testing";
import { render, waitFor } from "@ksp-gonogo/test-utils";
import { act } from "react";
import { describe, expect, it } from "vitest";
import { ScetAlarmBridge } from "../alarms/ScetAlarmBridge";
import type { Alarm } from "../alarms/types";
import { peerHostService } from "../peer/PeerHostService";
import { SitrepTelemetryProvider } from "../telemetry/SitrepTelemetryProvider";
import { buildGonogoHost } from "../uplinks/host";
import {
  HostingProvider,
  PlainStationFeed,
  useHostingHosts,
} from "./HostingProvider";
import { getRegisteredHostJobs } from "./HostJobs";

const CENTRE_B = "ground:Outpost B";

/** A transport that keeps every message the client sent, not only the commands. */
class RecordingTransport extends StubTransport {
  readonly frames: ClientMessage[] = [];

  override send(message: ClientMessage): void {
    this.frames.push(message);
    super.send(message);
  }

  vantagesSet(): string[] {
    return this.frames.flatMap((m) =>
      m.type === "set-vantage" ? [m.centreId] : [],
    );
  }
}

/**
 * A hosting screen: the hosting piece with its jobs connection, and the screen's
 * own display session beneath it, each on a transport of its own.
 */
async function mountHostingScreen() {
  const jobsTransport = new RecordingTransport();
  const displayTransport = new RecordingTransport();
  render(
    <HostingProvider ownsMesh openTransport={() => jobsTransport}>
      <SitrepTelemetryProvider transport={displayTransport} screenKey="hosting">
        <PlainStationFeed ownsMesh />
      </SitrepTelemetryProvider>
    </HostingProvider>,
  );
  await act(async () => {});
  const jobs = getRegisteredHostJobs();
  const display = getActiveTelemetryClient();
  if (!jobs?.client || !display)
    throw new Error("hosting screen did not mount");
  return {
    jobs,
    jobsClient: jobs.client,
    display,
    jobsTransport,
    displayTransport,
  };
}

describe("the hosting piece's connection", () => {
  it("is a connection of its own, apart from the display session", async () => {
    const { jobsClient, display } = await mountHostingScreen();

    expect(jobsClient).not.toBe(display);
  });

  it("sends no set-vantage when the main screen picks another centre, and stays where the mod put it", async () => {
    const { jobsClient, display, jobsTransport, displayTransport } =
      await mountHostingScreen();

    act(() => display.setVantage(CENTRE_B));

    expect(displayTransport.vantagesSet()).toEqual([CENTRE_B]);
    expect(jobsTransport.vantagesSet()).toEqual([]);
    expect(jobsClient.selectedVantage).toBeUndefined();
  });

  it("names the display session to the jobs as the one plain stations read, following the picker", async () => {
    const { jobs, display } = await mountHostingScreen();
    expect(jobs.plainStationVantage()).toBe("");

    act(() => display.setVantage(CENTRE_B));

    expect(jobs.plainStationVantage()).toBe(CENTRE_B);
    expect(jobs.alarmVantage()).toBe(CENTRE_B);
  });

  it("carries alarm arming and disarming while the picker is elsewhere, armed at the centre the picker chose", async () => {
    const { jobs, display, jobsTransport, displayTransport } =
      await mountHostingScreen();
    act(() => display.setVantage(CENTRE_B));
    const bridge = new ScetAlarmBridge({
      hostJobs: jobs,
      getAlarms: () => [],
      onFired: () => {},
      onForeignFired: () => {},
      onArmRefused: () => {},
      onArmAccepted: () => {},
      onOtherSave: () => {},
      onSaveLearned: () => {},
      acknowledgedIds: new LocalStorageStore<readonly string[]>({
        key: "acknowledged",
        defaults: [],
        storage: memoryStorage(),
      }),
      armedIds: new LocalStorageStore<readonly string[]>({
        key: "armed",
        defaults: [],
        storage: memoryStorage(),
      }),
      onRoster: () => {},
      onRestored: () => {},
      onCancelled: () => {},
      onDeletedInGame: () => {},
      onEditedInGame: () => {},
      nowMs: () => 0,
    });
    const alarm: Alarm = {
      id: "a1",
      name: "Contract",
      trigger: {
        kind: "contract-parameter",
        contractId: "c1",
        parameterTitle: "Land",
        targetState: "Complete",
        sustainSeconds: 0,
      },
      state: "pending",
      createdBy: "main",
      createdAt: 0,
    };

    act(() => {
      bridge.arm(alarm);
      bridge.disarm("a1");
    });

    expect(
      jobsTransport.sentCommands.map((c) => [c.command, c.vantage]),
    ).toEqual([
      ["alarm.scet.arm", CENTRE_B],
      ["alarm.scet.disarm", CENTRE_B],
    ]);
    expect(jobsTransport.sentCommands[0].args).toMatchObject({
      vantage: CENTRE_B,
    });
    expect(displayTransport.sentCommands).toEqual([]);
    bridge.dispose();
    await act(async () => {});
  });
});

describe("the jobs connection when the game restarts under an open page", () => {
  function run(transport: RecordingTransport, bootId: string, epoch: number) {
    transport.emitRaw({
      type: "hello",
      bootId,
      timelineEpoch: epoch,
      contractMajor: 1,
      contractMinor: 0,
    });
  }

  function reading(
    transport: RecordingTransport,
    topic: string,
    payload: unknown,
    timelineEpoch: number,
  ) {
    transport.emitRaw({
      type: "stream-data",
      topic,
      payload,
      meta: makeMeta({ timelineEpoch }),
    });
  }

  it("states the new game's craft on a command, though its timeline number is lower than the old game's", async () => {
    const { jobsTransport } = await mountHostingScreen();
    act(() => {
      run(jobsTransport, "first", 4);
      reading(jobsTransport, "vessel.identity", { vesselId: "aaaa" }, 4);
      reading(jobsTransport, "vessel.identity", null, 5);
      run(jobsTransport, "second", 0);
      reading(jobsTransport, "vessel.identity", { vesselId: "bbbb" }, 4);
    });

    act(() =>
      buildGonogoHost()
        .getActiveTelemetryClient()
        ?.dispatch("vessel.control.stage", {}),
    );

    expect(jobsTransport.sentCommands.map((c) => c.seenVesselId)).toEqual([
      "bbbb",
    ]);
    await act(async () => {});
  });

  it.each([
    "alarm.activeList",
    "alarm.scet.fired",
  ])("hears %s from the new game", async (topic) => {
    const { jobsClient, jobsTransport } = await mountHostingScreen();
    const heard: unknown[] = [];
    const release = jobsClient.subscribe(topic, (payload) =>
      heard.push(payload),
    );

    act(() => {
      run(jobsTransport, "first", 5);
      reading(jobsTransport, topic, "old game", 5);
      run(jobsTransport, "second", 0);
      reading(jobsTransport, topic, "new game", 1);
    });

    expect(heard).toEqual(["old game", "new game"]);
    release();
    await act(async () => {});
  });
});

describe("the callers that mean the host's client", () => {
  it("hand the Uplinks' host handle the jobs connection while the display provider is mounted, not the display session", async () => {
    const { jobsTransport, displayTransport, display } =
      await mountHostingScreen();
    const handle = buildGonogoHost().getActiveTelemetryClient();

    expect(getActiveTelemetryClient()).toBe(display);
    expect(handle).toBeDefined();
    act(() => handle?.dispatch("vessel.control.stage", {}));

    expect(jobsTransport.sentCommands).toHaveLength(1);
    expect(displayTransport.sentCommands).toHaveLength(0);
    await act(async () => {});
  });

  it("send a command through the Uplink host handle from the centre the picker chose", async () => {
    const { display, jobsTransport } = await mountHostingScreen();
    act(() => display.setVantage(CENTRE_B));

    act(() =>
      buildGonogoHost()
        .getActiveTelemetryClient()
        ?.dispatch("vessel.control.stage", {}),
    );
    expect(jobsTransport.sentCommands.map((c) => c.vantage)).toEqual([
      CENTRE_B,
    ]);
    expect(jobsTransport.vantagesSet()).toEqual([]);
    await act(async () => {});
  });

  it("leave a command at home once the mod has refused the centre the picker chose, and from the centre again when it returns", async () => {
    const { display, jobs, jobsTransport, displayTransport } =
      await mountHostingScreen();
    const stage = () =>
      act(() =>
        buildGonogoHost()
          .getActiveTelemetryClient()
          ?.dispatch("vessel.control.stage", {}),
      );
    act(() => display.setVantage(CENTRE_B));
    act(() =>
      displayTransport.emitRaw({
        type: "error",
        code: "unknownVantage",
        message: `'${CENTRE_B}' is not an active command centre`,
      }),
    );

    stage();
    expect(jobs.plainStationVantage()).toBe("");
    expect(jobs.alarmVantage()).toBe("");
    expect(peerHostService.getCommandCentre()).toBeNull();

    act(() =>
      displayTransport.emitRaw({
        type: "stream-data",
        topic: "commandCentre.roster",
        payload: [{ id: CENTRE_B, displayName: "Outpost B", active: true }],
        meta: makeMeta({}),
      }),
    );
    await waitFor(() => expect(jobs.plainStationVantage()).toBe(CENTRE_B));
    expect(peerHostService.getCommandCentre()).toBe(CENTRE_B);
    stage();

    expect(jobsTransport.sentCommands.map((c) => c.vantage)).toEqual([
      "",
      CENTRE_B,
    ]);
    await act(async () => {});
  });

  it("leave a command at home while the picker has chosen no centre", async () => {
    const { jobsTransport } = await mountHostingScreen();

    act(() =>
      buildGonogoHost()
        .getActiveTelemetryClient()
        ?.dispatch("vessel.control.stage", {}),
    );

    expect(jobsTransport.sentCommands.map((c) => c.vantage)).toEqual([""]);
    await act(async () => {});
  });
});

describe("the services a hosting piece builds", () => {
  function Probe({ seen }: { seen: { alarm?: unknown; notes?: unknown } }) {
    const hosts = useHostingHosts();
    seen.alarm = hosts?.alarmHost;
    seen.notes = hosts?.notesHost;
    return null;
  }

  it("include the alarm list and the notes on a host, and neither on a joined screen", async () => {
    const hostSeen: { alarm?: unknown; notes?: unknown } = {};
    const joinedSeen: { alarm?: unknown; notes?: unknown } = {};
    render(
      <>
        <HostingProvider ownsMesh openTransport={() => new StubTransport()}>
          <Probe seen={hostSeen} />
        </HostingProvider>
        <HostingProvider ownsMesh={false}>
          <Probe seen={joinedSeen} />
        </HostingProvider>
      </>,
    );
    await act(async () => {});
    expect(hostSeen.alarm).toBeTruthy();
    expect(hostSeen.notes).toBeTruthy();
    expect(joinedSeen.alarm).toBeNull();
    expect(joinedSeen.notes).toBeNull();
  });
});
