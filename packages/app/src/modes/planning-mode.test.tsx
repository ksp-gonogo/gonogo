import {
  getModes,
  resetPlanningRun,
  setPathSource,
  setPlanningCentre,
  setPlanningPublishSpacingForTests,
  setPlanningSteps,
  setPredictionClient,
  usePlanningCentre,
  usePlanningFeasibility,
} from "@ksp-gonogo/core";
import { asTheWorkerHandsOn } from "@ksp-gonogo/core/test";
import {
  type FramedRequest,
  flyRun,
  type PredictionClient,
  type PredictionInput,
  type PredictionRequest,
  predict,
} from "@ksp-gonogo/prediction";
import { keplerSource } from "@ksp-gonogo/prediction/testing";
import {
  layerDelta,
  type ModeLayer,
  setModeLayer,
} from "@ksp-gonogo/sitrep-client";
import { readingSource, stillTrue, value } from "@ksp-gonogo/sitrep-sdk";
import {
  resetModeViewForTests,
  useModeState,
  useModeTimeline,
  useTelemetry,
} from "@ksp-gonogo/sitrep-sdk/spine";
import {
  act,
  render,
  screen,
  setupStreamFixture,
  waitFor,
} from "@ksp-gonogo/sitrep-sdk/testing";
import { beforeEach, describe, expect, it } from "vitest";
import editor from "../../../core/src/planning/__fixtures__/editor-scripted-launch.json";
import { usePlanningCentreOnLandings } from "../telemetry/usePlanningCentreOnLandings";
import { ModeHost } from "./ModeHost";
import { ModeLayerProvider } from "./ModeLayerProvider";

/* The game time in the vehicle editor when the craft was read. */
const PAD_UT = 50_000;

/** A prediction client that flies in this thread, one batch of drawn runs after the main run. */
function inThread(
  batches = 1,
): PredictionClient & { idle: () => Promise<unknown> } {
  let wanted = 0;
  let newest: PredictionInput | undefined;
  let handOn = asTheWorkerHandsOn({});
  let flying: Promise<unknown> = Promise.resolve();
  return {
    predict: ((request: PredictionRequest | FramedRequest) => {
      const { input, onPartial, paths } = request;
      const mine = ++wanted;
      newest = input;
      const hand = asTheWorkerHandsOn(request);
      handOn = hand;
      const flown = predict(input, {
        paths,
        batches,
        onPartial: onPartial && ((p) => onPartial(hand.each(p) as never)),
        cancelled: () => mine !== wanted,
      }).then(hand.each);
      flying = flown;
      return flown;
    }) as PredictionClient["predict"],
    balance: () => Promise.resolve(undefined),
    full: (run) =>
      newest
        ? flyRun(newest, run, { batches, paths: keplerSource }).then(handOn.run)
        : Promise.resolve(undefined),
    cancel() {
      wanted += 1;
    },
    dispose() {},
    /* The bodies are placed before a flight starts, so a turn of the event loop lets the flight begin. */
    idle: async () => {
      await new Promise((tick) => setTimeout(tick, 0));
      await flying;
    },
  };
}

/** The dashboard's mode as the mod states it with the vehicle editor open: planning, which answers for the craft with a model's values. */
const planning = (timeline: unknown) => ({
  mode: "planning",
  name: "Planning",
  answers: "craft",
  modelled: true,
  inputs: [],
  timeline,
  noTimeline: "",
  entry: 1,
});

interface Range {
  startUt: number;
  endUt: number;
  launchUt: number | null;
  marks: { ut: number; label: string }[];
}

/** Whether a command's arguments are a Timeline range: both ends as numbers, and a list of marks. */
function isRange(args: unknown): args is Range {
  if (typeof args !== "object" || args === null) return false;
  return (
    "startUt" in args &&
    typeof args.startUt === "number" &&
    "endUt" in args &&
    typeof args.endUt === "number" &&
    "marks" in args &&
    Array.isArray(args.marks)
  );
}

/** What a tile sees of the craft, the Timeline, and core's planning mode. */
function Tile() {
  const reading = useTelemetry("vessel.flight");
  const flight = stillTrue(reading, undefined);
  const craft = stillTrue(useTelemetry("vessel.identity"), undefined);
  const on = getModes()
    .find((m) => m.id === "planning")
    ?.useActive();
  const feasibility = usePlanningFeasibility();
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
      <output aria-label="centre">{usePlanningCentre()}</output>
      <output aria-label="steps">
        {[...(feasibility?.values() ?? [])]
          .map((f) => `${f.stepId}:${f.met}/${f.of}`)
          .join(" ")}
      </output>
    </>
  );
}

/** The Timeline's place and a way to move it, as the mode's pane has them. */
function TimelineProbe() {
  const timeline = useModeTimeline();
  return (
    <>
      <output aria-label="at">
        {timeline ? Math.round(timeline.at) : "none"}
      </output>
      <button type="button" onClick={() => timeline?.seek(PAD_UT + 15)}>
        seek
      </button>
    </>
  );
}

