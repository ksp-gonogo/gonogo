import {
  flyRun,
  type PlanStep,
  type Prediction,
  type PredictionClient,
  type PredictionInput,
  type PredictionRun,
  predict,
} from "@ksp-gonogo/prediction";
import { TelemetryOverlayProvider } from "@ksp-gonogo/sitrep-sdk/spine";
import {
  act,
  render,
  type StreamFixture,
  screen,
  setupStreamFixture,
  waitFor,
} from "@ksp-gonogo/sitrep-sdk/testing";
import type { ReactNode } from "react";
import { afterEach, describe, expect, it } from "vitest";
import { useTelemetry } from "../hooks/useTelemetry";
import {
  resetDesignRun,
  setDesignCentre,
  setDesignPlan,
  setPredictionClient,
  useDesignCentre,
  useDesignFeasibility,
  useDesignOverlay,
  useDesignPrediction,
  useDesignRun,
  useDesignTimeline,
} from "./designRun";
import { editorWire } from "./editorFixture";

const PAD_UT = 50_000;

/** A prediction client that flies in this thread, two batches of drawn runs after the main run, counting what it is asked. */
function inThread(): PredictionClient & {
  asked: number;
  cancels: number;
  flownAgain: number[];
} {
  let wanted = 0;
  let newest: PredictionInput | undefined;
  const fulls = new Map<number, Promise<PredictionRun | undefined>>();
  return {
    asked: 0,
    cancels: 0,
    flownAgain: [],
    predict({ input, onPartial }) {
      this.asked += 1;
      const mine = ++wanted;
      newest = input;
      fulls.clear();
      return predict(input, {
        batches: 2,
        onPartial,
        cancelled: () => mine !== wanted,
      });
    },
    full(run) {
      if (!newest) return Promise.resolve(undefined);
      const asked = fulls.get(run);
      if (asked) return asked;
      this.flownAgain.push(run);
      const flown = flyRun(newest, run, { batches: 2 });
      fulls.set(run, flown);
      return flown;
    },
    cancel() {
      this.cancels += 1;
      wanted += 1;
    },
    dispose() {},
  };
}

const plan: PlanStep[] = [
  {
    id: "up",
    kind: "launch",
    inputs: { heading: 180, clearAltitude: 5_000 },
    intents: [],
  },
  {
    id: "orbit",
    kind: "reach-orbit",
    inputs: { body: "Kerbin", periapsis: 80_000 },
    intents: [],
  },
];

/** What a design tile reads, drawn as text. */
function Tile() {
  const flight = useTelemetry("vessel.flight");
  const identity = useTelemetry("vessel.identity");
  const parts = useTelemetry("vessel.parts");
  const dv = useTelemetry("dv.summary");
  const resources = useTelemetry("vessel.resources");
  const attitude = useTelemetry("vessel.attitude");
  const value = <T,>(r: { state: string; value?: T }) =>
    r.state === "observed" || r.state === "held" ? r.value : undefined;
  return (
    <dl>
      <dt>altitude</dt>
      <dd data-testid="altitude">
        {String(Number(value(flight)?.altitudeAsl ?? Number.NaN).toFixed(0))}
      </dd>
      <dd data-testid="name">{value(identity)?.name ?? identity.state}</dd>
      <dd data-testid="parts">{value(parts)?.parts.length ?? "none"}</dd>
      <dd data-testid="fuel">
        {String(
          Number(
            value(resources)?.resources.LiquidFuel?.current ?? Number.NaN,
          ).toFixed(0),
        )}
      </dd>
      <dd data-testid="pitch">
        {String(Number(value(attitude)?.pitch ?? Number.NaN).toFixed(0))}
      </dd>
      <dd data-testid="dv">
        {String(Number(value(dv)?.totalDvVac ?? Number.NaN).toFixed(0))}
      </dd>
    </dl>
  );
}

/** Each prediction the screen was given while ready, with the stream its tiles read then. */
const shown = new Map<Prediction, unknown>();

