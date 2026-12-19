import {
  type FlightPlan,
  readFlightPlanSet,
  resetPlanStoreCache,
  savePlan,
  savePredictedPlan,
} from "@ksp-gonogo/components";
import {
  getPlanningShared,
  type PlanningShared,
  resetPlanningRun,
  setPathSource,
  setPlanningPublishSpacingForTests,
  setPlanningSteps,
  setPredictionClient,
  usePlanningActive,
  usePlanningFeasibility,
} from "@ksp-gonogo/core";
import type { PredictionClient } from "@ksp-gonogo/prediction";
import { keplerSource } from "@ksp-gonogo/prediction/testing";
import { setModeLayer } from "@ksp-gonogo/sitrep-client";
import { readingSource, stillTrue, value } from "@ksp-gonogo/sitrep-sdk";
import {
  enterScreenMode,
  exitScreenMode,
  resetModeViewForTests,
  useTelemetry,
} from "@ksp-gonogo/sitrep-sdk/spine";
import {
  act,
  render,
  screen,
  setupStreamFixture,
  waitFor,
} from "@ksp-gonogo/sitrep-sdk/testing";
import { useEffect } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import editor from "../../../core/src/planning/__fixtures__/editor-scripted-launch.json";
import { publishFlightPlans } from "../flightPlans/link";
import { followHostPlanning, PlanningHost } from "../hosting/planningShare";
import { ModeHost } from "../modes/ModeHost";
import { ModeLayerProvider } from "../modes/ModeLayerProvider";
import { type ConnStatus, PeerClientService } from "../peer/PeerClientService";
import { PeerHostService } from "../peer/PeerHostService";
import type { PeerMessage } from "../peer/protocol";
import type { StationLink } from "../peer/stationLink";
import { PlanningPredictionFeeder } from "../telemetry/PlanningPredictionFeeder";
import { inThread } from "../test/inThreadPrediction";

/* The game time in the vehicle editor when the craft was read. */
const PAD_UT = 50_000;

/* The main run and the eight drawn runs of a prediction flown with one batch. */
const RUNS = 9;

const STEPS = [
  {
    id: "up",
    kind: "launch",
    inputs: { heading: value("°", 180), clearAltitude: value("m", 5_000) },
  },
];

const EAST = [
  { ...STEPS[0], inputs: { ...STEPS[0].inputs, heading: value("°", 90) } },
];

/** The dashboard's mode as the mod states it with the whole dashboard planning. */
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

/** What a tile shows of planning, the craft and the plan's steps. */
function Tile() {
  const reading = useTelemetry("vessel.flight");
  const flight = stillTrue(reading, undefined);
  const craft = stillTrue(useTelemetry("vessel.identity"), undefined);
  const feasibility = usePlanningFeasibility();
  const on = usePlanningActive();
  return (
    <>
      <output aria-label="planning">{on ? "on" : "off"}</output>
      <output aria-label="craft">{craft?.name ?? "not known"}</output>
      <output aria-label="altitude">
        {flight ? Math.round(Number(flight.altitudeAsl)) : "none"}
      </output>
      <output aria-label="from">
        {readingSource(reading)?.mode ?? "live"}
      </output>
      <output aria-label="steps">
        {[...(feasibility?.values() ?? [])]
          .map((f) => `${f.stepId}:${f.met}/${f.of}`)
          .join(" ")}
      </output>
    </>
  );
}

/* The most times the plan's figures change in one prediction: once for each batch of drawn runs, and once for the run that settles it. */
const FIGURE_SAVES_A_PREDICTION = 4;

/** Keeps the first stored plan's figures with what the prediction measured, as the Flight Plan does on the main screen. */
function Figures() {
  const feasibility = usePlanningFeasibility();
  useEffect(() => {
    const plan = readFlightPlanSet().plans[0];
    if (!plan || !feasibility) return;
    const measured = [...feasibility.values()]
      .map((f) => f.met)
      .reduce((a, b) => a + b, 0);
    if (measured === plan.reserve) return;
    savePredictedPlan({ ...plan, reserve: measured });
  }, [feasibility]);
  return null;
}

