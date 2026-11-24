import {
  flyRun,
  type PlanStep,
  type PredictionClient,
  type PredictionInput,
  type PredictionRun,
  predict,
} from "@ksp-gonogo/prediction";
import {
  clearPredictionModels,
  getModeSource,
  type ModeSourceOutput,
  registerPredictionModel,
  Situation,
} from "@ksp-gonogo/sitrep-sdk";
import { act, render, screen } from "@ksp-gonogo/sitrep-sdk/testing";
import { beforeEach, describe, expect, it } from "vitest";
import { editorWire } from "./editorFixture";
import { flightWire } from "./flightFixture";
import {
  markLabel,
  resetPlanningRun,
  setPlanningCentre,
  setPlanningSteps,
  setPredictionClient,
  usePlanningCentre,
  usePlanningFeasibility,
  usePlanningRun,
} from "./planningRun";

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

/** The planning source started as the hosting screen starts it, in `scene`, with what it watches and what it publishes in hand. */
function started(scene = "Editor") {
  const watchers = new Map<string, Heard>();
  const published: ModeSourceOutput[] = [];
  const source = getModeSource("planning");
  if (!source) throw new Error("no planning source is registered");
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
  say("spaceCenter.scene", { scene });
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
    .map((f): { topic: string; payload: never } => JSON.parse(f))
    .filter((f) => f.topic === topic);

function Screen() {
  const run = usePlanningRun();
  const feasibility = usePlanningFeasibility();
  const centre = usePlanningCentre();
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

describe("the planning mode's source", () => {
  let host: ReturnType<typeof started> | undefined;
  // Before, not after: the planning state is the page's, and clearing it under a tree still mounted re-renders that tree outside the test.
  beforeEach(() => {
    host?.stop();
    host = undefined;
    resetPlanningRun();
  });

  it("publishes the editor's craft on the pad, with no timeline, before anything is predicted", () => {
    host = started();
    expect([...host.watchers.keys()].sort()).toEqual([
      "editor.craft",
      "editor.launch",
      "editor.parts",
      "editor.physics",
      "spaceCenter.scene",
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
    setPlanningSteps(plan);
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
    /* The last mark is the parachute's stage, fired on the way down. */
    expect(first.marks?.map((m) => m.label)).toEqual([
      "Stage 1",
      "Step 1",
      "Stage 0",
    ]);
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
    setPlanningSteps(plan);
    render(<Screen />);
    /* With no prediction there is nothing to move. */
    setPlanningCentre(3);
    await flown(client, () => editorOpen(host as never));
    expect(screen.getByTestId("feasibility").textContent).toBe(
      "up:16/16 orbit:0/16",
    );
    expect(screen.getByTestId("centre").textContent).toBe("0");
    const onMain = host.published.at(-1);
    const count = host.published.length;

    await act(async () => {
      setPlanningCentre(11);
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
    await act(async () => setPlanningCentre(11));
    expect(host.published).toHaveLength(count + 1);
    expect(client.flownAgain).toEqual([11]);

    /* The main run needs no flight, and a run goes out as the same frames each time it is shown. */
    await act(async () => setPlanningCentre(0));
    expect(screen.getByTestId("centre").textContent).toBe("0");
    expect(host.published.at(-1)?.frames).toBe(onMain?.frames);
    await act(async () => {
      setPlanningCentre(11);
      await client.full(11);
    });
    expect(screen.getByTestId("centre").textContent).toBe("11");
    expect(host.published.at(-1)?.frames).toBe(onEleven?.frames);
    expect(client.flownAgain).toEqual([11]);

    /* A run the prediction does not have leaves the tiles where they are. */
    await act(async () => setPlanningCentre(40));
    await act(async () => {});
    expect(screen.getByTestId("centre").textContent).toBe("11");
    await act(async () => {});
  });

  it("predicts again when the plan changes, and not when nothing has or a value is not the editor's present one", async () => {
    host = started();
    const client = inThread();
    setPredictionClient(client);
    setPlanningSteps(plan);
    render(<Screen />);
    await flown(client, () => editorOpen(host as never));
    expect(screen.getByTestId("feasibility").textContent).toBe(
      "up:16/16 orbit:0/16",
    );
    await act(async () => setPlanningSteps([...plan]));
    await act(async () => host?.say("editor.craft", editorWire().craft));
    /* A craft from before contact was lost is not the editor's present craft. */
    await act(async () => host?.say("editor.craft", null, false));
    expect(client.asked).toBe(1);
    expect(screen.getByTestId("status").textContent).toBe("ready");

    await flown(client, () => setPlanningSteps([plan[0]]));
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
    setPlanningSteps(plan);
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

  it("writes the height an arrival mark carries in the reader's units", () => {
    expect(
      markLabel({
        t: 1,
        kind: "encounter",
        text: "Mun periapsis",
        height: 15_012,
      }),
    ).toBe("Mun periapsis 15.0 km");
  });
});

describe("an Uplink's prediction model", () => {
  beforeEach(() => {
    resetPlanningRun();
    clearPredictionModels();
  });

  it("is built from its Topics once its Domain is present, and flown with the craft", async () => {
    const asked: PredictionInput[] = [];
    const client: PredictionClient = {
      predict: ({ input }) => {
        asked.push(input);
        return new Promise(() => {});
      },
      full: () => Promise.resolve(undefined),
      cancel: () => {},
      dispose: () => {},
    };
    registerPredictionModel({
      id: "test.engines",
      requires: "test",
      deps: ["editor.parts"],
      build: (topics) => ({
        id: "test.engines",
        engines: (topics["editor.parts"]?.parts ?? [])
          .slice(0, 1)
          .map((p) => ({ partId: p.id, groundOnly: true })),
      }),
    });
    setPredictionClient(client);
    setPlanningSteps(plan);
    const host = started();
    editorOpen(host);
    expect(asked.at(-1)?.models).toBeUndefined();
    host.say("test.available", true);
    const first = editorWire().parts.parts[0].id;
    expect(asked.at(-1)?.models).toEqual([
      { id: "test.engines", engines: [{ partId: first, groundOnly: true }] },
    ]);
    const before = asked.length;
    host.say("test.available", true);
    expect(asked).toHaveLength(before);
    host.stop();
  });

  it("is built again, and the craft flown again, once a model is registered after the editor has opened", () => {
    const asked: PredictionInput[] = [];
    setPredictionClient({
      predict: ({ input }) => {
        asked.push(input);
        return new Promise(() => {});
      },
      full: () => Promise.resolve(undefined),
      cancel: () => {},
      dispose: () => {},
    });
    setPlanningSteps(plan);
    const host = started();
    editorOpen(host);
    registerPredictionModel({
      id: "test.gap",
      deps: [],
      build: () => ({ id: "test.gap", gaps: [{ id: "g", label: "Gap" }] }),
    });
    expect(asked.at(-1)?.models).toEqual([
      { id: "test.gap", gaps: [{ id: "g", label: "Gap" }] },
    ]);
    host.stop();
  });
});

/** The Sun, Kerbin and the Mun as a stock game lists them in `trackingStation.bodies`. */
const kerbinAndMun = () => ({
  bodies: [
    {
      name: "Sun",
      index: 0,
      parentIndex: null,
      radius: 261_600_000,
      gravParameter: 1.1723327948324905e18,
      rotationPeriod: 432_000,
      initialRotation: 0,
    },
    {
      name: "Kerbin",
      index: 1,
      parentIndex: 0,
      radius: 600_000,
      gravParameter: 3_531_599_999_999.9995,
      sphereOfInfluence: 84_159_286.47963049,
      rotationPeriod: 21_549.425183089825,
      initialRotation: 90,
      orbit: {
        sma: 13_599_840_256,
        ecc: 0,
        inc: 0,
        lan: 0,
        argPe: 0,
        meanAnomalyAtEpoch: 3.14000010490417,
        epoch: 0,
      },
    },
    {
      name: "Mun",
      index: 2,
      parentIndex: 1,
      radius: 200_000,
      gravParameter: 65_138_397_520.78069,
      sphereOfInfluence: 2_429_559.1165647474,
      rotationPeriod: 138_984.37657447575,
      initialRotation: 230,
      orbit: {
        sma: 12_000_000,
        ecc: 0,
        inc: 0,
        lan: 0,
        argPe: 0,
        meanAnomalyAtEpoch: 1.70000004768372,
        epoch: 0,
      },
    },
  ],
});

describe("the planning mode's source in flight", () => {
  let host: ReturnType<typeof started> | undefined;
  beforeEach(() => {
    host?.stop();
    host = undefined;
    resetPlanningRun();
  });

  const flying = (h: ReturnType<typeof started>, wire = craftInOrbit()) => {
    h.say("trackingStation.bodies", kerbinAndMun());
    for (const [topic, payload] of Object.entries(wire)) h.say(topic, payload);
  };
  const craftInOrbit = (node = true) =>
    flightWire(
      editorWire("editor-two-stage"),
      kerbinAndMun() as never,
      PAD_UT,
      {
        node,
      },
    );

  it("watches the craft as it flies, and nothing of the editor", () => {
    host = started("Flight");
    expect([...host.watchers.keys()].sort()).toEqual([
      "spaceCenter.scene",
      "trackingStation.bodies",
      "vessel.flightModel",
      "vessel.identity",
      "vessel.maneuver",
      "vessel.orbit",
      "vessel.parts",
      "vessel.structure",
    ]);
  });

  it("predicts from where the craft is now, burns its manoeuvre node and passes into the Mun's sphere of influence", async () => {
    host = started("Flight");
    const client = inThread();
    setPredictionClient(client);
    render(<Screen />);
    await flown(client, () => flying(host as never));
    expect(screen.getByTestId("status").textContent).toBe("ready");
    const last = host.published.at(-1);
    expect(last?.startUt).toBe(PAD_UT);
    expect(last?.endUt).toBeGreaterThan(PAD_UT + 3_600);
    /* T+ counts from the craft's own launch, not from where the prediction starts. */
    expect(last?.launchUt).toBe(PAD_UT - 1_800);
    expect(last?.marks?.map((m) => m.label)).toEqual(
      expect.arrayContaining(["Burn 1", "Burn 1 done", "Enter Mun SOI"]),
    );
    const [identity] = framesOf(last, "vessel.identity");
    expect(identity.payload).toMatchObject({
      vesselId: "fixture",
      name: "Two Stage",
      situation: Situation.Orbiting,
    });
    /* The node is shown until its burn is done, and then not. */
    const plans = framesOf(last, "vessel.maneuver").map(
      (f) => (f.payload as { nodes: unknown[] }).nodes.length,
    );
    expect(plans).toEqual([1, 0]);
    const orbits = framesOf(last, "vessel.orbit").map(
      (f) => (f.payload as { referenceBodyIndex: number }).referenceBodyIndex,
    );
    expect(orbits[0]).toBe(1);
    expect(orbits).toContain(2);
  });

  it("predicts again when the node changes, and not as the craft moves along its orbit", async () => {
    host = started("Flight");
    const client = inThread();
    setPredictionClient(client);
    render(<Screen />);
    const wire = craftInOrbit();
    await flown(client, () => flying(host as never, wire));
    const asked = client.asked;

    await flown(client, () =>
      host?.say("vessel.orbit", {
        ...(wire["vessel.orbit"] as object),
        meanAnomalyAtEpoch: 0.05,
      }),
    );
    expect(client.asked).toBe(asked);

    const plan = wire["vessel.maneuver"] as { nodes: { dvPrograde: number }[] };
    await flown(client, () =>
      host?.say("vessel.maneuver", {
        ...plan,
        nodes: [
          { ...plan.nodes[0], dvPrograde: plan.nodes[0].dvPrograde - 50 },
        ],
      }),
    );
    expect(client.asked).toBe(asked + 1);
  });

  it("with no node, follows the craft round the orbit it is on", async () => {
    host = started("Flight");
    const client = inThread();
    setPredictionClient(client);
    render(<Screen />);
    await flown(client, () => flying(host as never, craftInOrbit(false)));
    const last = host.published.at(-1);
    expect(
      framesOf(last, "vessel.maneuver").map(
        (f) => (f.payload as { nodes: unknown[] }).nodes,
      ),
    ).toEqual([[]]);
    const period =
      2 * Math.PI * Math.sqrt(700_000 ** 3 / 3_531_599_999_999.9995);
    expect((last?.endUt ?? 0) - PAD_UT).toBeCloseTo(2 * period, -1);
  });
});