function Screen({ children }: { children?: ReactNode }) {
  useDesignPrediction();
  const overlay = useDesignOverlay();
  const run = useDesignRun();
  if (run.status === "ready") shown.set(run.prediction, overlay);
  const feasibility = useDesignFeasibility();
  const timeline = useDesignTimeline();
  const centre = useDesignCentre();
  return (
    <>
      <output data-testid="status">{run.status}</output>
      <output data-testid="centre">{centre}</output>
      <output data-testid="feasibility">
        {[...(feasibility?.values() ?? [])]
          .map((f) => `${f.stepId}:${f.met}/${f.of}`)
          .join(" ")}
      </output>
      <output data-testid="timeline">
        {timeline
          ? `${timeline.start}..${timeline.end.toFixed(0)} at ${timeline.at} marks ${timeline.marks?.map((m) => m.label).join(",")}`
          : "none"}
      </output>
      <button type="button" onClick={() => timeline?.seek(PAD_UT + 15)}>
        seek
      </button>
      <TelemetryOverlayProvider overlay={overlay}>
        {children}
      </TelemetryOverlayProvider>
    </>
  );
}

function editorOpen(stream: StreamFixture, withPhysics: boolean): void {
  const wire = editorWire();
  stream.subscribe("editor.craft");
  stream.subscribe("editor.parts");
  stream.subscribe("editor.physics");
  stream.subscribe("editor.launch");
  stream.subscribe("trackingStation.bodies");
  stream.emit(
    "trackingStation.bodies",
    { bodies: [{ name: "Kerbin", index: 1, radius: 600_000 }] },
    { validAt: PAD_UT },
  );
  stream.emit("editor.craft", wire.craft, { validAt: PAD_UT });
  stream.emit("editor.parts", wire.parts, { validAt: PAD_UT });
  stream.emit("editor.launch", wire.launch, { validAt: PAD_UT });
  if (withPhysics)
    stream.emit("editor.physics", wire.physics, { validAt: PAD_UT });
}