/** A prediction client that flies in this thread and counts the predictions it is asked to fly. */
function counted() {
  const client = inThread();
  const flights = { count: 0 };
  const predict = ((request: Parameters<PredictionClient["predict"]>[0]) => {
    flights.count += 1;
    return client.predict(request);
  }) as PredictionClient["predict"];
  return { client: { ...client, predict }, flights };
}

/** The main screen's peer host and a station's peer client, joined by a stand-in for the data channel. */
function joinedUp() {
  const host = new PeerHostService();
  const station = new PeerClientService();
  /* How many of each kind of message the station has been sent. */
  const told = new Map<string, number>();
  const connection: StationLink = {
    peer: "station-a",
    open: true,
    close: () => {},
    on: () => undefined,
    send: (message: PeerMessage) => {
      told.set(message.type, (told.get(message.type) ?? 0) + 1);
      // biome-ignore lint/complexity/useLiteralKeys: the station's intake is private, and a string key is how a test reaches it
      station["handleMessage"](message);
    },
  };
  // biome-ignore lint/complexity/useLiteralKeys: the host's connections are private, and a string key is how a test reaches them
  host["connections"].add(connection);
  // biome-ignore lint/complexity/useLiteralKeys: the station's link is private, and a string key is how a test reaches it
  station["conn"] = {
    peer: "host-peer",
    open: true,
    close: () => {},
    on: () => undefined,
    /* Through JSON, as a data channel carries what a station sends. */
    send: (message: PeerMessage) =>
      // biome-ignore lint/complexity/useLiteralKeys: the host's intake is private, and a string key is how a test reaches it
      host["handleIncoming"](JSON.parse(JSON.stringify(message)), connection),
  } satisfies StationLink;
  return { host, station, told };
}

/**
 * Puts the game in the vehicle editor through `fixture`, the whole dashboard
 * planning when `dashboard` says so, waits for planning to be on, then gives
 * it the fixture's craft. The mod gives a new subscriber the editor's craft at
 * once, which the stream fixture does not, so the craft is sent once the
 * prediction is flown.
 */
async function enterEditor(
  fixture: ReturnType<typeof setupStreamFixture>,
  { dashboard }: { dashboard: boolean },
) {
  let tick = PAD_UT;
  const say = (topic: string, payload: unknown) =>
    fixture.emit(topic, payload, { validAt: tick++ });
  await act(async () => {
    say("spaceCenter.scene", { scene: "Editor" });
    if (dashboard) say("mode.state", planning);
  });
  await waitFor(() =>
    expect(screen.getByLabelText("planning").textContent).toBe("on"),
  );
  await act(async () => {
    say("trackingStation.bodies", {
      bodies: [
        {
          name: "Kerbin",
          index: 1,
          radius: editor.body.radius,
          gravParameter: editor.body.mu,
          rotationPeriod: editor.body.rotationPeriod,
        },
      ],
    });
    say("editor.craft", editor.craft);
    say("editor.parts", editor.parts);
    say("editor.launch", editor.launch);
    say("editor.physics", editor.physics);
  });
}

const readyRuns = (share: PlanningShared | undefined) => {
  const run = share?.state.run;
  return run?.status === "ready" && "prediction" in run
    ? run.prediction.runs.length
    : 0;
};

const firstHeading = (share: PlanningShared | undefined) =>
  share?.state.steps?.[0]?.inputs.heading;