/** The mode the mod says the dashboard is in. */
function ModeProbe() {
  return <output aria-label="mode">{useModeState()?.mode ?? "none"}</output>;
}

// Before, not after: the layer, the screen's place and the planning state are the page's, and clearing them under a tree still mounted re-renders it outside the test.
beforeEach(() => {
  setModeLayer(undefined);
  resetModeViewForTests();
  resetPlanningRun();
  setPlanningPublishSpacingForTests(undefined);
});

describe("planning mode in the vehicle editor", () => {
  it("is on with the editor open, predicts the craft, and shows a tile the predicted flight at the moment the Timeline is moved to", async () => {
    const fixture = setupStreamFixture({ pinnedUt: PAD_UT + 60 });
    const sent: (ModeLayer | null)[] = [];
    const relay = { setModeLayer: (l: ModeLayer | null) => sent.push(l) };
    const client = inThread();
    setPredictionClient(client);
    setPathSource(keplerSource);
    setPlanningSteps([
      {
        id: "up",
        kind: "launch",
        inputs: { heading: value("°", 180), clearAltitude: value("m", 5_000) },
      },
    ]);
    render(
      <fixture.Provider>
        <ModeHost relay={relay} />
        <TimelineProbe />
        <ModeLayerProvider>
          <Tile />
        </ModeLayerProvider>
      </fixture.Provider>,
    );
    let tick = PAD_UT;
    const say = (topic: string, payload: unknown) =>
      fixture.emit(topic, payload, { validAt: tick++ });
    const ranges = () =>
      fixture.transport.sentCommands
        .filter((c) => c.command === "mode.timeline.setRange")
        .map((c) => c.args)
        .filter(isRange);

    /* The game enters the vehicle editor, and the mod puts the dashboard in planning. */
    await act(async () => {
      say("spaceCenter.scene", { scene: "Editor" });
      say("mode.state", planning(null));
    });
    await waitFor(() =>
      expect(screen.getByLabelText("planning").textContent).toBe("on"),
    );
    /* The mod gives a new subscriber the editor's current craft at once, which is after the planning source has started. */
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
    await waitFor(
      () => expect(screen.getByLabelText("steps").textContent).toBe("up:8/8"),
      { timeout: 30_000 },
    );
    await act(async () => {
      await client.idle();
    });

    /* The mod is told the predicted flight's range, from the pad to where it comes down, with its marks. */
    const range = ranges().at(-1);
    expect(range?.startUt).toBeGreaterThanOrEqual(PAD_UT);
    expect(range?.endUt).toBeGreaterThan((range?.startUt ?? 0) + 60);
    expect(range?.launchUt).toBe(range?.startUt);
    expect(range?.marks.map((m) => m.label)).toEqual([
      "Stage 1",
      "Step 1",
      "Stage 0",
    ]);
    /* Each batch of runs is sent to the stations, and the range is told once. */
    expect(sent.at(-1)?.runs).toHaveLength(8);
    expect(sent.at(-1)?.modelled).toBe(true);
    const flights = ranges().filter((r) => r.endUt > r.startUt);
    expect(flights).toHaveLength(1);

    /* The mod holds the timeline: it states the range it was told, at the pad. */
    const timeline = (atUt: number) => ({
      startUt: range?.startUt,
      endUt: range?.endUt,
      atUt,
      playing: false,
      rate: 1,
      rates: [1],
      marks: range?.marks,
      launchUt: range?.launchUt,
    });
    act(() => say("mode.state", planning(timeline(range?.startUt ?? 0))));
    await waitFor(() =>
      expect(screen.getByLabelText("at").textContent).toBe(
        String(Math.round(range?.startUt ?? 0)),
      ),
    );
    await waitFor(() =>
      expect(screen.getByLabelText("craft").textContent).toBe(
        "Splashdown Splash",
      ),
    );
    /* On the pad, from the prediction and not the live game. */
    expect(Number(screen.getByLabelText("altitude").textContent)).toBeLessThan(
      200,
    );
    expect(screen.getByLabelText("from").textContent).toBe("planning");

    /* A seek on the Timeline moves the tile to the predicted flight twelve seconds in, and asks the mod to move everyone. */
    act(() => screen.getByText("seek").click());
    await waitFor(() =>
      expect(
        Number(screen.getByLabelText("altitude").textContent),
      ).toBeGreaterThan(1_000),
    );
    expect(screen.getByLabelText("at").textContent).toBe(String(PAD_UT + 15));
    await waitFor(() =>
      expect(fixture.transport.sentCommands.at(-1)).toMatchObject({
        command: "mode.timeline.seek",
        args: { mode: "planning", ut: PAD_UT + 15 },
      }),
    );

    /* The tiles move onto another run when the host picks one, and the screen keeps its place on the Timeline. */
    const before = Number(screen.getByLabelText("altitude").textContent);
    /* The altitude is shown to the metre and the drawn runs differ by less than that this early, so what moves is the run the tiles read. */
    await act(async () => {
      setPlanningCentre(7);
      await client.full(7);
    });
    expect(screen.getByLabelText("centre").textContent).toBe("7");
    expect(before).toBeGreaterThan(1_000);
    expect(
      Number(screen.getByLabelText("altitude").textContent),
    ).toBeGreaterThan(1_000);
    expect(screen.getByLabelText("at").textContent).toBe(String(PAD_UT + 15));
    await act(async () => {});
  });

  it("puts the tiles on a run that comes down among the others, and every run sent says whether it comes down", async () => {
    const fixture = setupStreamFixture({ pinnedUt: PAD_UT + 60 });
    const sent: (ModeLayer | null)[] = [];
    const relay = { setModeLayer: (l: ModeLayer | null) => sent.push(l) };
    const client = inThread();
    setPredictionClient(client);
    setPathSource(keplerSource);
    setPlanningSteps([
      {
        id: "up",
        kind: "launch",
        inputs: { heading: value("°", 180), clearAltitude: value("m", 5_000) },
      },
    ]);
    function Chooser() {
      usePlanningCentreOnLandings();
      return null;
    }
    render(
      <fixture.Provider>
        <ModeHost relay={relay} />
        <Chooser />
        <ModeLayerProvider>
          <Tile />
        </ModeLayerProvider>
      </fixture.Provider>,
    );
    let tick = PAD_UT;
    const say = (topic: string, payload: unknown) =>
      fixture.emit(topic, payload, { validAt: tick++ });
    await act(async () => {
      say("spaceCenter.scene", { scene: "Editor" });
      say("mode.state", planning(null));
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
    /* The main run is never the choice: it is not one of the drawn runs. */
    await waitFor(
      () =>
        expect(
          Number(screen.getByLabelText("centre").textContent),
        ).toBeGreaterThan(0),
      { timeout: 30_000 },
    );
    await act(async () => {
      await client.idle();
    });
    const chosen = Number(screen.getByLabelText("centre").textContent);
    expect(chosen).toBeLessThanOrEqual(8);
    const runs = sent.at(-1)?.runs ?? [];
    expect(runs).toHaveLength(8);
    expect(runs.every((run) => run.landed === true)).toBe(true);
    await act(async () => {});
  });

  it("sends the stations each batch of runs alone, inside the broadcast budget, where it sent the whole layer again", async () => {
    const fixture = setupStreamFixture({ pinnedUt: PAD_UT + 60 });
    const layers: ModeLayer[] = [];
    const relay = {
      setModeLayer: (l: ModeLayer | null) => {
        if (l) layers.push(l);
      },
    };
    const batches = Number(process.env.PLANNING_BATCHES ?? 3);
    const client = inThread(batches);
    setPredictionClient(client);
    setPathSource(keplerSource);
    /* One publish for each batch, however fast this machine flies them. */
    setPlanningPublishSpacingForTests(0);
    setPlanningSteps([
      {
        id: "up",
        kind: "launch",
        inputs: { heading: value("°", 180), clearAltitude: value("m", 5_000) },
      },
    ]);
    render(
      <fixture.Provider>
        <ModeHost relay={relay} />
        <ModeProbe />
      </fixture.Provider>,
    );
    let tick = PAD_UT;
    const say = (topic: string, payload: unknown) =>
      fixture.emit(topic, payload, { validAt: tick++ });
    await act(async () => say("mode.state", planning(null)));
    await waitFor(() =>
      expect(screen.getByLabelText("mode").textContent).toBe("planning"),
    );
    await act(async () => {
      say("spaceCenter.scene", { scene: "Editor" });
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
    await waitFor(() => expect(layers.at(-1)?.runs).toHaveLength(batches * 8), {
      timeout: 60_000,
    });
    await act(async () => {
      await client.idle();
    });

    /* What the host's peer service puts on the wire for each layer it is handed: once whole, as it did, and once as what the stations lack. */
    const bytes = (value: unknown) => JSON.stringify(value).length;
    const flights = layers.filter((l) => l.frames.length > 100);
    const whole = flights.map((l) => bytes({ type: "mode-layer", layer: l }));
    const parts = flights.map((l, i) =>
      bytes({ type: "mode-layer", ...layerDelta(flights[i - 1], l) }),
    );
    if (process.env.PLANNING_BATCHES)
      console.info("LAYER BYTES whole", whole, "as sent now", parts);
    /* The main run goes whole, once. Every batch after it is its own eight runs. */
    expect(parts[0]).toBe(whole[0]);
    for (const [i, size] of parts.entries()) {
      if (i === 0) continue;
      expect(size).toBeLessThan(200_000);
      expect(size).toBeLessThan(whole[i] / 5);
    }

    /* Batches that end inside one publish spacing share a message, which still carries each run once and no frames. */
    const main = flights[0];
    const all = flights[flights.length - 1];
    const together = layerDelta(main, all);
    expect(together.reuse).toEqual({ frames: true, runs: 0 });
    expect(together.layer.frames).toEqual([]);
    expect(together.layer.runs).toHaveLength(batches * 8);
    expect(bytes({ type: "mode-layer", ...together })).toBeLessThan(
      parts.slice(1).reduce((sum, size) => sum + size, 0),
    );
    await act(async () => {});
  }, 90_000);
});