describe("design mode's prediction", () => {
  afterEach(() => {
    resetDesignRun();
    shown.clear();
  });

  it("shows a design tile the editor's craft through the vessel Topics before anything is predicted", async () => {
    const stream = setupStreamFixture({ pinnedUt: PAD_UT });
    render(
      <stream.Provider>
        <Screen>
          <Tile />
        </Screen>
      </stream.Provider>,
    );
    await act(async () => editorOpen(stream, false));
    await waitFor(() =>
      expect(screen.getByTestId("name").textContent).toBe("Splashdown Splash"),
    );
    expect(screen.getByTestId("parts").textContent).toBe("9");
    expect(screen.getByTestId("fuel").textContent).toBe("360");
    /* Nothing has flown, so the craft has no attitude to read. */
    expect(screen.getByTestId("pitch").textContent).toBe("NaN");
    /* The game's own stage Δv for the craft, not a figure worked out here. */
    expect(screen.getByTestId("dv").textContent).toBe("3103");
    expect(screen.getByTestId("status").textContent).toBe("none");
    expect(screen.getByTestId("timeline").textContent).toBe("none");
    await act(async () => {});
  });

  it("predicts once the craft, its figures and a plan are all there, and scores each step", async () => {
    const stream = setupStreamFixture({ pinnedUt: PAD_UT });
    const client = inThread();
    setPredictionClient(client);
    setDesignPlan(plan);
    render(
      <stream.Provider>
        <Screen>
          <Tile />
        </Screen>
      </stream.Provider>,
    );
    await act(async () => editorOpen(stream, true));
    await waitFor(
      () => expect(screen.getByTestId("status").textContent).toBe("ready"),
      { timeout: 20_000 },
    );
    expect(client.asked).toBe(1);
    /* The main run alone makes the prediction ready, and the drawn runs then take over the count. */
    expect(screen.getByTestId("feasibility").textContent).toBe(
      "up:1/1 orbit:0/1",
    );
    await waitFor(
      () =>
        expect(screen.getByTestId("feasibility").textContent).toBe(
          "up:16/16 orbit:0/16",
        ),
      { timeout: 20_000 },
    );
    /* A batch changes the runs alone: the main run, its samples and the stream the tiles read stay the same objects. */
    const [first, ...later] = [...shown];
    expect(first[0].runs).toHaveLength(1);
    expect(later.at(-1)?.[0].runs).toHaveLength(17);
    for (const [prediction, overlay] of later) {
      expect(prediction.runs[0]).toBe(first[0].runs[0]);
      expect(prediction.runs[0].samples).toBe(first[0].runs[0].samples);
      expect(overlay).toBe(first[1]);
    }
    expect(screen.getByTestId("timeline").textContent).toMatch(
      /^50000\.\.501\d\d at 50000 marks Stage 1,Step 1$/,
    );
    /* The cursor starts on the pad. */
    expect(Number(screen.getByTestId("altitude").textContent)).toBeLessThan(90);
    await act(async () => screen.getByText("seek").click());
    await waitFor(() =>
      expect(
        Number(screen.getByTestId("altitude").textContent),
      ).toBeGreaterThan(1_500),
    );
    expect(screen.getByTestId("timeline").textContent).toContain("at 50015");
    /* The craft's parts follow the cursor too: every part is still on at fifteen seconds. */
    expect(screen.getByTestId("parts").textContent).toBe("9");
    /* Fifteen seconds in, the craft has burned propellant and still points near straight up. */
    expect(Number(screen.getByTestId("fuel").textContent)).toBeLessThan(300);
    expect(Number(screen.getByTestId("pitch").textContent)).toBeGreaterThan(60);
    await act(async () => {});
  });

  it("moves the tiles onto the run it is told to, flown again in full, and back", async () => {
    const stream = setupStreamFixture({ pinnedUt: PAD_UT });
    const client = inThread();
    setPredictionClient(client);
    setDesignPlan(plan);
    render(
      <stream.Provider>
        <Screen>
          <Tile />
        </Screen>
      </stream.Provider>,
    );
    /* With no prediction there is nothing to move. */
    setDesignCentre(3);
    await act(async () => editorOpen(stream, true));
    await waitFor(
      () =>
        expect(screen.getByTestId("feasibility").textContent).toBe(
          "up:16/16 orbit:0/16",
        ),
      { timeout: 20_000 },
    );
    expect(screen.getByTestId("centre").textContent).toBe("0");
    const onMain = [...shown.values()].at(-1);
    const mainEnd = screen.getByTestId("timeline").textContent;

    await act(async () => setDesignCentre(11));
    await waitFor(() =>
      expect(screen.getByTestId("centre").textContent).toBe("11"),
    );
    const onEleven = [...shown.values()].at(-1);
    expect(onEleven).not.toBe(onMain);
    expect(screen.getByTestId("timeline").textContent).not.toBe(mainEnd);
    /* The tiles read the run's own samples: fifteen seconds in, it is climbing. */
    await act(async () => screen.getByText("seek").click());
    await waitFor(() =>
      expect(
        Number(screen.getByTestId("altitude").textContent),
      ).toBeGreaterThan(1_500),
    );

    /* Asking for the run they already read builds nothing and flies nothing. */
    await act(async () => setDesignCentre(11));
    expect([...shown.values()].at(-1)).toBe(onEleven);
    expect(client.flownAgain).toEqual([11]);

    /* The main run needs no flight, and the run flown before is not flown twice. */
    await act(async () => setDesignCentre(0));
    await waitFor(() =>
      expect(screen.getByTestId("centre").textContent).toBe("0"),
    );
    expect(screen.getByTestId("timeline").textContent).toContain(
      mainEnd?.split(" at ")[0] ?? "none",
    );
    await act(async () => setDesignCentre(11));
    await waitFor(() =>
      expect(screen.getByTestId("centre").textContent).toBe("11"),
    );
    expect(client.flownAgain).toEqual([11]);

    /* A run the prediction does not have leaves the tiles where they are. */
    await act(async () => setDesignCentre(40));
    await act(async () => {});
    expect(screen.getByTestId("centre").textContent).toBe("11");
    await act(async () => {});
  });

  it("predicts again when the plan changes, and not when nothing has", async () => {
    const stream = setupStreamFixture({ pinnedUt: PAD_UT });
    const client = inThread();
    setPredictionClient(client);
    setDesignPlan(plan);
    render(
      <stream.Provider>
        <Screen />
      </stream.Provider>,
    );
    await act(async () => editorOpen(stream, true));
    await waitFor(
      () => expect(screen.getByTestId("status").textContent).toBe("ready"),
      { timeout: 20_000 },
    );
    await act(async () => setDesignPlan([...plan]));
    expect(client.asked).toBe(1);
    await act(async () => setDesignPlan([plan[0]]));
    await waitFor(
      () =>
        expect(screen.getByTestId("feasibility").textContent).toBe("up:16/16"),
      { timeout: 20_000 },
    );
    expect(client.asked).toBe(2);
    /* The prediction for the plan as it was is stopped, not left to fly out. */
    expect(client.cancels).toBeGreaterThanOrEqual(1);
    await act(async () => {});
  });
});
