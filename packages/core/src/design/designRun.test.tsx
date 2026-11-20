import {
  flyRun,
  type PlanStep,
  type PredictionClient,
  type PredictionInput,
  type PredictionRun,
  predict,
} from "@ksp-gonogo/prediction";
import { getModeSource, type ModeSourceOutput } from "@ksp-gonogo/sitrep-sdk";
import { act, render, screen } from "@ksp-gonogo/sitrep-sdk/testing";
import { beforeEach, describe, expect, it } from "vitest";
import {
  markLabel,
  resetDesignRun,
  setDesignCentre,
  setDesignPlan,
  setPredictionClient,
  useDesignCentre,
  useDesignFeasibility,
  useDesignRun,
} from "./designRun";
import { editorWire } from "./editorFixture";

const PAD_UT = 50_000;

/** A prediction client that flies in this thread, two batches of drawn runs after the main run, counting what it is asked. */
function inThread(): PredictionClient & {
  asked: number;
  cancels: number;
  flownAgain: number[];
  /** Settles once the newest prediction has flown every run, or been stopped. */
  idle: () => Promise<unknown>;
} {
  let wanted = 0;
  let flying: Promise<unknown> = Promise.resolve();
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
      const flown = predict(input, {
        batches: 2,
        onPartial,
        cancelled: () => mine !== wanted,
      });
      flying = flown;
      return flown;
    },
    idle: () => flying,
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

type Heard = (
  payload: unknown,
  validAt: number | undefined,
  current: boolean,
) => void;

/** The design source started as the hosting screen starts it, with what it watches and what it publishes in hand. */
function started() {
  const watchers = new Map<string, Heard>();
  const published: ModeSourceOutput[] = [];
  const source = getModeSource("design");
  if (!source) throw new Error("no design source is registered");
  const stop = source.start({
    inputs: {},
    watch: (topic, onValue) => {
      watchers.set(topic, onValue);
      return () => watchers.delete(topic);
    },
    publish: (output) => {
      published.push(output);
      return undefined;
    },
  });
  const say = (topic: string, payload: unknown, current = true) =>
    watchers.get(topic)?.(payload, PAD_UT, current);
  return { published, watchers, stop, say };
}

const kerbin = () => {
  const { body } = editorWire();
  return {
    bodies: [
      {
        name: "Kerbin",
        index: 1,
        radius: body.radius,
        gravParameter: body.mu,
        rotationPeriod: body.rotationPeriod,
      },
    ],
  };
};

function editorOpen(
  host: ReturnType<typeof started>,
  { physics = true, bodies = true } = {},
): void {
  const wire = editorWire();
  if (bodies) host.say("trackingStation.bodies", kerbin());
  host.say("editor.craft", wire.craft);
  host.say("editor.parts", wire.parts);
  host.say("editor.launch", wire.launch);
  if (physics) host.say("editor.physics", wire.physics);
}

/** Does `change` and lets the prediction it starts fly out, so every update it makes to the screen is made inside the act. */
const flown = (client: ReturnType<typeof inThread>, change: () => void) =>
  act(async () => {
    change();
    await client.idle();
  });

/** The frames of one Topic in a publish, parsed. */
const framesOf = (output: ModeSourceOutput | undefined, topic: string) =>
  (output?.frames ?? [])
    .map((f) => JSON.parse(f) as { topic: string; payload: never })
    .filter((f) => f.topic === topic);

function Screen() {
  const run = useDesignRun();
  const feasibility = useDesignFeasibility();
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
    </>
  );
}