beforeEach(() => {
  setModeLayer(undefined);
  resetModeViewForTests();
  exitScreenMode();
  resetPlanningRun();
  setPlanningPublishSpacingForTests(undefined);
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("the main screen flies the plan's prediction for every seat", () => {
  it("flies it once, a station holds the main screen's run, and a station's edit flies it once more", async () => {
    const fixture = setupStreamFixture({ pinnedUt: PAD_UT + 60 });
    const { host, station } = joinedUp();
    const { client, flights } = counted();
    setPathSource(keplerSource);
    setPlanningSteps(STEPS);
    const view = render(
      <fixture.Provider>
        <ModeHost relay={host} />
        <PlanningHost host={host} />
        <ModeLayerProvider>
          <Tile />
        </ModeLayerProvider>
      </fixture.Provider>,
    );
    /* This browser has no workers, so the main screen is given a client that flies in this thread. */
    act(() => setPredictionClient(client));
    await enterEditor(fixture, { dashboard: true });
    await waitFor(
      () => expect(screen.getByLabelText("steps").textContent).toBe("up:8/8"),
      { timeout: 30_000 },
    );
    await act(async () => {
      await client.idle();
    });
    await waitFor(
      () => {
        expect(readyRuns(station.getPlanningShare())).toBe(RUNS);
        expect(station.getPlanningShare()?.state.landing).toEqual(
          getPlanningShared().state.landing,
        );
      },
      { timeout: 15_000 },
    );
    expect(flights.count).toBe(1);
    const held = station.getPlanningShare();
    expect(held?.state.predicts).toBe(true);
    /* A station holds the source's output too, so it has it the moment it plans by itself. */
    expect(held?.output?.endUt).toBe(getPlanningShared().output?.endUt);

    /* A station turns the launch east: the main screen flies the plan again, once, and the station is sent the run for it. */
    act(() =>
      station.sendPlanningInput({ kind: "steps", steps: EAST, firstStep: 1 }),
    );
    await waitFor(() => expect(flights.count).toBe(2));
    await act(async () => {
      await client.idle();
    });
    await waitFor(
      () => {
        expect(firstHeading(station.getPlanningShare())).toEqual(
          value("°", 90),
        );
        expect(readyRuns(station.getPlanningShare())).toBe(RUNS);
      },
      { timeout: 15_000 },
    );
    expect(flights.count).toBe(2);

    view.unmount();
    host.stop();
    await act(async () => {});
  }, 90_000);
  it("sends a station the settled run and the re-run while it tells it of the plan's figures, each time they change", async () => {
    resetPlanStoreCache();
    const fixture = setupStreamFixture({ pinnedUt: PAD_UT + 60 });
    const { host, station, told } = joinedUp();
    const unpublish = publishFlightPlans(host);
    const plan: FlightPlan = { id: "p1", name: "Orbit", reserve: 0, steps: [] };
    savePlan(plan);
    const { client, flights } = counted();
    setPathSource(keplerSource);
    setPlanningSteps(STEPS);
    const view = render(
      <fixture.Provider>
        <ModeHost relay={host} />
        <PlanningHost host={host} />
        <ModeLayerProvider>
          <Tile />
          <Figures />
        </ModeLayerProvider>
      </fixture.Provider>,
    );
    act(() => setPredictionClient(client));
    await enterEditor(fixture, { dashboard: true });
    await act(async () => {
      await client.idle();
    });
    await waitFor(
      () => expect(readyRuns(station.getPlanningShare())).toBe(RUNS),
      { timeout: 15_000 },
    );
    const settled = told.get("flight-plans") ?? 0;

    act(() =>
      station.sendPlanningInput({ kind: "steps", steps: EAST, firstStep: 1 }),
    );
    await waitFor(() => expect(flights.count).toBe(2));
    await act(async () => {
      await client.idle();
    });
    await waitFor(
      () => {
        const held = station.getPlanningShare();
        expect(firstHeading(held)).toEqual(value("°", 90));
        expect(readyRuns(held)).toBe(RUNS);
        expect(held?.output?.frames?.length).toBe(
          getPlanningShared().output?.frames?.length,
        );
      },
      { timeout: 30_000 },
    );
    const sent = told.get("flight-plans") ?? 0;
    console.info(
      `[planning-share] flight-plans sent to a station: ${settled} for the first prediction, ${sent} with the re-run`,
    );
    /* Each prediction changes the plan's figures a few times as its runs come in, never once per step of its progress. */
    expect(sent).toBeLessThanOrEqual(2 * FIGURE_SAVES_A_PREDICTION);

    unpublish();
    view.unmount();
    host.stop();
    await act(async () => {});
  }, 90_000);
});

describe("the main screen counts what it sends of the planning run", () => {
  const settled = (host: PeerHostService) =>
    // biome-ignore lint/complexity/useLiteralKeys: the host's queue of shares is private, and a string key is how a test reaches it
    host["shareQueue"];
  const counted = (host: PeerHostService) =>
    // biome-ignore lint/complexity/useLiteralKeys: the host's counter is private, and a string key is how a test reaches it
    host["shareMeter"].flush();

  it("counts no send for a run that has not changed", async () => {
    resetPlanningRun();
    const { host } = joinedUp();
    host.setPlanningShare(getPlanningShared());
    await settled(host);
    expect(counted(host).sends).toBe(1);

    for (let i = 0; i < 20; i++) {
      host.setPlanningShare({ ...getPlanningShared() });
      await settled(host);
    }
    expect(counted(host)).toEqual({ sends: 0, bytes: 0, kinds: [] });
  });

  it("names the fields of a change, and a whole run a station asks for", async () => {
    resetPlanningRun();
    const { host, station } = joinedUp();
    host.setPlanningShare(getPlanningShared());
    await settled(host);
    counted(host);

    host.setPlanningShare({ ...getPlanningShared(), pilotEvents: [] });
    await settled(host);
    // biome-ignore lint/complexity/useLiteralKeys: the station's link is private, and a string key is how a test reaches it
    station["conn"]?.send({ type: "planning-share-ask" });
    await settled(host);
    const { kinds, bytes } = counted(host);
    expect(kinds.map((k) => [k.via, k.why, k.fields, k.sends])).toEqual(
      expect.arrayContaining([
        ["sendLatestShare", undefined, "pilotEvents", 1],
        ["sendHeldShare", "asked", "whole", 1],
      ]),
    );
    expect(kinds).toHaveLength(2);
    expect(bytes).toBeGreaterThan(0);
  });

  it("sends the next share after one that cannot be written out", async () => {
    resetPlanningRun();
    const { host, station } = joinedUp();
    host.setPlanningShare(getPlanningShared());
    await settled(host);

    /* A value JSON cannot write stands for a share too large to write out. */
    const unwritable = [{ t: 0, kind: "note", text: 1n }] as never;
    host.setPlanningShare({ ...getPlanningShared(), pilotEvents: unwritable });
    await expect(settled(host)).resolves.toBeUndefined();

    const events = [{ t: 1, kind: "note", text: "after" }] as never;
    host.setPlanningShare({ ...getPlanningShared(), pilotEvents: events });
    await settled(host);
    await waitFor(() =>
      expect(station.getPlanningShare()?.pilotEvents).toEqual(events),
    );
  });
});

describe("a station plans through the main screen", () => {
  /** A station's link to a main screen that holds `share`, which keeps what the station sends it. */
  function linkHolding(share: PlanningShared) {
    const sent: unknown[] = [];
    return {
      sent,
      link: {
        sendPlanningInput: (input: unknown) => sent.push(input),
        getPlanningShare: () => share,
        onPlanningShare: () => () => {},
        onConnectionStatus: (_cb: (s: ConnStatus) => void) => () => {},
      },
    };
  }

  /** The run the main screen flies while a station plans by itself, as that station holds it. */
  async function flownForAStation(): Promise<PlanningShared> {
    const fixture = setupStreamFixture({ pinnedUt: PAD_UT + 60 });
    const { host, station } = joinedUp();
    const { client } = counted();
    setPathSource(keplerSource);
    setPlanningSteps(STEPS);
    const view = render(
      <fixture.Provider>
        <ModeHost relay={host} />
        <PlanningHost host={host} />
        <output aria-label="planning">on</output>
      </fixture.Provider>,
    );
    act(() => {
      setPredictionClient(client);
      station.setPlanning("Station A");
    });
    await enterEditor(fixture, { dashboard: false });
    await waitFor(
      () => {
        expect(readyRuns(station.getPlanningShare())).toBe(RUNS);
        expect(station.getPlanningShare()?.output?.endUt).toBeGreaterThan(
          PAD_UT,
        );
        /* The frames follow the rest of the output, and the tiles read the run from them. */
        expect(station.getPlanningShare()?.output?.frames?.length).toBe(
          getPlanningShared().output?.frames?.length,
        );
      },
      { timeout: 30_000 },
    );
    const share = station.getPlanningShare() as PlanningShared;
    view.unmount();
    host.stop();
    await act(async () => {});
    setPredictionClient(undefined);
    setModeLayer(undefined);
    resetModeViewForTests();
    resetPlanningRun();
    return share;
  }

  it("starts no simulation, shows the main screen's run, and sends an edit to the main screen once", async () => {
    const share = await flownForAStation();
    /* The main screen's page is gone, so its stand-in label goes with it. */
    document.body.innerHTML = "";

    const workers = { count: 0 };
    vi.stubGlobal(
      "Worker",
      class {
        constructor() {
          workers.count += 1;
        }
        postMessage() {}
        terminate() {}
        addEventListener() {}
        removeEventListener() {}
      },
    );
    const { client, flights } = counted();
    setPredictionClient(client);
    const { link, sent } = linkHolding(share);
    const unfollow = followHostPlanning(link);
    const fixture = setupStreamFixture({ pinnedUt: PAD_UT + 60 });
    const watched = vi.spyOn(fixture.client, "subscribeFrames");
    render(
      <fixture.Provider>
        <ModeHost ownOnly />
        <PlanningPredictionFeeder />
        <ModeLayerProvider>
          <Tile />
        </ModeLayerProvider>
      </fixture.Provider>,
    );
    /* The station plans by itself while the dashboard stays live. */
    act(() =>
      enterScreenMode({
        mode: "planning",
        name: "Planning",
        answers: "craft",
        modelled: true,
      }),
    );
    await enterEditor(fixture, { dashboard: false });

    /* The station shows the craft on the pad from the main screen's run. */
    await waitFor(() =>
      expect(screen.getByLabelText("craft").textContent).toBe(
        "Splashdown Splash",
      ),
    );
    expect(screen.getByLabelText("from").textContent).toBe("planning");
    expect(Number(screen.getByLabelText("altitude").textContent)).toBeLessThan(
      200,
    );
    expect(screen.getByLabelText("steps").textContent).toBe("up:8/8");

    /* Nothing of the prediction ran on the station. */
    expect(flights.count).toBe(0);
    expect(workers.count).toBe(0);
    /* The craft's physics is read only by the runner that flies the prediction. */
    expect(
      watched.mock.calls.filter(([topic]) => topic === "editor.physics"),
    ).toEqual([]);

    /* A change made on the station is sent to the main screen once, and not made here. */
    act(() => setPlanningSteps(EAST));
    act(() => setPlanningSteps(EAST));
    expect(sent).toEqual([{ kind: "steps", steps: EAST, firstStep: 1 }]);
    expect(firstHeading(getPlanningShared())).toEqual(value("°", 180));
    expect(flights.count).toBe(0);

    act(() => {
      unfollow();
      exitScreenMode();
    });
    await act(async () => {});
  }, 90_000);
});

describe("a station is sent the main screen's finished prediction, not the work", () => {
  /** A station joining `host` now, as one approved after the prediction was flown, with what the host sends it of planning counted in bytes. */
  function joinLate(host: PeerHostService) {
    const station = new PeerClientService();
    const received = { bytes: 0 };
    const connection: StationLink = {
      peer: "station-b",
      open: true,
      close: () => {},
      on: () => undefined,
      send: (message: PeerMessage) => {
        if (message.type.startsWith("planning-share"))
          received.bytes +=
            "gz" in message && message.gz instanceof Uint8Array
              ? message.gz.byteLength
              : JSON.stringify(message).length;
        // biome-ignore lint/complexity/useLiteralKeys: the station's intake is private, and a string key is how a test reaches it
        station["handleMessage"](message);
      },
    };
    // biome-ignore lint/complexity/useLiteralKeys: the station's link is private, and a string key is how a test reaches it
    station["conn"] = {
      peer: "host-peer",
      open: true,
      close: () => {},
      on: () => undefined,
      send: (message: PeerMessage) =>
        // biome-ignore lint/complexity/useLiteralKeys: the host's intake is private, and a string key is how a test reaches it
        host["handleIncoming"](JSON.parse(JSON.stringify(message)), connection),
    } satisfies StationLink;
    // biome-ignore lint/complexity/useLiteralKeys: approval is private, and a string key is how a test reaches it
    host["waiting"].add(connection);
    // biome-ignore lint/complexity/useLiteralKeys: approval is private, and a string key is how a test reaches it
    host["admit"](connection);
    return { station, received };
  }

  /**
   * The main screen planning by itself in the vehicle editor, with a station
   * joined. With `held`, every prediction the main screen asks for keeps
   * flying until `release` is called, its runs forming in the meantime. With
   * `dashboard`, the whole dashboard plans there, as the mod states it.
   */
  async function planningOnTheMainScreen({
    held,
    dashboard = false,
  }: {
    held: boolean;
    dashboard?: boolean;
  }) {
    const fixture = setupStreamFixture({ pinnedUt: PAD_UT + 60 });
    const { host, station } = joinedUp();
    const { client: flier } = counted();
    let release = () => {};
    const released = new Promise<void>((r) => {
      release = r;
    });
    const client = held
      ? {
          ...flier,
          /* The main run is handed on at once, and every batch of runs after it once released. */
          predict: ((request: Parameters<PredictionClient["predict"]>[0]) => {
            const { onPartial } = request;
            let first = true;
            return flier
              .predict({
                ...request,
                onPartial:
                  onPartial &&
                  ((partial: never) => {
                    if (first) {
                      first = false;
                      onPartial(partial);
                    } else void released.then(() => onPartial(partial));
                  }),
              } as never)
              .then(async (p) => {
                await released;
                return p;
              });
          }) as PredictionClient["predict"],
        }
      : flier;
    setPathSource(keplerSource);
    setPlanningSteps(STEPS);
    const view = render(
      <fixture.Provider>
        <ModeHost relay={host} />
        <PlanningHost host={host} />
        <ModeLayerProvider>
          <Tile />
        </ModeLayerProvider>
      </fixture.Provider>,
    );
    act(() => {
      setPredictionClient(client);
      if (!dashboard)
        enterScreenMode({
          mode: "planning",
          name: "Planning",
          answers: "craft",
          modelled: true,
        });
    });
    await enterEditor(fixture, { dashboard });
    const done = async () => {
      release();
      view.unmount();
      host.stop();
      await act(async () => {});
    };
    return { host, station, client: flier, release, done };
  }

  /** The main screen planning by itself with the prediction flown and finished, and a station joined before it was. */
  async function finishedOnTheMainScreen({ dashboard = false } = {}) {
    const { host, station, client, done } = await planningOnTheMainScreen({
      held: false,
      dashboard,
    });
    await act(async () => {
      await client.idle();
    });
    await waitFor(
      () => {
        expect(readyRuns(getPlanningShared())).toBe(RUNS);
        expect(getPlanningShared().output?.forming).toBeUndefined();
        expect(station.getPlanningShare()?.state.run.status).toBe("ready");
      },
      { timeout: 30_000 },
    );
    /* Until the main screen has sent all it had to of planning, and the second its pacing counts back over has passed. */
    await act(async () => {
      for (;;) {
        // biome-ignore lint/complexity/useLiteralKeys: the host's queue of shares is private, and a string key is how a test reaches it
        const queued: Promise<void> = host["shareQueue"];
        await queued;
        // biome-ignore lint/complexity/useLiteralKeys: as above
        if (host["shareQueue"] === queued) break;
      }
      await new Promise((r) => setTimeout(r, 1_200));
    });
    return { host, station, done };
  }

  it("holds the prediction as it forms, as the main screen shows it", async () => {
    const { station, done } = await planningOnTheMainScreen({ held: true });
    await waitFor(
      () => {
        const shown = getPlanningShared().output;
        expect(shown?.forming).toBeDefined();
        const held = station.getPlanningShare()?.output;
        expect(held?.forming).toBeDefined();
        expect(held?.endUt).toBe(shown?.endUt);
        expect(held?.runs?.length).toBe(shown?.runs?.length);
      },
      { timeout: 30_000 },
    );
    await done();
  }, 90_000);

  it("holds it within a second of joining, the Timeline's range and the drawn runs first", async () => {
    const { host, done } = await finishedOnTheMainScreen();
    const shown = getPlanningShared().output;

    const joinedAt = performance.now();
    const { station: late, received } = joinLate(host);
    await waitFor(
      () => {
        const output = late.getPlanningShare()?.output;
        expect(output?.endUt).toBe(shown?.endUt);
        expect(output?.runs?.length).toBe(shown?.runs?.length);
        expect(readyRuns(late.getPlanningShare())).toBe(RUNS);
      },
      { timeout: 1_000, interval: 10 },
    );
    expect(performance.now() - joinedAt).toBeLessThan(1_000);

    /* The stamped values follow, and the station then holds what the main screen shows. */
    await waitFor(
      () =>
        expect(late.getPlanningShare()?.output?.frames?.length).toBe(
          shown?.frames?.length,
        ),
      { timeout: 10_000 },
    );
    expect(late.getPlanningShare()?.output?.forming).toBeUndefined();
    console.info(
      `[planning-share] bytes a joining station receives for one finished prediction: ${received.bytes}`,
    );
    await done();
  }, 90_000);

  it("shows the main screen's prediction soon after a station's first press, the whole dashboard planning there", async () => {
    const { host, done } = await finishedOnTheMainScreen({ dashboard: true });
    const shown = getPlanningShared().output;
    const { station: late, received } = joinLate(host);
    await act(async () => {
      await new Promise((r) => setTimeout(r, 1_500));
    });
    const before = received.bytes;

    const pressedAt = performance.now();
    act(() => late.setPlanning("Station B"));
    await waitFor(
      () => {
        const output = late.getPlanningShare()?.output;
        expect(output?.endUt).toBe(shown?.endUt);
        expect(output?.runs?.length).toBe(shown?.runs?.length);
      },
      { timeout: 30_000 },
    );
    const took = performance.now() - pressedAt;
    console.info(
      `[planning-share] first press: shown after ${Math.round(took)} ms, ${received.bytes - before} bytes after the press, ${before} before it`,
    );
    expect(took).toBeLessThan(1_000);
    await done();
  }, 90_000);

  it("is held by a station before it presses Plan, so pressing Plan sends none of it again", async () => {
    const { station, done } = await finishedOnTheMainScreen();
    const held = station.getPlanningShare()?.output;
    expect(held?.endUt).toBe(getPlanningShared().output?.endUt);

    act(() => station.setPlanning("Station A"));
    await act(async () => {
      await new Promise((r) => setTimeout(r, 1_500));
    });
    expect(station.getPlanningShare()?.output).toBe(held);
    await done();
  }, 90_000);
});