describe("the design mode's source", () => {
  let host: ReturnType<typeof started> | undefined;
  // Before, not after: the design's state is the page's, and clearing it under a tree still mounted re-renders that tree outside the test.
  beforeEach(() => {
    host?.stop();
    host = undefined;
    resetDesignRun();
  });

  it("publishes the editor's craft on the pad, with no timeline, before anything is predicted", () => {
    host = started();
    expect([...host.watchers.keys()].sort()).toEqual([
      "editor.craft",
      "editor.launch",
      "editor.parts",
      "editor.physics",
      "trackingStation.bodies",
    ]);
    editorOpen(host, { physics: false });
    const last = host.published.at(-1);
    expect(last?.noTimeline).toBe("No predicted run");
    expect(last?.endUt).toBe(last?.startUt);
    expect(last?.runs).toBeUndefined();
    const [identity] = framesOf(last, "vessel.identity");
    expect((identity.payload as { name: string }).name).toBe(
      "Splashdown Splash",
    );
    expect(
      (framesOf(last, "vessel.parts")[0].payload as { parts: unknown[] }).parts,
    ).toHaveLength(9);
    /* The game's own stage Δv for the craft, not a figure worked out here. */
    expect(
      Math.round(
        (framesOf(last, "dv.summary")[0].payload as { totalDvVac: number })
          .totalDvVac,
      ),
    ).toBe(3103);
    /* Nothing has flown, so the craft has no path. */
    expect(framesOf(last, "vessel.flight")).toHaveLength(0);
  });

  it("predicts once the craft, its figures, the body and a plan are all there, and publishes the flight and then its runs", async () => {
    host = started();
    const client = inThread();
    setPredictionClient(client);
    setDesignPlan(plan);
    render(<Screen />);
    await flown(client, () => editorOpen(host as never));
    expect(screen.getByTestId("feasibility").textContent).toBe(
      "up:16/16 orbit:0/16",
    );
    expect(client.asked).toBe(1);
    expect(screen.getByTestId("status").textContent).toBe("ready");

    const flights = host.published.filter((p) => !p.noTimeline);
    /* The main run alone first, then a publish for each batch. */
    expect(flights.map((p) => p.runs?.length ?? 0)).toEqual([0, 8, 16]);
    const [first, ...later] = flights;
    expect(first.startUt).toBe(PAD_UT);
    expect(first.endUt).toBeGreaterThan(PAD_UT + 100);
    expect(first.launchUt).toBe(PAD_UT);
    expect(first.marks?.map((m) => m.label)).toEqual(["Stage 1", "Step 1"]);
    expect(framesOf(first, "vessel.flight").length).toBeGreaterThan(200);
    /* A batch changes the runs alone: the samples and the frames are the same arrays, and the timeline is the same. */
    for (const p of later) {
      expect(p.samples).toBe(first.samples);
      expect(p.frames).toBe(first.frames);
      expect(p.endUt).toBe(first.endUt);
      expect(p.marks).toEqual(first.marks);
    }
    /* The whole prediction's runs add up to 1, and each is a path over the ground. */
    const runs = later.at(-1)?.runs ?? [];
    expect(runs.reduce((sum, r) => sum + (r.weight ?? 0), 0)).toBeCloseTo(1, 9);
    expect(runs[0].samples[0]).toEqual({
      topic: "vessel.flight",
      validAt: PAD_UT,
      payload: {
        latitude: expect.any(Number),
        longitude: expect.any(Number),
        altitudeAsl: expect.any(Number),
      },
    });
    /* A run already published is the same object in the next publish. */
    expect(later[1].runs?.[0].samples).toBe(later[0].runs?.[0].samples);
    await act(async () => {});
  });

  it("moves the tiles onto the run it is told to, flown again in full, and back", async () => {
    host = started();
    const client = inThread();
    setPredictionClient(client);
    setDesignPlan(plan);
    render(<Screen />);
    /* With no prediction there is nothing to move. */
    setDesignCentre(3);
    await flown(client, () => editorOpen(host as never));
    expect(screen.getByTestId("feasibility").textContent).toBe(
      "up:16/16 orbit:0/16",
    );
    expect(screen.getByTestId("centre").textContent).toBe("0");
    const onMain = host.published.at(-1);
    const count = host.published.length;

    await act(async () => {
      setDesignCentre(11);
      await client.full(11);
    });
    expect(screen.getByTestId("centre").textContent).toBe("11");
    const onEleven = host.published.at(-1);
    expect(host.published).toHaveLength(count + 1);
    expect(onEleven?.frames).not.toBe(onMain?.frames);
    expect(onEleven?.endUt).not.toBe(onMain?.endUt);
    expect(onEleven?.runs).toHaveLength(16);
    expect(framesOf(onEleven, "vessel.flight").length).toBeGreaterThan(200);

    /* Asking for the run they already read publishes nothing and flies nothing. */
    await act(async () => setDesignCentre(11));
    expect(host.published).toHaveLength(count + 1);
    expect(client.flownAgain).toEqual([11]);

    /* The main run needs no flight, and a run goes out as the same frames each time it is shown. */
    await act(async () => setDesignCentre(0));
    expect(screen.getByTestId("centre").textContent).toBe("0");
    expect(host.published.at(-1)?.frames).toBe(onMain?.frames);
    await act(async () => {
      setDesignCentre(11);
      await client.full(11);
    });
    expect(screen.getByTestId("centre").textContent).toBe("11");
    expect(host.published.at(-1)?.frames).toBe(onEleven?.frames);
    expect(client.flownAgain).toEqual([11]);

    /* A run the prediction does not have leaves the tiles where they are. */
    await act(async () => setDesignCentre(40));
    await act(async () => {});
    expect(screen.getByTestId("centre").textContent).toBe("11");
    await act(async () => {});
  });

  it("predicts again when the plan changes, and not when nothing has or a value is not the editor's present one", async () => {
    host = started();
    const client = inThread();
    setPredictionClient(client);
    setDesignPlan(plan);
    render(<Screen />);
    await flown(client, () => editorOpen(host as never));
    expect(screen.getByTestId("feasibility").textContent).toBe(
      "up:16/16 orbit:0/16",
    );
    await act(async () => setDesignPlan([...plan]));
    await act(async () => host?.say("editor.craft", editorWire().craft));
    /* A craft from before contact was lost is not the editor's present craft. */
    await act(async () => host?.say("editor.craft", null, false));
    expect(client.asked).toBe(1);
    expect(screen.getByTestId("status").textContent).toBe("ready");

    await flown(client, () => setDesignPlan([plan[0]]));
    expect(screen.getByTestId("feasibility").textContent).toBe("up:16/16");
    expect(client.asked).toBe(2);
    /* The prediction for the plan as it was is stopped, not left to fly out. */
    expect(client.cancels).toBeGreaterThanOrEqual(1);

    /* The craft leaving the editor ends the prediction and what is shown of it. */
    await act(async () => host?.say("editor.craft", null));
    expect(screen.getByTestId("status").textContent).toBe("none");
    expect(host.published.at(-1)).toMatchObject({
      endUt: 0,
      noTimeline: "No predicted run",
    });
    await act(async () => {});
  });

  it("predicts nothing until the game has listed the launch body's radius, gravity and rotation", async () => {
    host = started();
    const client = inThread();
    setPredictionClient(client);
    setDesignPlan(plan);
    render(<Screen />);
    await act(async () => editorOpen(host as never, { bodies: false }));
    expect(client.asked).toBe(0);
    expect(screen.getByTestId("status").textContent).toBe("none");
    expect(host.published.at(-1)?.noTimeline).toBe("No predicted run");
    await flown(client, () => host?.say("trackingStation.bodies", kerbin()));
    expect(screen.getByTestId("feasibility").textContent).toBe(
      "up:16/16 orbit:0/16",
    );
    expect(client.asked).toBe(1);
    await act(async () => {});
  });
});

describe("a pilot's events as Timeline marks", () => {
  it("puts a script's steering line in plain words, and leaves out what is marked another way", () => {
    const at = (kind: Parameters<typeof markLabel>[0]["kind"], text: string) =>
      markLabel({ t: 1, kind, text });
    expect(at("steer", "HEADING(180, 60)")).toBe("Pitch to 60°");
    expect(at("steer", "heading(90, 80)")).toBe("Pitch to 80°");
    expect(at("steer", "srfprograde")).toBe("Hold surface prograde");
    expect(at("throttle", "Engines cut in orbit")).toBe("Engines cut in orbit");
    expect(at("action", "Fairing")).toBe("Fairing");
    expect(at("stage", "STAGE")).toBeUndefined();
    expect(at("note", "wait 1")).toBeUndefined();
  });
});
