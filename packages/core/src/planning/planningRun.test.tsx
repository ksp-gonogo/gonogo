import { logger } from "@ksp-gonogo/logger";
import {
  type CoastSource,
  createPredictionClient,
  type FramedRequest,
  type FramedRun,
  flyRun,
  type PlanStep,
  type Prediction,
  type PredictionClient,
  type PredictionInput,
  type PredictionRequest,
  predict,
} from "@ksp-gonogo/prediction";
import { keplerSource } from "@ksp-gonogo/prediction/testing";
import {
  createRequestHandler,
  setRunFramer,
  type WorkerResponse,
} from "@ksp-gonogo/prediction/worker";
import {
  recordedModeFrames,
  stampedSummary,
  stripEpochs,
} from "@ksp-gonogo/sitrep-client";
import {
  clearAeroModels,
  clearCommsModels,
  clearFlightSources,
  clearPilots,
  clearPredictionModels,
  getModeSource,
  ManeuverFrame,
  type ModeSourceOutput,
  registerAeroModel,
  registerCommsModel,
  registerFlightSource,
  registerPilot,
  registerPredictionModel,
  Situation,
  usePlanningPilotEvents,
  usePlanningResources,
  type VesselFlightModel,
  value,
  WarpMode,
} from "@ksp-gonogo/sitrep-sdk";
import {
  act as reactAct,
  render,
  screen,
  waitFor,
} from "@ksp-gonogo/sitrep-sdk/testing";
import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
} from "vitest";
import { asTheWorkerHandsOn, inThreadContactSweeper } from "../test/helpers";
import { editorWire } from "./editorFixture";
import { flightPredictionInput } from "./flightAdapter";
import {
  flightWire,
  type TransferNode,
  transferNodeFor,
} from "./flightFixture";
import { setSharedAskLimitMs } from "./gameAsks";
import { padWire } from "./padFixture";
import {
  deviceSpans,
  drawnAsRange,
  endedBeforeAStep,
  engineRefusals,
  markLabel,
  marksOf,
  pilotFacts,
  rangeGapsKept,
  resetPlanningRun,
  setContactSweeper,
  setOrientationTimeoutMs,
  setParkedMost,
  setPathSource,
  setPlanningCentre,
  setPlanningFrom,
  setPlanningPublishSpacingForTests,
  setPlanningSettleForTests,
  setPlanningSteps,
  setPlanningSweptSpacingForTests,
  setPredictionClient,
  setTerrainSource,
  settleBurns,
  stepReasons,
  usePlanningCentre,
  usePlanningContacts,
  usePlanningDevices,
  usePlanningFeasibility,
  usePlanningLanding,
  usePlanningModelGaps,
  usePlanningRun,
  usePlanningSimulating,
  usePlanningTargetNames,
  usePlanningWarpHeld,
} from "./planningRun";
import { planningFrameAsk, planningFrames, runFrames } from "./predictedFrames";

const PAD_UT = 50_000;

/** A prediction client that flies in this thread, two batches of drawn runs after the main run, counting what it is asked. */
/*
 * Every test sweeps its flights for contact through the contact worker's own
 * handler, on this thread. It is set once: setting a sweeper has a source
 * that is still running look at its craft again, and one test's source runs
 * until the next test stops it.
 */
const sweeper = inThreadContactSweeper();
beforeAll(() => setContactSweeper(sweeper));
/* Each test awaits the round a change starts at once; how long a change waits to start one is tested on its own. */
beforeAll(() => setPlanningSettleForTests(0));
afterAll(() => setPlanningSettleForTests(undefined));

type InThread = PredictionClient & {
  asked: number;
  cancels: number;
  flownAgain: number[];
  /** The runs each prediction asked for, `undefined` for all of them. */
  runsAsked: (readonly number[] | undefined)[];
  /** Settles once the newest prediction has flown every run, or been stopped. */
  idle: () => Promise<unknown>;
};

function inThread(): InThread {
  let wanted = 0;
  let closed = false;
  let flying: Promise<unknown> = Promise.resolve();
  let newest: PredictionInput | undefined;
  let handOn = asTheWorkerHandsOn({});
  const fulls = new Map<number, Promise<FramedRun | undefined>>();
  const client: InThread = {
    asked: 0,
    cancels: 0,
    flownAgain: [],
    runsAsked: [],
    predict: function (
      this: { asked: number; runsAsked: (readonly number[] | undefined)[] },
      request: PredictionRequest | FramedRequest,
    ) {
      const { input, onPartial, paths, runs } = request;
      this.asked += 1;
      this.runsAsked.push(runs);
      const mine = ++wanted;
      newest = input;
      fulls.clear();
      const hand = asTheWorkerHandsOn(request);
      handOn = hand;
      const flown = predict(input, {
        batches: 2,
        paths,
        ...(runs ? { runs } : {}),
        onPartial: onPartial && ((p) => onPartial(hand.each(p) as never)),
        cancelled: () => closed || mine !== wanted,
      }).then(hand.each);
      flying = flown;
      return flown;
    } as PredictionClient["predict"],
    /* The bodies are placed before a flight starts, so a turn of the event loop lets the flight begin. */
    idle: async () => {
      await new Promise((tick) => setTimeout(tick, 0));
      await flying;
    },
    balance: () => Promise.resolve(undefined),
    full(run) {
      if (!newest) return Promise.resolve(undefined);
      const asked = fulls.get(run);
      if (asked) return asked;
      this.flownAgain.push(run);
      const flown = flyRun(newest, run, {
        batches: 2,
        paths: keplerSource,
        cancelled: () => closed,
      }).then(handOn.run);
      fulls.set(run, flown);
      return flown;
    },
    cancel() {
      this.cancels += 1;
      wanted += 1;
    },
    dispose() {},
  };
  /* A test that ends, or times out, leaves its flight to stop at its next step and is waited for, so no flight runs on into the next test. */
  ending.push(async () => {
    closed = true;
    await Promise.allSettled([flying, ...fulls.values()]);
  });
  return client;
}

const ending: (() => Promise<unknown>)[] = [];
/*
 * A test that times out leaves its body running, and the body's waits on
 * the shared sweeper and on the screen keep an act scope and the document
 * busy under the next test. Every wait asks `outlived()` and lets go once
 * the test it began in has ended.
 */
let generation = 0;
const openActs = new Set<Promise<unknown>>();
/** `act`, with each scope it opens kept until it closes, so the end of a test can wait for the ones its body left open. */
const act = ((callback: () => unknown) =>
  reactAct((() => {
    const result = callback();
    if (!(result instanceof Promise)) return result;
    const closed = result.then(
      () => {},
      () => {},
    );
    openActs.add(closed);
    closed.then(() => openActs.delete(closed));
    return result;
  }) as never)) as typeof reactAct;
const outlived = () => {
  const mine = generation;
  return () => generation !== mine;
};
afterEach(async () => {
  generation += 1;
  await Promise.allSettled(ending.splice(0).map((end) => end()));
  await Promise.all(openActs);
});

const plan: PlanStep[] = [
  {
    id: "up",
    kind: "launch",
    inputs: { heading: value("°", 180), clearAltitude: value("m", 5_000) },
  },
  {
    id: "orbit",
    kind: "reach-orbit",
    inputs: { body: "Kerbin", periapsis: value("m", 80_000) },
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

/**
 * Kerbin as the game lists it about the Sun, which is how a provider is asked
 * how it turns. A `rotationPeriod` lists it turning that fast, which asks its
 * orientation on a grid fine enough that each drawn run of a short hop
 * reaches instants the run it reads does not.
 */
/** A day short enough that Kerbin's turn moves a station within one flight, and long enough that a craft on its pad still has to climb to orbit. */
const FAST_DAY = 3_000;

const kerbinAboutTheSun = (rotationPeriod?: number) => {
  const { bodies } = kerbin();
  return {
    bodies: [
      { name: "Sun", index: 0, radius: 2.616e8, gravParameter: 1.1723328e18 },
      {
        ...bodies[0],
        ...(rotationPeriod === undefined ? {} : { rotationPeriod }),
        parentIndex: 0,
        initialRotation: 0,
        orbit: {
          sma: 13_599_840_256,
          ecc: 0,
          inc: 0,
          lan: 0,
          argPe: 0,
          meanAnomalyAtEpoch: 0,
          epoch: 0,
        },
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

/** Waits, inside `act`, until every contact sweep asked for is back and none follows from one. */
const sweptThrough = () => {
  const over = outlived();
  return act(async () => {
    for (let swept = -1; swept !== sweeper.asked() && !over(); ) {
      swept = sweeper.asked();
      await sweeper.idle();
      await new Promise((r) => setTimeout(r, 0));
    }
  });
};

/** The frames of one Topic in a publish, parsed. */
const framesOf = (output: ModeSourceOutput | undefined, topic: string) =>
  (output?.frames ?? [])
    .map((f): { topic: string; payload: never } => JSON.parse(f))
    .filter((f) => f.topic === topic);

function Screen() {
  const contacts = usePlanningContacts();
  const run = usePlanningRun();
  const warpHeld = usePlanningWarpHeld();
  const feasibility = usePlanningFeasibility();
  const centre = usePlanningCentre();
  return (
    <>
      <output data-testid="status">{run.status}</output>
      <output data-testid="held">{warpHeld ? "held" : "free"}</output>
      <output data-testid="centre">{centre}</output>
      <output data-testid="contacts">
        {contacts
          ? `${contacts.state}:${contacts.spans.map((s) => (s.inContact ? "in" : "out")).join(",")}`
          : "none"}
      </output>
      <output data-testid="feasibility">
        {[...(feasibility?.values() ?? [])]
          .map((f) => `${f.stepId}:${f.met}/${f.of}`)
          .join(" ")}
      </output>
    </>
  );
}

/** What is logged of predictions that failed, from now until `end`, which answers it. */
function failuresLogged() {
  const seen: unknown[] = [];
  const transport = {
    send: (sent: readonly { message: string; context?: unknown }[]) => {
      for (const e of sent)
        if (e.message.includes("A prediction failed")) seen.push(e.context);
    },
  };
  logger.setEnabled(true);
  logger.addTransport(transport);
  return {
    seen,
    end: () => {
      logger.removeTransport(transport);
      logger.setEnabled(false);
      return seen;
    },
  };
}

describe("the planning mode's source", () => {
  let host: ReturnType<typeof started> | undefined;
  // Before, not after: the planning state is the page's, and clearing it under a tree still mounted re-renders that tree outside the test.
  beforeEach(() => {
    host?.stop();
    host = undefined;
    resetPlanningRun();
  });

  it("gives a Pick target step the bodies and the craft it has heard, by name", () => {
    function Names() {
      const { bodies, craft } = usePlanningTargetNames();
      return <output>{[...bodies, "|", ...craft].join(",")}</output>;
    }
    render(<Names />);
    host = started();
    act(() => {
      host?.say("trackingStation.bodies", kerbin());
      host?.say("trackingStation.catalog", {
        entries: [
          {
            vesselId: "a",
            name: "Kerbin Station",
            vesselType: 7,
            situation: 32,
          },
        ],
      });
    });
    expect(screen.getByRole("status").textContent).toBe(
      "Kerbin,|,Kerbin Station",
    );
  });

  /* A map layer that draws a plan's results over a body reads the body from `vessel.identity`, which the live game has none of in an editor. */
  it("says which body the editor's craft starts about, on the craft's identity", () => {
    host = started();
    editorOpen(host, { physics: false });
    const last = host.published.at(-1);
    const home = kerbin().bodies.find((b) => b.name === "Kerbin");
    expect(framesOf(last, "vessel.identity")[0]?.payload).toMatchObject({
      parentBodyIndex: home?.index,
    });
  });

  it("publishes the editor's craft on the pad, with no timeline, before anything is predicted", () => {
    host = started();
    expect([...host.watchers.keys()].sort()).toEqual([
      "comms.editorLinks",
      "comms.groundStations",
      "comms.occlusion",
      "comms.stockModel",
      "editor.craft",
      "editor.launch",
      "editor.parts",
      "editor.physics",
      "spaceCenter.scene",
      "trackingStation.bodies",
      "trackingStation.catalog",
    ]);
    editorOpen(host, { physics: false });
    const last = host.published.at(-1);
    expect(last?.noTimeline).toBe("No simulated run");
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

  it("predicts again when the plan's steps change order", async () => {
    host = started();
    const client = inThread();
    const asked: string[][] = [];
    setPredictionClient({
      ...client,
      predict: (request) => {
        asked.push(request.input.plan.steps.map((s) => s.id));
        return client.predict(request);
      },
    });
    setPathSource(keplerSource);
    setPlanningSteps(plan);
    await flown(client, () => editorOpen(host as never));
    await flown(client, () => setPlanningSteps([...plan].reverse()));
    expect(asked).toEqual([
      ["up", "orbit"],
      ["orbit", "up"],
    ]);
  });

  it("passes a superseded prediction's withdrawal on to the source of the paths", async () => {
    host = started();
    const client = inThread();
    const given: (AbortSignal | undefined)[] = [];
    let flown_: PredictionRequest | undefined;
    setPredictionClient({
      ...client,
      predict: ((request: PredictionRequest) => {
        flown_ = request;
        return new Promise(() => {});
      }) as PredictionClient["predict"],
    });
    setPathSource({
      ...keplerSource,
      paths: (asks, withdrawn?: AbortSignal) => {
        given.push(withdrawn);
        return keplerSource.paths(asks);
      },
    });
    setPlanningSteps(plan);
    act(() => editorOpen(host as never));
    await act(async () => {
      while (!flown_) await new Promise((done) => setTimeout(done, 0));
    });
    const withdrawn = new AbortController();
    const asked: CoastSource | undefined = flown_?.paths;
    expect(asked).toBeDefined();
    given.length = 0;
    await act(async () => {
      await asked?.paths(
        [
          {
            bodyIndex: 1,
            mu: 3.5316e12,
            ut: 0,
            toUt: 60,
            pos: [700_000, 0, 0],
            vel: [0, 2_246, 0],
            maxPoints: 2,
          },
        ],
        withdrawn.signal,
      );
    });
    expect(given.at(-1)?.aborted).toBe(false);
    withdrawn.abort();
    expect(given.at(-1)?.aborted).toBe(true);
  });

  it("predicts once the craft, its figures, the body and a plan are all there, and publishes the flight and then its runs", async () => {
    host = started();
    const client = inThread();
    setPredictionClient(client);
    setPathSource(keplerSource);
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
    await sweptThrough();
  });

  it("logs a prediction that failed, with what went wrong", async () => {
    host = started();
    const client = inThread();
    client.predict = () => Promise.reject<never>(new Error("the engine broke"));
    setPredictionClient(client);
    setPathSource(keplerSource);
    setPlanningSteps(plan);
    const failures = failuresLogged();
    render(<Screen />);
    act(() => editorOpen(host as never));
    await waitFor(() =>
      expect(screen.getByTestId("status").textContent).toBe("failed"),
    );
    expect(failures.end()).toEqual([
      { pass: "first", error: "the engine broke" },
    ]);
    await act(async () => {});
  });

  it("logs one line, tagged for Axiom, with the time, asks and bytes of each pass as the passes end, and none on leaving", async () => {
    host = started();
    const client = inThread();
    setPredictionClient(client);
    setPathSource(keplerSource);
    setPlanningSteps(plan);
    const entries: { message: string; tag?: string }[] = [];
    const transport = {
      send: (sent: readonly { message: string; tag?: string }[]) => {
        entries.push(...sent);
      },
    };
    logger.setEnabled(true);
    logger.addTransport(transport);
    const { unmount } = render(<Screen />);
    const said = () =>
      entries.filter((e) => e.message.includes("prediction passes"));
    await flown(client, () => editorOpen(host as never));
    /* The prediction still stands: a line that waited for the next one to replace it would read as the next one's. */
    await waitFor(() => expect(said()).toHaveLength(1));
    await act(async () => {
      host?.stop();
      unmount();
    });
    logger.removeTransport(transport);
    logger.setEnabled(false);
    const lines = said();
    expect(lines).toHaveLength(1);
    expect(lines[0].tag).toBe("planning:passes");
    expect(lines[0].message).toMatch(
      /first=\d+ms\/[1-9]\d*asks\/\d+\.\dkB\/\d+\.\dkB\/run spread=\d+ms\/\d+asks\/\d+\.\dkB(\/\d+\.\dkB\/run)? total=\d+ms/,
    );
    const firstBytes = /first=\d+ms\/\d+asks\/(\d+\.\d)kB/.exec(
      lines[0].message,
    );
    expect(Number(firstBytes?.[1])).toBeGreaterThan(0);
    await sweptThrough();
  });

  it("gives each device of the run the screen reads on the game's clock", async () => {
    clearPredictionModels();
    const partId = editorWire().parts.parts[0].id;
    registerPredictionModel({
      id: "test.device",
      deps: ["editor.parts"],
      build: () => ({
        id: "test.device",
        resources: [
          {
            partId,
            resource: "ElectricCharge",
            perSecond: -1,
            switch: "device:1:Lamp:0",
          },
        ],
        switches: [
          {
            id: "device:1:Lamp:0",
            partId,
            label: "Lamp",
            initially: true,
          },
        ],
      }),
    });
    host = started();
    const client = inThread();
    setPredictionClient(client);
    setPathSource(keplerSource);
    setPlanningSteps(plan);
    function Devices() {
      const lamp = usePlanningDevices()?.[0];
      return (
        <output data-testid="devices">
          {lamp ? `${lamp.id} from ${lamp.on[0]?.fromUt}` : "none"}
        </output>
      );
    }
    const view = render(<Devices />);
    expect(screen.getByTestId("devices").textContent).toBe("none");
    await flown(client, () => editorOpen(host as never));
    expect(screen.getByTestId("devices").textContent).toBe(
      `device:1:Lamp:0 from ${PAD_UT}`,
    );
    view.unmount();
    clearPredictionModels();
    await sweptThrough();
  });

  it("flies nothing while the game time the craft was read at is not known", async () => {
    host = started();
    const client = inThread();
    setPredictionClient(client);
    setPathSource(keplerSource);
    setPlanningSteps(plan);
    const wire = editorWire();
    await flown(client, () => {
      host?.say("trackingStation.bodies", kerbin());
      host?.watchers.get("editor.craft")?.(wire.craft, undefined, true);
      host?.say("editor.parts", wire.parts);
      host?.say("editor.launch", wire.launch);
      host?.say("editor.physics", wire.physics);
    });
    expect(client.asked).toBe(0);
    expect(host.published.some((p) => p.samples.length > 0)).toBe(false);
  });

  it("has no prediction, and says why, for a launch of a craft with no engine", async () => {
    host = started();
    const client = inThread();
    setPredictionClient(client);
    setPathSource(keplerSource);
    setPlanningSteps(plan);
    function Gaps() {
      return (
        <output data-testid="gaps">
          {usePlanningModelGaps()
            .map((g) => g.id)
            .join(",")}
        </output>
      );
    }
    render(
      <>
        <Screen />
        <Gaps />
      </>,
    );
    await flown(client, () => {
      const wire = editorWire();
      host?.say("trackingStation.bodies", kerbin());
      host?.say("editor.craft", wire.craft);
      host?.say("editor.parts", wire.parts);
      host?.say("editor.launch", wire.launch);
      host?.say("editor.physics", {
        ...wire.physics,
        parts: wire.physics.parts.map((p) => ({ ...p, engines: [] })),
      });
    });
    expect(screen.getByTestId("status").textContent).toBe("unsupported");
    expect(screen.getByTestId("gaps").textContent).toBe("");
    expect(client.asked).toBe(0);
    await sweptThrough();
  });

  it("predicts again when the game goes to flight and comes back to the editor with a new revision", async () => {
    host = started();
    const client = inThread();
    setPredictionClient(client);
    setPathSource(keplerSource);
    setPlanningSteps(plan);
    render(<Screen />);
    await flown(client, () => editorOpen(host as never));
    expect(screen.getByTestId("status").textContent).toBe("ready");

    await act(async () => {
      host?.say("spaceCenter.scene", { scene: "Flight" });
    });
    expect(host.watchers.has("editor.craft")).toBe(false);

    const published = host.published.length;
    const asked = client.asked;
    await flown(client, () => {
      host?.say("spaceCenter.scene", { scene: "Editor" });
      const wire = editorWire();
      host?.say("trackingStation.bodies", kerbin());
      host?.say("editor.craft", { ...wire.craft, revision: 2 });
      host?.say("editor.parts", { ...wire.parts, revision: 2 });
      host?.say("editor.launch", wire.launch);
      host?.say("editor.physics", { ...wire.physics, revision: 2 });
    });
    expect(host.published.length).toBeGreaterThan(published);
    expect(client.asked).toBeGreaterThan(asked);
    expect(screen.getByTestId("status").textContent).toBe("ready");
    await sweptThrough();
  });

  it("sweeps the flight for contact once the comms Topics are heard, even after the prediction was flown", async () => {
    host = started();
    const client = inThread();
    setPredictionClient(client);
    setPathSource(keplerSource);
    setPlanningSteps(plan);
    render(<Screen />);
    const wire = editorWire();
    wire.parts.parts[0].modules = [
      ...wire.parts.parts[0].modules,
      "ModuleDataTransmitter",
    ];
    const open = () => {
      host?.say("trackingStation.bodies", kerbinAboutTheSun());
      host?.say("editor.craft", wire.craft);
      host?.say("editor.parts", wire.parts);
      host?.say("editor.launch", wire.launch);
      host?.say("editor.physics", wire.physics);
    };
    await flown(client, open);
    expect(screen.getByTestId("contacts").textContent).toBe("no-model:");
    const radius = Number(kerbin().bodies[0].radius);
    await act(async () => {
      host?.say("comms.occlusion", {
        modelId: "commnet",
        modelName: "CommNet",
        bodies: [
          {
            index: 1,
            name: "Kerbin",
            radiusMeters: radius,
            hasAtmosphere: true,
            occludingRadiusMeters: radius * 0.75,
          },
        ],
      });
    });
    expect(screen.getByTestId("contacts").textContent).toBe("no-stations:");
    await act(async () => {
      host?.say("comms.groundStations", {
        stations: [
          {
            id: "ksc",
            name: "KSC",
            bodyName: wire.launch.bodyName,
            latitude: -0.1,
            longitude: -74.5,
            altitude: 0,
          },
        ],
      });
    });
    /* A hop from the pad stays in sight of the station beside it. */
    expect(screen.getByTestId("contacts").textContent).toBe("ready:in");
    expect(client.asked).toBe(1);
    await sweptThrough();
  });

  it("publishes the sweeps of the drawn runs together, not the whole result again for each", async () => {
    host = started();
    const client = inThread();
    setPredictionClient(client);
    setPathSource(keplerSource);
    setPlanningSteps(plan);
    render(<Screen />);
    const wire = editorWire();
    wire.parts.parts[0].modules = [
      ...wire.parts.parts[0].modules,
      "ModuleDataTransmitter",
    ];
    const radius = Number(kerbin().bodies[0].radius);
    await flown(client, () => {
      host?.say("trackingStation.bodies", kerbinAboutTheSun());
      host?.say("comms.occlusion", {
        modelId: "commnet",
        modelName: "CommNet",
        bodies: [
          {
            index: 1,
            name: "Kerbin",
            radiusMeters: radius,
            hasAtmosphere: true,
            occludingRadiusMeters: radius * 0.75,
          },
        ],
      });
      host?.say("editor.craft", wire.craft);
      host?.say("editor.parts", wire.parts);
      host?.say("editor.launch", wire.launch);
      host?.say("editor.physics", wire.physics);
    });
    await sweptThrough();
    const before = { published: host.published.length, swept: sweeper.asked() };
    /* Longer than the sweeps take on any machine, so only the last sweep back says the drawn runs. */
    setPlanningSweptSpacingForTests(60_000);
    await act(async () => {
      host?.say("comms.groundStations", {
        stations: [
          {
            id: "ksc",
            name: "KSC",
            bodyName: wire.launch.bodyName,
            latitude: -0.1,
            longitude: -74.5,
            altitude: 0,
          },
        ],
      });
    });
    await sweptThrough();
    /* The run the tiles read and every drawn run are swept, each answered in its own turn of the page. */
    const swept = sweeper.asked() - before.swept;
    expect(swept).toBeGreaterThan(10);
    /* One publish for the stations heard, one for how the launch body turns, one for the contacts of the run the tiles read, and one for the drawn runs' sweeps together. */
    expect(host.published.length - before.published).toBe(4);
    const last = host.published.at(-1);
    expect(screen.getByTestId("contacts").textContent).toBe("ready:in");
    expect(last?.runs?.length).toBeGreaterThan(10);
    setPlanningSweptSpacingForTests(undefined);
  });

  it("asks how the launch body turns once for the run it reads and once for every drawn run, not once for each batch", async () => {
    host = started();
    const client = inThread();
    setPredictionClient(client);
    let turnsAsked = 0;
    setPathSource({
      paths: (asks) => keplerSource.paths(asks),
      bodies: (ask, listed) => {
        if (listed?.turning) turnsAsked += 1;
        return keplerSource.bodies(ask, listed);
      },
    });
    setPlanningSteps(plan);
    render(<Screen />);
    const wire = editorWire();
    wire.parts.parts[0].modules = [
      ...wire.parts.parts[0].modules,
      "ModuleDataTransmitter",
    ];
    const radius = Number(kerbin().bodies[0].radius);
    await flown(client, () => {
      host?.say("comms.occlusion", {
        modelId: "commnet",
        modelName: "CommNet",
        bodies: [
          {
            index: 1,
            name: "Kerbin",
            radiusMeters: radius,
            hasAtmosphere: true,
            occludingRadiusMeters: radius * 0.75,
          },
        ],
      });
      host?.say("comms.groundStations", {
        stations: [
          {
            id: "ksc",
            name: "KSC",
            bodyName: wire.launch.bodyName,
            latitude: -0.1,
            longitude: -74.5,
            altitude: 0,
          },
        ],
      });
      host?.say("trackingStation.bodies", kerbinAboutTheSun(FAST_DAY));
      host?.say("editor.craft", wire.craft);
      host?.say("editor.parts", wire.parts);
      host?.say("editor.launch", wire.launch);
      host?.say("editor.physics", wire.physics);
    });
    await sweptThrough();
    expect(screen.getByTestId("contacts").textContent).toMatch(/^ready:/);
    expect(turnsAsked).toBe(2);
  });

  describe("when the provider does not say how the launch body turns", () => {
    /** Opens a craft with an antenna and a station on a Kerbin that turns, with the provider's answers for how a body turns given by `turning`. */
    const openedWith = async (
      turning: (
        call: number,
        answer: () => ReturnType<typeof keplerSource.bodies>,
      ) => ReturnType<typeof keplerSource.bodies>,
    ) => {
      host = started();
      const client = inThread();
      setPredictionClient(client);
      let calls = 0;
      setPathSource({
        paths: (asks) => keplerSource.paths(asks),
        bodies: (ask, listed) => {
          if (!listed?.turning) return keplerSource.bodies(ask, listed);
          calls += 1;
          return turning(calls, () => keplerSource.bodies(ask, listed));
        },
      });
      setPlanningSteps(plan);
      render(<Screen />);
      const wire = editorWire();
      wire.parts.parts[0].modules = [
        ...wire.parts.parts[0].modules,
        "ModuleDataTransmitter",
      ];
      const radius = Number(kerbin().bodies[0].radius);
      await flown(client, () => {
        host?.say("comms.occlusion", {
          modelId: "commnet",
          modelName: "CommNet",
          bodies: [
            {
              index: 1,
              name: "Kerbin",
              radiusMeters: radius,
              hasAtmosphere: true,
              occludingRadiusMeters: radius * 0.75,
            },
          ],
        });
        host?.say("comms.groundStations", {
          stations: [
            {
              id: "ksc",
              name: "KSC",
              bodyName: wire.launch.bodyName,
              latitude: -0.1,
              longitude: -74.5,
              altitude: 0,
            },
          ],
        });
        host?.say("trackingStation.bodies", kerbinAboutTheSun(FAST_DAY));
        host?.say("editor.craft", wire.craft);
        host?.say("editor.parts", wire.parts);
        host?.say("editor.launch", wire.launch);
        host?.say("editor.physics", wire.physics);
      });
      await sweptThrough();
      return () => calls;
    };

    afterEach(() => {
      setOrientationTimeoutMs(undefined);
      setSharedAskLimitMs(undefined);
    });

    it("asks again after an answer that failed once, and ends with the contacts known", async () => {
      const calls = await openedWith((call, answer) =>
        call === 1 ? Promise.reject(new Error("signal lost")) : answer(),
      );
      expect(screen.getByTestId("contacts").textContent).toMatch(/^ready:/);
      expect(calls()).toBeGreaterThan(1);
    });

    it("asks again after an ask that never settles, once its time is out", async () => {
      setOrientationTimeoutMs(1000);
      setSharedAskLimitMs(500);
      /* The short time is for the ask that hangs; the answers that follow are as slow as the real ones, so they get the usual time. */
      const calls = await openedWith((call, answer) => {
        if (call !== 1) return answer();
        setTimeout(() => {
          setOrientationTimeoutMs(undefined);
          setSharedAskLimitMs(undefined);
        }, 500);
        return new Promise(() => {});
      });
      await waitFor(
        () =>
          expect(screen.getByTestId("contacts").textContent).toMatch(/^ready:/),
        { timeout: 20_000 },
      );
      expect(calls()).toBeGreaterThan(1);
    });

    it("takes an answer that comes after its time, even once the contacts stopped waiting", async () => {
      setOrientationTimeoutMs(300);
      setSharedAskLimitMs(100);
      /* The first ask is answered only once the contacts have stopped waiting, and every ask after it never is. */
      let late: (() => void) | undefined;
      await openedWith((call, answer) => {
        if (call !== 1) return new Promise(() => {});
        return new Promise((done) => {
          late = () => done(answer());
        });
      });
      await waitFor(
        () =>
          expect(screen.getByTestId("contacts").textContent).toMatch(
            /^not-heard:/,
          ),
        { timeout: 20_000 },
      );
      expect(late).toBeDefined();
      await act(async () => late?.());
      await waitFor(
        () =>
          expect(screen.getByTestId("contacts").textContent).toMatch(/^ready:/),
        { timeout: 20_000 },
      );
      /* The asks that never answer keep timing out and updating the screen, so the body ends inside an act that waits for them. */
      await sweptThrough();
    });

    it("says the contacts were not heard after three asks with no answer", async () => {
      const calls = await openedWith(() => Promise.reject(new Error("lost")));
      expect(screen.getByTestId("contacts").textContent).toMatch(/^not-heard:/);
      /* One ask for the run the tiles read and one for the drawn runs, each made three times. */
      expect(calls()).toBe(6);
    });
  });

  it("keeps the contacts of the run it reads while it asks how the launch body turns for the drawn runs", async () => {
    host = started();
    const client = inThread();
    setPredictionClient(client);
    /* The stand-in provider, answering how a body turns for the first track asked about and holding every later answer until released. */
    let turnsAsked = 0;
    const held: (() => void)[] = [];
    setPathSource({
      paths: (asks) => keplerSource.paths(asks),
      bodies: (ask, listed) => {
        if (!listed?.turning) return keplerSource.bodies(ask, listed);
        turnsAsked += 1;
        if (turnsAsked === 1) return keplerSource.bodies(ask, listed);
        return new Promise((answer) => {
          held.push(() => answer(keplerSource.bodies(ask, listed)));
        });
      },
    });
    setPlanningSteps(plan);
    const said: NonNullable<ReturnType<typeof usePlanningContacts>>[] = [];
    function Sweeps() {
      const contacts = usePlanningContacts();
      if (contacts && said.at(-1) !== contacts) said.push(contacts);
      return null;
    }
    render(
      <>
        <Screen />
        <Sweeps />
      </>,
    );
    const wire = editorWire();
    wire.parts.parts[0].modules = [
      ...wire.parts.parts[0].modules,
      "ModuleDataTransmitter",
    ];
    const radius = Number(kerbin().bodies[0].radius);
    await flown(client, () => {
      host?.say("comms.occlusion", {
        modelId: "commnet",
        modelName: "CommNet",
        bodies: [
          {
            index: 1,
            name: "Kerbin",
            radiusMeters: radius,
            hasAtmosphere: true,
            occludingRadiusMeters: radius * 0.75,
          },
        ],
      });
      host?.say("comms.groundStations", {
        stations: [
          {
            id: "ksc",
            name: "KSC",
            bodyName: wire.launch.bodyName,
            latitude: -0.1,
            longitude: -74.5,
            altitude: 0,
          },
        ],
      });
      host?.say("trackingStation.bodies", kerbinAboutTheSun(FAST_DAY));
      host?.say("editor.craft", wire.craft);
      host?.say("editor.parts", wire.parts);
      host?.say("editor.launch", wire.launch);
      host?.say("editor.physics", wire.physics);
    });
    /* The drawn runs have flown and the answer for their tracks is still out. */
    expect(held.length).toBeGreaterThan(0);
    expect(screen.getByTestId("contacts").textContent).toMatch(/^ready:/);
    const swept = said.at(-1)?.spans;
    await act(async () => {
      for (const release of held.splice(0)) release();
    });
    expect(screen.getByTestId("contacts").textContent).toMatch(/^ready:/);
    /* The answer for the drawn runs' tracks is no reason to sweep the run the tiles read again. */
    expect(said.at(-1)?.spans).toBe(swept);
    await sweptThrough();
  });

  it("moves the tiles onto the run it is told to, flown again in full, and back", async () => {
    host = started();
    const client = inThread();
    setPredictionClient(client);
    setPathSource(keplerSource);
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
    await sweptThrough();
  });

  it("predicts again when the plan changes, and not when nothing has or a value is not the editor's present one", async () => {
    host = started();
    const client = inThread();
    setPredictionClient(client);
    setPathSource(keplerSource);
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
      noTimeline: "No simulated run",
    });
    await sweptThrough();
  });

  it.each([
    ["no plan is applied", false],
    ["the craft leaves the editor", true],
  ])("keeps no pilot's events of a predicted flight once %s", async (_when, leaves) => {
    const seen: ReturnType<typeof usePlanningPilotEvents>[] = [];
    function Reader() {
      seen.push(usePlanningPilotEvents());
      return null;
    }
    const client = inThread();
    setPredictionClient(client);
    setPathSource(keplerSource);
    setPlanningSteps(plan);
    render(<Reader />);
    host = started();
    await flown(client, () => editorOpen(host as never));
    expect(seen.at(-1)?.length).toBeGreaterThan(0);

    await act(async () => {
      if (leaves) host?.say("editor.craft", null);
      else setPlanningSteps(undefined);
    });

    expect(seen.at(-1)).toBeUndefined();
    await sweptThrough();
  });

  it("predicts nothing until the game has listed the launch body's radius, gravity and rotation", async () => {
    host = started();
    const client = inThread();
    setPredictionClient(client);
    setPathSource(keplerSource);
    setPlanningSteps(plan);
    render(<Screen />);
    await act(async () => editorOpen(host as never, { bodies: false }));
    expect(client.asked).toBe(0);
    expect(screen.getByTestId("status").textContent).toBe("none");
    expect(host.published.at(-1)?.noTimeline).toBe("No simulated run");
    await flown(client, () => host?.say("trackingStation.bodies", kerbin()));
    expect(screen.getByTestId("feasibility").textContent).toBe(
      "up:16/16 orbit:0/16",
    );
    expect(client.asked).toBe(1);
    await sweptThrough();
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

  it("leaves a stall to the step it is on, as no mark and no reason", () => {
    const stall = {
      t: 5,
      kind: "note" as const,
      text: "a.ks stalls",
      step: "up",
      stalls: true as const,
    };
    expect(markLabel(stall)).toBeUndefined();
    expect([...stepReasons({ events: [stall] })]).toEqual([]);
  });

  it("marks a wait as a failure only where no step gives what is waited for", () => {
    const wait = {
      t: 5,
      kind: "action" as const,
      text: "a.ks waits for a target",
      source: "a.ks",
      waits: "target",
    };
    const marks = marksOf(
      {
        stages: [],
        steps: [],
        events: [wait, { ...wait, t: 9, givenBy: "x" }],
      },
      0,
      undefined,
    );
    expect(marks.map((m) => m.tone)).toEqual(["no-go", undefined]);
  });

  it("marks a script's error as a failure", () => {
    const [mark] = marksOf(
      {
        stages: [],
        steps: [],
        events: [
          { t: 5, kind: "error", text: "a.ks, line 5: no", source: "a.ks" },
        ],
      },
      0,
      undefined,
    );
    expect(mark.tone).toBe("no-go");
  });

  it("says why the pilot stopped, in its own words", () => {
    expect(
      markLabel({
        t: 1,
        kind: "error",
        text: "rendezvous.ks, line 6: TARGET is not in the prediction",
      }),
    ).toBe("rendezvous.ks, line 6: TARGET is not in the prediction");
    expect(markLabel({ t: 1, kind: "error", text: "" })).toBe("Pilot stopped");
  });

  it("writes the height an arrival mark carries in the reader's units", () => {
    expect(
      markLabel({
        t: 1,
        kind: "encounter",
        text: "Mun periapsis",
        height: 15_012,
      }),
    ).toBe("Mun periapsis 15.0\u00a0km");
  });
});

describe("controls a pilot flying alongside takes from the plan's own steps", () => {
  const steps = [
    { id: "boot", kind: "kos.boot-file", inputs: {} },
    { id: "up", kind: "launch", inputs: {} },
    { id: "orbit", kind: "reach-orbit", inputs: {} },
  ];
  const run = (
    events: { t: number; holds: ("throttle" | "attitude")[] }[],
    reached: Record<string, number>,
  ) => ({
    events: events.map((e) => ({
      ...e,
      kind: "throttle" as const,
      text: "",
      source: "boot/launch.ks",
    })),
    steps: steps.map((s) => ({
      stepId: s.id,
      covered: true,
      reachedAt: reached[s.id],
    })),
    outcome: {
      kind: "impact" as const,
      t: 300,
      latitude: 0,
      longitude: 0,
      speed: 0,
    },
  });

  const facts = (events: Parameters<typeof pilotFacts>[0]["events"]) =>
    pilotFacts(
      { ...run([], { boot: 0, up: 40, orbit: 200 }), events },
      steps,
      new Set(["kos.boot-file"]),
    );

  it("says when the scripts a step started have all ended, and gives no end while one still runs", () => {
    const by = (t: number, runner: string, ends?: true) => ({
      t,
      kind: "note" as const,
      text: "",
      source: "boot/launch.ks",
      runner,
      startedBy: "boot",
      ...(ends ? { ends } : {}),
    });
    expect(facts([by(0, "a"), by(1, "b"), by(8, "a", true)]).programs).toEqual([
      { stepId: "boot" },
    ]);
    expect(
      facts([by(0, "a"), by(1, "b"), by(9, "b", true), by(8, "a", true)])
        .programs,
    ).toEqual([{ stepId: "boot", endsAt: 9 }]);
    expect(facts([]).programs).toEqual([]);
  });

  it("puts each stretch a script holds controls on the plan steps flying then, with every control it held", () => {
    const { flies } = pilotFacts(
      run(
        [
          { t: 0, holds: ["throttle"] },
          { t: 14, holds: ["throttle", "attitude"] },
          { t: 151, holds: [] },
        ],
        { boot: 0, up: 40, orbit: 200 },
      ),
      steps,
      new Set(["kos.boot-file"]),
    );

    expect(flies).toEqual([
      {
        stepId: "up",
        source: "boot/launch.ks",
        controls: ["throttle", "attitude"],
        from: 0,
        to: 151,
      },
      {
        stepId: "orbit",
        source: "boot/launch.ks",
        controls: ["throttle", "attitude"],
        from: 14,
        to: 151,
        releasedAt: 151,
      },
    ]);
  });

  it("says when a script let go of its controls before the step was reached, and says nothing of one that held to the end", () => {
    const reached = { boot: 0, up: 40, orbit: 200 };
    const held = pilotFacts(
      run(
        [
          { t: 0.02, holds: ["attitude"] },
          { t: 0.1, holds: [] },
        ],
        reached,
      ),
      steps,
      new Set(["kos.boot-file"]),
    );
    expect(held.flies.map((f) => f.releasedAt)).toEqual([0.1]);

    const steady = pilotFacts(
      run([{ t: 0.02, holds: ["attitude"] }], reached),
      steps,
      new Set(["kos.boot-file"]),
    );
    expect(steady.flies.map((f) => f.releasedAt)).toEqual([
      undefined,
      undefined,
    ]);
  });

  it("marks a script holding the steering through a step with a heading of its own as overriding it", () => {
    const withHeading = [
      { id: "boot", kind: "kos.boot-file", inputs: {} },
      { id: "up", kind: "launch", inputs: { heading: { value: 90 } } },
      { id: "orbit", kind: "reach-orbit", inputs: {} },
    ] as never;
    const reached = { boot: 0, up: 40, orbit: 200 };
    const flies = (holds: ("throttle" | "attitude")[]) =>
      pilotFacts(
        run([{ t: 1, holds }], reached),
        withHeading,
        new Set(["kos.boot-file"]),
      ).flies;
    expect(flies(["attitude"]).map((f) => f.overrides)).toEqual([
      true,
      undefined,
    ]);
    expect(flies(["throttle"]).map((f) => f.overrides)).toEqual([
      undefined,
      undefined,
    ]);
  });

  it("leaves a node to a script that holds the throttle through it, saying nothing on it", () => {
    const nodeSteps = [
      { id: "script", kind: "kos.script", inputs: {} },
      { id: "node", kind: "maneuver", inputs: {} },
      { id: "after", kind: "reach-orbit", inputs: {} },
    ] as never;
    const held = (t: number) => ({
      t,
      kind: "throttle" as const,
      text: "",
      source: "node-exec.ks",
      holds: ["throttle", "attitude"] as const,
    });
    const found = pilotFacts(
      {
        steps: [
          { stepId: "script", covered: true, reachedAt: 300 },
          { stepId: "node", covered: true, reachedAt: 1505 },
          { stepId: "after", covered: true, reachedAt: 1600 },
        ],
        outcome: { kind: "flying" as const, t: 3600 },
        events: [
          held(10),
          /* Pointed at the node first, and the throttle taken only as the burn begins. */
          { ...held(400), source: "late.ks", holds: ["attitude" as const] },
          { ...held(1200), source: "late.ks" },
          { ...held(1500), source: "late.ks", holds: [], ends: true },

          held(1550),
          { ...held(1590), holds: [], ends: true },
        ],
      },
      nodeSteps,
      new Set(["kos.script"]),
    );
    expect(found.flies.map((c) => c.stepId)).toEqual(["after"]);
  });

  it("says a script flies a node it only steers", () => {
    const found = pilotFacts(
      {
        ...run([], { up: 40, orbit: 200 }),
        steps: [{ stepId: "node", covered: true, reachedAt: 100 }],
        events: [
          {
            t: 10,
            kind: "steer",
            text: "",
            source: "a.ks",
            holds: ["attitude"],
          },
        ],
      },
      [{ id: "node", kind: "burn", inputs: {} }],
      new Set(),
    );
    expect(found.flies.map((f) => f.stepId)).toEqual(["node"]);
  });

  /* The script holding the throttle from early in the flight, as one that flies it does. */
  const holding = {
    t: 5,
    kind: "throttle" as const,
    text: "",
    source: "a.ks",
    holds: ["throttle"] as const,
  };
  const error = {
    t: 50,
    kind: "error" as const,
    text: "a.ks, line 5: Tried to push Infinity into the stack.",
    source: "a.ks",
    line: 5,
    holds: [] as const,
    ends: true,
  };

  it("says an error once for a file that stops at one line on two CPUs, and each line it stops at", () => {
    const again = { ...error, t: 60 };

    const run = [
      holding,
      error,
      { ...holding, t: 55 },
      again,
      { ...holding, t: 65 },
      { ...error, t: 70, line: 9 },
    ];

    expect(facts(run).errors).toEqual([
      { stepId: "orbit", source: "a.ks", line: 5 },
      { stepId: "orbit", source: "a.ks", line: 9 },
    ]);
  });

  it("puts no error on the step in flight where the script held no control while it was flown", () => {
    const letGoAsItBegan = { ...holding, t: 40, holds: [] };

    expect(facts([error]).errors).toEqual([]);
    expect(facts([holding, letGoAsItBegan, error]).errors).toEqual([]);
  });

  it("puts the error on the step in flight where the script held a control during it and had let go", () => {
    const letGo = { ...holding, t: 45, holds: [] };

    expect(facts([holding, letGo, error]).errors).toEqual([
      { stepId: "orbit", source: "a.ks", line: 5 },
    ]);
  });

  it("puts an error a pilot names a step on there, though the step was reached before it", () => {
    expect(facts([{ ...error, t: 40.02, step: "up" }]).errors).toEqual([
      { stepId: "up", source: "a.ks", line: 5 },
    ]);
  });

  it("puts a script's error on the step the plan was in, with its file and line", () => {
    expect(facts([holding, error]).errors).toEqual([
      { stepId: "orbit", source: "a.ks", line: 5 },
    ]);
    expect(facts([holding, { ...error, t: 20 }]).errors).toEqual([
      { stepId: "up", source: "a.ks", line: 5 },
    ]);
  });

  it("calls no value the prediction does not carry an error of the script's", () => {
    expect(
      facts([holding, { ...error, unknown: true as const }]).errors,
    ).toEqual([]);
  });

  it("says a step stalls on a script's error where the script it stalls on stopped on one", () => {
    const stall = {
      t: 50,
      kind: "note" as const,
      text: "",
      step: "orbit",
      stalls: true as const,
      source: "a.ks",
    };
    expect(facts([error, stall]).stalls).toEqual([
      { stepId: "orbit", source: "a.ks", failed: true },
    ]);
  });

  it("says nothing on a step about a script that is only running, or only waiting", () => {
    const found = facts([
      { t: 0, kind: "note", text: "", source: "a.ks", holds: [] },
      { t: 50, kind: "action", text: "", source: "a.ks", waits: "target" },
      { t: 90, kind: "note", text: "", source: "a.ks", holds: [], ends: true },
    ]);
    expect(found).toEqual({
      flies: [],
      gives: [],
      waits: [],
      programs: [],
      stalls: [],
      errors: [],
    });
  });

  it("puts what a script waits for on the step that gives it, once", () => {
    const wait = (t: number) => ({
      t,
      kind: "action" as const,
      text: "",
      source: "node.ks",
      waits: "maneuver node",
      givenBy: "orbit",
    });
    expect(facts([wait(10), wait(60)]).gives).toEqual([
      { stepId: "orbit", source: "node.ks", what: "maneuver node" },
    ]);
  });

  it("says which step the plan stalls on, with the script and what it waits for", () => {
    expect(
      facts([
        {
          t: 50,
          kind: "note",
          text: "",
          step: "up",
          stalls: true,
          source: "boot/agwait.ks",
          waits: "action group 1",
        },
        {
          t: 60,
          kind: "note",
          text: "",
          step: "orbit",
          stalls: true,
          source: "boot/idle.ks",
        },
      ]).stalls,
    ).toEqual([
      { stepId: "up", source: "boot/agwait.ks", on: "action group 1" },
      { stepId: "orbit", source: "boot/idle.ks" },
    ]);
  });

  it("puts an engine that did not light at the step in flight, as the Timeline words it", () => {
    const refusals = engineRefusals(
      {
        ...run([], { boot: 30, up: 40 }),
        events: [
          { t: 10, kind: "note", text: "Engines cut" },
          {
            t: 90,
            kind: "ignition",
            text: "Propellants floating: Terrier",
          },
        ],
      },
      steps,
    );
    expect(refusals).toEqual([
      {
        stepId: "orbit",
        text: "Propellants floating: Terrier",
        t: 90,
      },
    ]);
  });

  it("reads the step in flight past an Action group step the run never reaches", () => {
    const group = {
      id: "fairing",
      kind: "action-group",
      inputs: { group: 2, when: "none" },
    };
    const refusals = engineRefusals(
      {
        ...run([], { boot: 30, up: 40 }),
        events: [
          { t: 90, kind: "ignition", text: "Propellants floating: Terrier" },
        ],
      },
      [steps[0], steps[1], group, steps[2]],
    );
    expect(refusals.map((r) => r.stepId)).toEqual(["orbit"]);
  });

  it("gives each settling step the seconds its source burned for", () => {
    const burns = settleBurns({
      events: [
        {
          t: 50,
          kind: "action",
          text: "Settle propellant: Sepratron I for 8 s",
          step: "z1",
          seconds: 8,
        },
        { t: 60, kind: "action", text: "Something else" },
        { t: 70, kind: "note", text: "n", step: "z2", seconds: 3 },
      ],
    });
    expect([...burns]).toEqual([["z1", 8]]);
  });

  it("finds none once the script has let go before the step, and holds a stretch still open to the end of the run", () => {
    expect(
      pilotFacts(
        run(
          [
            { t: 0, holds: ["throttle"] },
            { t: 30, holds: [] },
          ],
          { boot: 0, up: 40, orbit: 200 },
        ),
        steps,
        new Set(["kos.boot-file"]),
      ).flies.map((c) => c.stepId),
    ).toEqual(["up"]);
    expect(
      pilotFacts(
        run([{ t: 250, holds: ["attitude"] }], { boot: 0, up: 40, orbit: 200 }),
        steps,
        new Set(["kos.boot-file"]),
      ).flies,
    ).toEqual([]);
    expect(
      pilotFacts(
        run([{ t: 50, holds: ["attitude"] }], { boot: 0, up: 40 }),
        steps,
        new Set(["kos.boot-file"]),
      ).flies,
    ).toEqual([
      {
        stepId: "orbit",
        source: "boot/launch.ks",
        controls: ["attitude"],
        from: 50,
        to: 300,
      },
    ]);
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
      predict: (({ input }) => {
        asked.push(input);
        return new Promise(() => {});
      }) as PredictionClient["predict"],
      balance: () => Promise.resolve(undefined),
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
    setPathSource(keplerSource);
    setPlanningSteps(plan);
    const host = started();
    editorOpen(host);
    await act(async () => {
      await new Promise((done) => setTimeout(done, 0));
    });
    expect(asked.at(-1)?.models).toBeUndefined();
    host.say("test.available", true);
    await act(async () => {
      await new Promise((done) => setTimeout(done, 0));
    });
    const first = editorWire().parts.parts[0].id;
    expect(asked.at(-1)?.models).toEqual([
      { id: "test.engines", engines: [{ partId: first, groundOnly: true }] },
    ]);
    const before = asked.length;
    host.say("test.available", true);
    expect(asked).toHaveLength(before);
    host.stop();
  });

  it("is named as a gap when its Domain is here but none of its Topics are published in this scene", async () => {
    const asked: PredictionInput[] = [];
    const client: PredictionClient = {
      predict: (({ input }) => {
        asked.push(input);
        return new Promise(() => {});
      }) as PredictionClient["predict"],
      balance: () => Promise.resolve(undefined),
      full: () => Promise.resolve(undefined),
      cancel: () => {},
      dispose: () => {},
    };
    registerPredictionModel({
      id: "test.elsewhere",
      requires: "test",
      owner: { id: "test", version: "1.0.0", name: "Test Uplink" },
      deps: ["vessel.parts"],
      build: (topics) =>
        topics["vessel.parts"] ? { id: "test.elsewhere" } : null,
    });
    registerPredictionModel({
      id: "test.quiet",
      requires: "test",
      deps: ["editor.parts"],
      build: () => null,
    });
    registerPredictionModel({
      id: "test.core-own",
      deps: ["vessel.parts"],
      build: () => null,
    });
    registerPredictionModel({
      id: "test.unowned",
      requires: "test",
      deps: ["science.lab"],
      build: () => null,
    });
    setPredictionClient(client);
    setPlanningSteps(plan);
    const host = started();
    editorOpen(host);
    host.say("test.available", true);
    await act(async () => {
      await new Promise((done) => setTimeout(done, 0));
    });
    expect(asked.at(-1)?.models).toEqual([
      {
        id: "test.elsewhere",
        gaps: [
          {
            id: "nothing-to-read.test.elsewhere",
            label:
              "Test Uplink has nothing to read here, so its prediction is left out",
          },
        ],
      },
      {
        id: "test.unowned",
        gaps: [
          {
            id: "nothing-to-read.test.unowned",
            label:
              "test has nothing to read here, so its prediction is left out",
          },
        ],
      },
    ]);
    host.stop();
  });

  it("hands the resources it changes, and the marks it makes, to the sections of the pane, and takes them back when planning is reset", async () => {
    registerPredictionModel({
      id: "test.charge",
      deps: ["editor.parts"],
      build: (topics) => ({
        id: "test.charge",
        resources: (topics["editor.parts"]?.parts ?? [])
          .slice(0, 1)
          .map((p) => ({
            partId: p.id,
            resource: "ElectricCharge",
            perSecond: -1,
          })),
        conditions: [
          {
            id: "dry",
            resource: "ElectricCharge",
            atOrBelow: 1e9,
            effects: [],
            mark: "Charge low",
          },
        ],
      }),
    });
    const client = inThread();
    setPredictionClient(client);
    setPathSource(keplerSource);
    setPlanningSteps(plan);
    const seen: (ReturnType<typeof usePlanningResources> | undefined)[] = [];
    function Reader() {
      seen.push(usePlanningResources());
      return null;
    }
    render(<Reader />);
    const host = started();
    await flown(client, () => editorOpen(host));
    const series = seen.at(-1);
    /* The series is the run's turns, with its first and last moments among them. */
    expect(series?.samples.length).toBeGreaterThan(1);
    expect(Object.keys(series?.samples[0].amounts ?? {})).toEqual([
      "ElectricCharge",
    ]);
    expect(series?.marks.map((m) => m.label)).toContain("Charge low");
    /* The run falls short of the plan's last step, so the series names no end of the plan. */
    expect(series?.planEndUt).toBeUndefined();
    await act(async () => resetPlanningRun());
    expect(seen.at(-1)).toBeUndefined();
    host.stop();
    await sweptThrough();
  });

  it("keeps the moment a figure stops being known for the sections of the pane and leaves it off the Timeline", async () => {
    registerPredictionModel({
      id: "test.unread",
      deps: ["editor.parts"],
      build: (topics) => {
        const part = topics["editor.parts"]?.parts?.[0];
        return {
          id: "test.unread",
          switches: part
            ? [{ id: "lamp", partId: part.id, label: "Lamp" }]
            : [],
          resources: part
            ? [
                {
                  partId: part.id,
                  resource: "ElectricCharge",
                  perSecond: -1,
                  switch: "lamp",
                },
              ]
            : [],
        };
      },
    });
    const client = inThread();
    setPredictionClient(client);
    setPathSource(keplerSource);
    setPlanningSteps(plan);
    const seen: (ReturnType<typeof usePlanningResources> | undefined)[] = [];
    function Reader() {
      seen.push(usePlanningResources());
      return null;
    }
    render(<Reader />);
    const host = started();
    await flown(client, () => editorOpen(host));
    expect(seen.at(-1)?.marks.map((m) => m.condition)).toContain(
      "unknown.ElectricCharge",
    );
    const drawn = host.published.at(-1)?.marks ?? [];
    expect(drawn.length).toBeGreaterThan(0);
    expect(drawn.map((m) => m.label)).not.toContain("ElectricCharge not known");
    await act(async () => resetPlanningRun());
    host.stop();
    await sweptThrough();
  });

  it("says where the plan ends, the moment its last step is reached, while the series runs on past it", async () => {
    registerPredictionModel({
      id: "test.charge",
      deps: ["editor.parts"],
      build: (topics) => ({
        id: "test.charge",
        resources: (topics["editor.parts"]?.parts ?? [])
          .slice(0, 1)
          .map((p) => ({
            partId: p.id,
            resource: "ElectricCharge",
            perSecond: -1,
          })),
      }),
    });
    const client = inThread();
    setPredictionClient(client);
    setPathSource(keplerSource);
    setPlanningSteps(plan.slice(0, 1));
    const seen: (ReturnType<typeof usePlanningResources> | undefined)[] = [];
    function Reader() {
      seen.push(usePlanningResources());
      return null;
    }
    render(<Reader />);
    const host = started();
    await flown(client, () => editorOpen(host));
    const series = seen.at(-1);
    const reached = series?.marks.find((m) => m.label === "Step 1");
    expect(reached).toBeDefined();
    expect(series?.planEndUt).toBe(reached?.ut);
    expect(series?.planEndUt).toBeLessThan(
      series?.samples.at(-1)?.ut as number,
    );
    await act(async () => resetPlanningRun());
    host.stop();
    await sweptThrough();
  });

  it("is built again, and the craft flown again, once a model is registered after the editor has opened", async () => {
    const asked: PredictionInput[] = [];
    setPathSource(keplerSource);
    setPredictionClient({
      predict: (({ input }) => {
        asked.push(input);
        return new Promise(() => {});
      }) as PredictionClient["predict"],
      balance: () => Promise.resolve(undefined),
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
    await act(async () => {
      await new Promise((done) => setTimeout(done, 0));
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
      atmosphere: null,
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
      atmosphere: { depth: 70_000 },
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
      atmosphere: null,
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

const isWireParts = (
  v: unknown,
): v is { parts: { id: string; actionBindings: unknown[] }[] } =>
  typeof v === "object" && v !== null && "parts" in v && Array.isArray(v.parts);

const isFlightModel = (v: unknown): v is VesselFlightModel =>
  typeof v === "object" && v !== null && "rootPartId" in v;

/** The transfer to the Mun the stand-in provider finds for the fixture craft, planned once for every test that flies it with a node. */
let moonNode: TransferNode | false = false;
beforeAll(async () => {
  moonNode = (await transferNodeFor(kerbinAndMun() as never, PAD_UT)) ?? false;
});

describe("a craft's action groups in flight", () => {
  it("binds a module's action, such as a scanner's Stop Scan on Custom01, to the part the group fires it on", () => {
    const wire = flightWire(
      editorWire("editor-two-stage"),
      kerbinAndMun() as never,
      PAD_UT,
      { node: false },
    );
    const parts = wire["vessel.parts"];
    const model = wire["vessel.flightModel"];
    if (!isWireParts(parts) || !isFlightModel(model))
      throw new Error("the flight wire has no parts or flight model");
    const scanner = parts.parts[0];
    scanner.actionBindings = [
      {
        action: "Stop Scan",
        module: "Scanner",
        groups: ["Custom01"],
        groupsMask: 128,
      },
    ];
    const made = flightPredictionInput(
      {
        orbit: wire["vessel.orbit"] as never,
        parts: parts as never,
        model,
        stage: 0,
        bodies: kerbinAndMun() as never,
      },
      PAD_UT,
      [],
    );
    if (typeof made === "string") throw new Error(made);
    const flown = made.input.craft.parts.find((p) => p.id === scanner.id);
    expect(flown?.actions).toEqual([{ label: "Stop Scan", mask: 128 }]);
  });

  it("gives the engine the game's own name for each resource the craft carries, as the editor does", () => {
    const wire = flightWire(
      editorWire("editor-two-stage"),
      kerbinAndMun() as never,
      PAD_UT,
      { node: false },
    );
    const parts = wire["vessel.parts"];
    const model = wire["vessel.flightModel"];
    if (!isWireParts(parts) || !isFlightModel(model))
      throw new Error("the flight wire has no parts or flight model");
    const withCharge = {
      ...model,
      parts: model.parts.map((p, i) =>
        i === 0
          ? {
              ...p,
              resources: [
                ...p.resources,
                {
                  name: "ElectricCharge",
                  displayName: "Electric Charge",
                  amount: 1,
                  maxAmount: 1,
                } as never,
              ],
            }
          : p,
      ),
    };
    const made = flightPredictionInput(
      {
        orbit: wire["vessel.orbit"] as never,
        parts: parts as never,
        model: withCharge as never,
        stage: 0,
        bodies: kerbinAndMun() as never,
      },
      PAD_UT,
      [],
    );
    if (typeof made === "string") throw new Error(made);
    expect(made.input.resourceNames?.ElectricCharge).toBe("Electric Charge");
  });

  it("tells the engine whether the air of the craft's body can be breathed, as the editor does", () => {
    const wire = flightWire(
      editorWire("editor-two-stage"),
      kerbinAndMun() as never,
      PAD_UT,
      { node: false },
    );
    const parts = wire["vessel.parts"];
    const model = wire["vessel.flightModel"];
    if (!isWireParts(parts) || !isFlightModel(model))
      throw new Error("the flight wire has no parts or flight model");
    const about = (hasOxygen: boolean | null) => {
      const system = kerbinAndMun();
      const made = flightPredictionInput(
        {
          orbit: wire["vessel.orbit"] as never,
          parts: parts as never,
          model,
          stage: 0,
          bodies: {
            bodies: system.bodies.map((b) =>
              b.name === "Kerbin"
                ? { ...b, atmosphere: { ...b.atmosphere, hasOxygen } }
                : b,
            ),
          } as never,
        },
        PAD_UT,
        [],
      );
      if (typeof made === "string") throw new Error(made);
      return made.input.body.atmosphere;
    };
    expect(about(true)?.hasOxygen).toBe(true);
    expect(about(false)?.hasOxygen).toBe(false);
    expect(about(null)).toBeDefined();
    expect(about(null)?.hasOxygen).toBeUndefined();
  });
});

describe("a plan burn whose time cannot be read, in flight", () => {
  it("is put after the burns whose times are known, rather than first as though it were at the start", () => {
    const wire = flightWire(
      editorWire("editor-two-stage"),
      kerbinAndMun() as never,
      PAD_UT,
      { node: { at: 600, dv: 800 } },
    );
    const parts = wire["vessel.parts"];
    const model = wire["vessel.flightModel"];
    if (!isWireParts(parts) || !isFlightModel(model))
      throw new Error("the flight wire has no parts or flight model");
    const made = flightPredictionInput(
      {
        orbit: wire["vessel.orbit"] as never,
        parts: parts as never,
        model,
        stage: 0,
        bodies: kerbinAndMun() as never,
        maneuver: wire["vessel.maneuver"] as never,
      },
      PAD_UT,
      [
        { id: "unread", kind: "burn", inputs: {} },
        { id: "soon", kind: "burn", inputs: { at: "soon" } },
      ],
    );
    if (typeof made === "string") throw new Error(made);
    expect(made.burns).toHaveLength(1);
    expect(made.input.plan.steps.map((s) => s.id)).toEqual([
      made.burns[0].id,
      "unread",
      "soon",
    ]);
  });
});

describe("a range notice", () => {
  const gaps = [
    { id: "range.sending", label: "Sending data home is shown as a range" },
    { id: "kept", label: "Kept" },
  ];
  const sample = (low: number, high: number) => ({
    t: 0,
    amounts: { ElectricCharge: { current: low, max: 10, low, high } },
    parts: {},
  });
  const prediction = (run: { events?: unknown[]; resources?: unknown[] }) =>
    ({
      centre: 0,
      modelGaps: gaps,
      runs: [{ events: [], resources: [], ...run }],
    }) as never;

  it("is said only while some moment or amount of the prediction is drawn as a range", () => {
    const flat = prediction({ resources: [sample(3, 3)] });
    expect(drawnAsRange(flat)).toBe(false);
    expect(rangeGapsKept(flat).map((g) => g.id)).toEqual(["kept"]);
    const amounts = prediction({ resources: [sample(3, 5)] });
    expect(drawnAsRange(amounts)).toBe(true);
    expect(rangeGapsKept(amounts).map((g) => g.id)).toEqual([
      "range.sending",
      "kept",
    ]);
    const moments = prediction({ events: [{ t: 10, latestT: 40 }] });
    expect(rangeGapsKept(moments).map((g) => g.id)).toEqual([
      "range.sending",
      "kept",
    ]);
  });
});

describe("a model Topic that answers as soon as it is watched", () => {
  beforeEach(() => {
    resetPlanningRun();
    clearPredictionModels();
  });
  afterEach(() => clearPredictionModels());

  const craftInFlight = () =>
    flightWire(
      editorWire("editor-two-stage"),
      kerbinAndMun() as never,
      PAD_UT,
      {
        node: moonNode,
      },
    );
  const editorCraft = () => {
    const wire = editorWire();
    return {
      "trackingStation.bodies": kerbin(),
      "editor.craft": wire.craft,
      "editor.parts": wire.parts,
      "editor.launch": wire.launch,
      "editor.physics": wire.physics,
    };
  };

  it.each([
    ["Editor", editorCraft],
    [
      "Flight",
      () => ({
        "trackingStation.bodies": kerbinAndMun(),
        ...craftInFlight(),
      }),
    ],
  ] as const)("starts in %s and flies the craft with that model", async (scene, craft) => {
    const asked: PredictionInput[] = [];
    setPathSource(keplerSource);
    setPredictionClient({
      predict: (({ input }) => {
        asked.push(input);
        return new Promise(() => {});
      }) as PredictionClient["predict"],
      balance: () => Promise.resolve(undefined),
      full: () => Promise.resolve(undefined),
      cancel: () => {},
      dispose: () => {},
    });
    registerPredictionModel({
      id: "test.replayed",
      requires: "test",
      deps: [],
      build: () => ({ id: "test.replayed" }),
    });
    setPlanningSteps(plan);
    const held: Record<string, unknown> = {
      "spaceCenter.scene": { scene },
      "test.available": true,
      ...craft(),
    };
    const source = getModeSource("planning");
    if (!source) throw new Error("planning has no source");
    const stop = source.start({
      inputs: {},
      watch: (topic, onValue) => {
        if (topic in held) onValue(held[topic], PAD_UT, true);
        return () => {};
      },
      publish: () => undefined,
    });
    await act(async () => {
      await new Promise((done) => setTimeout(done, 0));
    });
    expect(asked[0]?.models?.map((m) => m.id)).toEqual(["test.replayed"]);
    stop();
  });
});

describe("the planning mode's source in flight", () => {
  let host: ReturnType<typeof started> | undefined;
  beforeEach(() => {
    host?.stop();
    host = undefined;
    resetPlanningRun();
    setPathSource(keplerSource);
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
        node: node ? moonNode : false,
      },
    );

  /** A client that keeps each request it is asked and flies nothing, for what the flight hands the prediction. */
  const asking = () => {
    const requests: PredictionRequest[] = [];
    const client = {
      ...inThread(),
      predict(request: PredictionRequest) {
        requests.push(request);
        return Promise.resolve(undefined);
      },
      idle: () => Promise.resolve(),
    };
    return { client, requests };
  };
  const underFar = () => {
    const wire = craftInOrbit(false);
    const model = wire["vessel.flightModel"];
    return {
      ...wire,
      "vessel.flightModel":
        typeof model === "object" && model !== null
          ? { ...model, aerodynamics: "test-far" }
          : model,
    };
  };

  /*
   * The game works a stock node's ignition time out of a stage Δv that flickers
   * in its last digit, so a flight restarted for it never finishes. Only a node
   * with no patches is lit at its ignition time.
   */
  it.each([
    ["a stock node, which the flight centres on its time", [{}], 1],
    ["a node its planner integrates, lit at its ignition", [], 2],
  ])("asks for a flight again when the ignition time moves only for %s", async (_, patches, flights) => {
    host = started("Flight");
    const { client, requests } = asking();
    setPredictionClient(client);
    setPlanningSteps(plan);
    render(<Screen />);
    const wire = craftInOrbit();
    const maneuver = wire["vessel.maneuver"];
    const lit = (ignitionUt: number) => ({
      ...maneuver,
      nodes: maneuver.nodes.map((n) => ({ ...n, ignitionUt, patches })),
    });
    const ignitionUt = Number(maneuver.nodes[0]?.ut) - 20;
    await flown(client as never, () =>
      flying(host as never, { ...wire, "vessel.maneuver": lit(ignitionUt) }),
    );
    await flown(client as never, () =>
      host?.say("vessel.maneuver", lit(ignitionUt + 1e-6)),
    );
    expect(requests).toHaveLength(flights);
  });

  it("flies a craft the game flies with a mod's aerodynamics by that mod's aero model, as the editor does", async () => {
    clearAeroModels();
    registerAeroModel({
      id: "test-far",
      module: { url: "blob:test-far", export: "far" },
      deps: [],
      data: () => ({ value: { tables: "the vessel's" } }),
    });
    host = started("Flight");
    const { client, requests } = asking();
    setPredictionClient(client);
    setPlanningSteps(plan);
    render(<Screen />);
    await flown(client as never, () => flying(host as never, underFar()));
    expect(requests.at(-1)?.aero).toEqual({
      module: { url: "blob:test-far", export: "far" },
      data: { tables: "the vessel's" },
    });
    await act(async () => clearAeroModels());
  });

  it("predicts once an aero model's data arrives after the craft, and again when the data changes", async () => {
    clearAeroModels();
    registerAeroModel({
      id: "test-far",
      module: { url: "blob:test-far", export: "far" },
      deps: ["test.aeroTables" as never],
      data: (topics) => {
        const tables = (topics as Record<string, unknown>)["test.aeroTables"];
        return tables ? { value: tables } : null;
      },
    });
    host = started("Flight");
    const { client, requests } = asking();
    setPredictionClient(client);
    setPlanningSteps(plan);
    render(<Screen />);
    await flown(client as never, () => flying(host as never, underFar()));
    expect(requests).toHaveLength(0);
    expect(screen.getByTestId("status").textContent).toBe("unsupported");

    await flown(client as never, () =>
      host?.say("test.aeroTables", { built: 1 }),
    );
    expect(requests.at(-1)?.aero?.data).toEqual({ built: 1 });

    await flown(client as never, () =>
      host?.say("test.aeroTables", { built: 2 }),
    );
    expect(requests.at(-1)?.aero?.data).toEqual({ built: 2 });
    await act(async () => clearAeroModels());
  });

  it("says no aero model flies the craft when none is registered for its aerodynamics", async () => {
    clearAeroModels();
    host = started("Flight");
    const { client, requests } = asking();
    setPredictionClient(client);
    setPlanningSteps(plan);
    render(<Screen />);
    await flown(client as never, () => flying(host as never, underFar()));
    expect(requests).toHaveLength(0);
    expect(screen.getByTestId("status").textContent).toBe("unsupported");
  });

  describe("while the game is in on-rails time warp", () => {
    const warp = (rate: number, mode = WarpMode.High) => ({
      warpRate: rate,
      warpRateIndex: rate > 1 ? 3 : 0,
      warpMode: mode,
      paused: false,
    });
    const timelineWords = (h: NonNullable<typeof host>) =>
      h.published.at(-1)?.noTimeline;

    it("starts no round, and says so in place of an empty Timeline", async () => {
      host = started("Flight");
      const { client, requests } = asking();
      setPredictionClient(client);
      setPlanningSteps(plan);
      render(<Screen />);
      await flown(client as never, () => host?.say("time.warp", warp(10)));
      await flown(client as never, () => flying(host as never));
      expect(requests).toHaveLength(0);
      expect(timelineWords(host as never)).toBe("Paused in time warp");
      expect(screen.getByTestId("held").textContent).toBe("held");
    });

    it("starts the round when warp drops to real time", async () => {
      host = started("Flight");
      const { client, requests } = asking();
      setPredictionClient(client);
      setPlanningSteps(plan);
      render(<Screen />);
      await flown(client as never, () => host?.say("time.warp", warp(10)));
      await flown(client as never, () => flying(host as never));
      await flown(client as never, () => host?.say("time.warp", warp(1)));
      expect(requests).toHaveLength(1);
      expect(screen.getByTestId("held").textContent).toBe("free");
      expect(timelineWords(host as never)).not.toBe("Paused in time warp");
    });

    it("does not hold for physics warp", async () => {
      host = started("Flight");
      const { client, requests } = asking();
      setPredictionClient(client);
      setPlanningSteps(plan);
      render(<Screen />);
      await flown(client as never, () =>
        host?.say("time.warp", warp(4, WarpMode.Low)),
      );
      await flown(client as never, () => flying(host as never));
      expect(requests).toHaveLength(1);
      expect(screen.getByTestId("held").textContent).toBe("free");
    });

    it("keeps the run on show, and starts a fresh round when warp ends", async () => {
      host = started("Flight");
      const client = inThread();
      setPredictionClient(client);
      setPlanningSteps(plan);
      render(<Screen />);
      await flown(client, () => flying(host as never));
      await sweptThrough();
      expect(screen.getByTestId("status").textContent).toBe("ready");
      const flownBefore = client.flownAgain.length;

      await flown(client, () => host?.say("time.warp", warp(100)));
      expect(screen.getByTestId("status").textContent).toBe("ready");
      expect(screen.getByTestId("held").textContent).toBe("held");

      await flown(client, () => host?.say("time.warp", warp(1)));
      await sweptThrough();
      expect(screen.getByTestId("status").textContent).toBe("ready");
      expect(screen.getByTestId("held").textContent).toBe("free");
      expect(client.flownAgain.length).toBeGreaterThanOrEqual(flownBefore);
    });
  });

  /** Says the flight Topics a recorded craft sent standing on the pad, each valid at the game time it was recorded at. */
  const onThePad = (h: ReturnType<typeof started>) => {
    const { ut, wire } = padWire(editorWire("editor-two-stage"));
    h.say("trackingStation.bodies", kerbinAndMun());
    for (const [topic, payload] of Object.entries(wire))
      h.watchers.get(topic)?.(payload, ut, true);
  };
  const toClear: PlanStep[] = [
    {
      id: "up",
      kind: "launch",
      inputs: { heading: value("°", 90), clearAltitude: value("m", 5_000) },
    },
  ];

  it("starts a craft standing on the pad at rest, where the game reports it before launch", async () => {
    host = started("Flight");
    const { client, requests } = asking();
    setPredictionClient(client);
    setPlanningSteps(toClear);
    render(<Screen />);
    await flown(client as never, () => onThePad(host as never));
    expect(requests.at(-1)?.input.start?.resting).toBe(true);
  });

  it("starts a craft in orbit as flying, not at rest", async () => {
    host = started("Flight");
    const { client, requests } = asking();
    setPredictionClient(client);
    setPlanningSteps(plan);
    render(<Screen />);
    await flown(client as never, () =>
      flying(host as never, craftInOrbit(false)),
    );
    expect(requests.at(-1)?.input.start).toBeDefined();
    expect(requests.at(-1)?.input.start?.resting).toBeUndefined();
  });

  it("flies the launch a plan opens with from a craft standing on the pad, so the craft climbs and the step is reached", async () => {
    host = started("Flight");
    const client = inThread();
    setPredictionClient(client);
    setPlanningSteps(toClear);
    let reading: ReturnType<typeof usePlanningRun> | undefined;
    function Reading() {
      reading = usePlanningRun();
      return null;
    }
    render(<Reading />);
    await flown(client, () => onThePad(host as never));
    await waitFor(() => expect(reading?.status).toBe("ready"), {
      timeout: 60_000,
    });
    const main =
      reading?.status === "ready" ? reading.prediction.runs[0] : undefined;
    expect(main?.apex.altitude).toBeGreaterThan(5_000);
    expect(
      main?.steps.find((s) => s.stepId === "up")?.reachedAt,
    ).toBeGreaterThan(1);
    expect(main?.outcome.t).toBeGreaterThan(30);
  }, 60_000);

  /**
   * Flies a craft with an antenna from the pad in flight, beside one ground
   * station, under a comms model that carries every link from the craft named
   * by its own id and can say nothing of any other end. The model's input is
   * whatever `test.network` last said.
   */
  const flownWithComms = async () => {
    clearCommsModels();
    const editor = editorWire("editor-two-stage");
    editor.parts.parts[0].modules = [
      ...editor.parts.parts[0].modules,
      "ModuleDataTransmitter",
    ];
    const { ut, wire } = padWire(editor);
    const craftId = `vessel:${String(wire["vessel.identity"].vesselId)}`;
    const own = `data:text/javascript,${encodeURIComponent(
      `export const model={id:'test.own',configure:()=>({linkAt:(from)=>from.id===${JSON.stringify(craftId)}?{known:true,connected:true}:{known:false}})};`,
    )}`;
    registerCommsModel({
      id: "test.own",
      module: { url: own, export: "model" },
      deps: ["test.network" as never],
      data: (topics) => {
        const network = (topics as Record<string, unknown>)["test.network"];
        return network === undefined ? null : { value: network };
      },
    });
    host = started("Flight");
    const client = inThread();
    setPredictionClient(client);
    setPlanningSteps(toClear);
    render(<Screen />);
    await flown(client, () => {
      const h = host as ReturnType<typeof started>;
      h.say("test.network", { linkOrderUt: 1 });
      h.say("trackingStation.bodies", kerbinAndMun());
      h.say("comms.occlusion", {
        modelId: "commnet",
        modelName: "CommNet",
        bodies: [
          {
            index: 1,
            name: "Kerbin",
            radiusMeters: 600_000,
            hasAtmosphere: true,
            occludingRadiusMeters: 600_000,
          },
        ],
      });
      h.say("comms.groundStations", {
        stations: [
          {
            id: "ksc",
            name: "KSC",
            bodyName: "Kerbin",
            latitude: -0.1,
            longitude: -74.5,
            altitude: 0,
          },
        ],
      });
      for (const [topic, payload] of Object.entries(wire))
        h.watchers.get(topic)?.(payload, ut, true);
    });
    await waitFor(
      () => expect(screen.getByTestId("status").textContent).toBe("ready"),
      { timeout: 60_000 },
    );
    await sweptThrough();
  };

  it("sweeps the flight for contact, asking the comms model about the craft by its own id", async () => {
    await flownWithComms();
    expect(screen.getByTestId("contacts").textContent).toBe("ready:in");
    await act(async () => clearCommsModels());
  }, 60_000);

  it("keeps the flight's contacts while the game's network moves on, as links form and close", async () => {
    await flownWithComms();
    expect(screen.getByTestId("contacts").textContent).toBe("ready:in");
    const asked = sweeper.asked();
    for (const linkOrderUt of [2, 3, 4]) {
      await act(async () => {
        host?.say("test.network", { linkOrderUt });
        await new Promise((r) => setTimeout(r, 0));
      });
      await sweptThrough();
    }
    /* A sweep asked for again would leave the contacts unset until it is back. */
    expect(sweeper.asked()).toBe(asked);
    expect(screen.getByTestId("contacts").textContent).toBe("ready:in");
    await act(async () => clearCommsModels());
  }, 60_000);

  /* With no words in its place the whole Timeline bar goes, and the control that leaves Planning with it. */
  it("says there is no simulated run on the Timeline where the run ended at the moment it began", async () => {
    host = started("Flight");
    const real = inThread();
    const atOnce = (p: Prediction<FramedRun>): Prediction<FramedRun> => ({
      ...p,
      runs: p.runs.map((r) => ({
        ...r,
        outcome: { kind: "flying" as const, t: 0 },
        resources: [],
      })),
    });
    const client = {
      ...real,
      predict: async (request: FramedRequest) => {
        const answer = await real.predict({
          ...request,
          onPartial: request.onPartial
            ? (p: Prediction<FramedRun>) => request.onPartial?.(atOnce(p))
            : undefined,
        } as never);
        return answer && atOnce(answer as Prediction<FramedRun>);
      },
    };
    setPredictionClient(client as never);
    setPlanningSteps(toClear);
    let reading: ReturnType<typeof usePlanningRun> | undefined;
    function Reading() {
      reading = usePlanningRun();
      return null;
    }
    render(<Reading />);
    await flown(client as never, () => onThePad(host as never));
    await waitFor(() => expect(reading?.status).toBe("ready"), {
      timeout: 60_000,
    });
    const last = host.published.at(-1);
    expect(last?.endUt).toBe(last?.startUt);
    expect(last?.noTimeline).toBe("No simulated run");
  }, 60_000);

  it("shows the last prediction of the craft while it is predicted again after planning was left", async () => {
    host = started("Flight");
    const client = inThread();
    setPredictionClient(client);
    setPlanningSteps(toClear);
    let reading: ReturnType<typeof usePlanningRun> | undefined;
    function Reading() {
      reading = usePlanningRun();
      return null;
    }
    render(<Reading />);
    await flown(client, () => onThePad(host as never));
    await waitFor(() => expect(reading?.status).toBe("ready"), {
      timeout: 60_000,
    });
    const shown = host.published.at(-1);
    await act(async () => host?.stop());

    const again = asking();
    await act(async () => {
      setPredictionClient(again.client);
      host = started("Flight");
    });
    await flown(again.client as never, () => onThePad(host as never));
    expect(again.requests.length).toBeGreaterThan(0);
    expect(reading?.status).toBe("ready");
    expect(host.published.at(-1)?.noTimeline).toBeUndefined();
    expect(host.published.at(-1)?.endUt).toBe(shown?.endUt);
  }, 60_000);

  it("lets go of a prediction past the most it holds when planning is left, and shows none while the craft is predicted again", async () => {
    host = started("Flight");
    const client = inThread();
    setPredictionClient(client);
    setPlanningSteps(toClear);
    setParkedMost(1_000);
    let reading: ReturnType<typeof usePlanningRun> | undefined;
    function Reading() {
      reading = usePlanningRun();
      return null;
    }
    render(<Reading />);
    await flown(client, () => onThePad(host as never));
    await waitFor(() => expect(reading?.status).toBe("ready"), {
      timeout: 60_000,
    });
    await act(async () => host?.stop());

    const again = asking();
    await act(async () => {
      setPredictionClient(again.client);
      host = started("Flight");
    });
    await flown(again.client as never, () => onThePad(host as never));
    expect(again.requests.length).toBeGreaterThan(0);
    expect(reading?.status).not.toBe("ready");
  }, 60_000);

  it("predicts again when a craft at rest leaves the ground", async () => {
    host = started("Flight");
    const { client, requests } = asking();
    setPredictionClient(client);
    setPlanningSteps(toClear);
    render(<Screen />);
    await flown(client as never, () => onThePad(host as never));
    const before = requests.length;
    const { ut, wire } = padWire(editorWire("editor-two-stage"));
    await flown(client as never, () =>
      host?.watchers.get("vessel.identity")?.(
        { ...wire["vessel.identity"], situation: Situation.Flying },
        ut,
        true,
      ),
    );
    expect(requests.length).toBeGreaterThan(before);
    expect(requests.at(-1)?.input.start?.resting).toBeUndefined();
  });

  it("starts the run from the throttle the craft holds, as the game reports it, for a model that holds it", async () => {
    clearPredictionModels();
    registerPredictionModel({
      id: "test.hold",
      deps: [],
      build: () => ({
        id: "test.hold",
        controlRules: [
          {
            id: "hold",
            units: [],
            throttleHeld: true,
            words: {
              locked: "No control",
              axialOnly: "Axial only",
              overLimit: "over",
              noUnits: "none",
              outOfRange: "out",
            },
          },
        ],
      }),
    });
    host = started("Flight");
    const { client, requests } = asking();
    setPredictionClient(client);
    setPlanningSteps(plan);
    render(<Screen />);
    await flown(client as never, () => {
      flying(host as never, craftInOrbit(false));
      host?.say("vessel.control", { throttle: value("ratio", 0.4) });
    });
    expect(requests.at(-1)?.input.start?.throttle).toBe(0.4);
    await act(async () => clearPredictionModels());
  });

  it("hands the prediction the pilot an Uplink registered for the plan's steps", async () => {
    clearPilots();
    registerPilot({
      id: "test.ascent",
      steps: ["launch"],
      module: { url: "blob:test-ascent", export: "ascent" },
      deps: [],
      settings: () => ({ fromThe: "vessel" }),
    });
    host = started("Flight");
    const { client, requests } = asking();
    setPredictionClient(client);
    setPlanningSteps(plan);
    render(<Screen />);
    await flown(client as never, () =>
      flying(host as never, craftInOrbit(false)),
    );
    expect(requests.at(-1)?.pilot).toEqual({
      url: "blob:test-ascent",
      export: "ascent",
    });
    expect(requests.at(-1)?.pilotSettings).toEqual({ fromThe: "vessel" });
    await act(async () => clearPilots());
  });

  it("watches the craft as it flies, and nothing of the editor", () => {
    host = started("Flight");
    expect([...host.watchers.keys()].sort()).toEqual([
      "comms.groundStations",
      "comms.occlusion",
      "comms.stockModel",
      "spaceCenter.scene",
      "time.warp",
      "trackingStation.bodies",
      "trackingStation.catalog",
      "vessel.attitude",
      "vessel.control",
      "vessel.flightModel",
      "vessel.identity",
      "vessel.maneuver",
      "vessel.orbit",
      "vessel.parts",
      "vessel.structure",
    ]);
  });

  it("lights a plan's constant-thrust burn at its mission time, counted from the craft's launch", async () => {
    host = started("Flight");
    const client = inThread();
    setPredictionClient(client);
    setPathSource(keplerSource);
    setPlanningSteps([
      {
        id: "plan-burn",
        kind: "burn",
        /* Launch was 1,800 s before the reading, so T+2,400 is 600 s on from it. */
        inputs: {
          at: value("s", 2_400),
          prograde: value("m/s", 100),
          normal: value("m/s", 0),
          radial: value("m/s", 0),
          constant: 1,
          fixed: 1,
        },
      },
    ]);
    render(<Screen />);
    await flown(client, () => flying(host as never, craftInOrbit(false)));
    const lit = host.published
      .at(-1)
      ?.marks?.find((m) => m.label === "Fixed Δv burn 1");
    expect(lit?.ut).toBeGreaterThanOrEqual(PAD_UT + 600);
    expect(lit?.ut).toBeLessThan(PAD_UT + 602);
  });

  it("flies a plan step's node once, with the node's own time and Δv", async () => {
    host = started("Flight");
    const client = inThread();
    setPredictionClient(client);
    setPathSource(keplerSource);
    setPlanningSteps([
      {
        id: "maneuver-3",
        kind: "burn",
        /* The step's own figures are stale: the node was moved since, and the node's stand. */
        inputs: {
          at: value("s", 0),
          prograde: value("m/s", 1),
          normal: value("m/s", 0),
          radial: value("m/s", 0),
          node: "fixture-node-1",
        },
      },
    ]);
    render(<Screen />);
    await flown(client, () => flying(host as never));
    const labels = host.published.at(-1)?.marks?.map((m) => m.label) ?? [];
    expect(labels.filter((l) => l === "Fixed Δv burn 1")).toHaveLength(1);
    expect(labels).not.toContain("Fixed Δv burn 2");
    expect(labels).toContain("Enter Mun SOI");
  });

  it("lights a step's node at the ignition its planner states, when the planner gives its Δv in another basis", async () => {
    host = started("Flight");
    const client = inThread();
    setPredictionClient(client);
    setPathSource(keplerSource);
    setPlanningSteps([
      {
        id: "maneuver-3",
        kind: "burn",
        inputs: {
          at: value("s", 0),
          prograde: value("m/s", 100),
          normal: value("m/s", 0),
          radial: value("m/s", 0),
          node: "integrated:0",
        },
      },
    ]);
    const wire = craftInOrbit(false);
    const integrated = {
      ...wire,
      "vessel.maneuver": {
        ...wire["vessel.maneuver"],
        planner: "integrated",
        nodes: [
          {
            id: "integrated:0",
            ut: PAD_UT + 610,
            ignitionUt: PAD_UT + 600,
            cutoffUt: PAD_UT + 620,
            frame: ManeuverFrame.Unknown,
            dvRadial: 100,
            dvNormal: 0,
            dvPrograde: 0,
            dvTotal: 100,
            patches: [],
          },
        ],
      },
    };
    render(<Screen />);
    await flown(client, () => flying(host as never, integrated));
    const lit = host.published
      .at(-1)
      ?.marks?.find((m) => m.label === "Fixed Δv burn 1");
    expect(lit?.ut).toBeGreaterThanOrEqual(PAD_UT + 600);
    expect(lit?.ut).toBeLessThan(PAD_UT + 602);
  });

  it("flies a node its planner integrates, lit at the ignition it states, and names the craft and the node in its frames", async () => {
    host = started("Flight");
    const client = inThread();
    setPredictionClient(client);
    setPathSource(keplerSource);
    const wire = craftInOrbit(false);
    const integrated = {
      ...wire,
      "vessel.maneuver": {
        ...wire["vessel.maneuver"],
        planner: "integrated",
        nodes: [
          {
            id: "integrated:0",
            ut: PAD_UT + 610,
            ignitionUt: PAD_UT + 600,
            cutoffUt: PAD_UT + 620,
            frame: ManeuverFrame.RadialNormalPrograde,
            dvRadial: 0,
            dvNormal: 0,
            dvPrograde: 100,
            dvTotal: 100,
            /* A planner that integrates states no patch chain. */
            patches: [],
          },
        ],
      },
    };
    render(<Screen />);
    await flown(client, () => flying(host as never, integrated));
    const last = host.published.at(-1);
    const lit = last?.marks?.find((m) => m.label === "Fixed Δv burn 1");
    expect(lit?.ut).toBeGreaterThanOrEqual(PAD_UT + 600);
    expect(lit?.ut).toBeLessThan(PAD_UT + 602);
    const [identity] = framesOf(last, "vessel.identity");
    expect(identity.payload).toMatchObject({ vesselId: "fixture" });
    const [maneuver] = framesOf(last, "vessel.maneuver");
    expect(
      (maneuver.payload as { nodes: { id: string }[] }).nodes.map((n) => n.id),
    ).toEqual(["integrated:0"]);
  });

  /*
   * The node as a game running an n-body planner sent it before that planner's
   * Uplink published burns in stock's basis: the 860 m/s tangent burn in the first slot under
   * an unnamed frame, lit 0.42 s before its half-Δv instant, no patch chain.
   * Moved to this craft's clock, 600 s ahead.
   */
  const recordedIntegratedNode = (stock: boolean) => ({
    id: "nbody:0",
    ut: PAD_UT + 600.42070901475,
    ignitionUt: PAD_UT + 600,
    cutoffUt: PAD_UT + 600.8233694528,
    frame: stock ? ManeuverFrame.RadialNormalPrograde : ManeuverFrame.Unknown,
    dvRadial: stock ? 0 : 860,
    dvNormal: 0,
    dvPrograde: stock ? 860 : 0,
    dvTotal: 860,
    patches: [],
  });
  const withNode = (node: ReturnType<typeof recordedIntegratedNode>) => {
    const wire = craftInOrbit(false);
    return {
      ...wire,
      "vessel.maneuver": {
        ...wire["vessel.maneuver"],
        planner: "nbody",
        nodes: [node],
      },
    };
  };

  it("names the craft and keeps a recorded n-body node in its frames, and flies no burn whose basis it cannot read", async () => {
    host = started("Flight");
    const client = inThread();
    setPredictionClient(client);
    setPathSource(keplerSource);
    render(<Screen />);
    await flown(client, () =>
      flying(host as never, withNode(recordedIntegratedNode(false))),
    );
    const last = host.published.at(-1);
    expect(last?.marks?.map((m) => m.label)).not.toContain("Fixed Δv burn 1");
    expect(framesOf(last, "vessel.identity")[0]?.payload).toMatchObject({
      vesselId: "fixture",
    });
    const [maneuver] = framesOf(last, "vessel.maneuver");
    expect(
      (maneuver.payload as { nodes: { id: string }[] }).nodes.map((n) => n.id),
    ).toEqual(["nbody:0"]);
  });

  it("flies the recorded n-body node once its Uplink gives it in stock's basis, lit at the planner's ignition", async () => {
    host = started("Flight");
    const client = inThread();
    setPredictionClient(client);
    setPathSource(keplerSource);
    render(<Screen />);
    await flown(client, () =>
      flying(host as never, withNode(recordedIntegratedNode(true))),
    );
    const last = host.published.at(-1);
    const lit = last?.marks?.find((m) => m.label === "Fixed Δv burn 1");
    expect(lit?.ut).toBeGreaterThanOrEqual(PAD_UT + 600);
    expect(lit?.ut).toBeLessThan(PAD_UT + 602);
    /* A burn ending is under way, not a state to act on, so it has no mark. */
    expect(last?.marks?.map((m) => m.label)).not.toContain(
      "Fixed Δv burn 1 done",
    );
  });

  it("does not fly a step's burn again once its time has passed, whether its node was removed or is still listed", async () => {
    /* Launch was 1,800 s before the reading, so T+1,000 is 800 s ago. */
    const done = {
      id: "maneuver-3",
      kind: "burn",
      inputs: {
        at: value("s", 1_000),
        prograde: value("m/s", 100),
        normal: value("m/s", 0),
        radial: value("m/s", 0),
        node: "flown",
      },
    };
    for (const listed of [false, true]) {
      const client = inThread();
      await act(async () => {
        host?.stop();
        resetPlanningRun();
        host = started("Flight");
        setPredictionClient(client);
        setPathSource(keplerSource);
        setPlanningSteps([done]);
      });
      if (host === undefined) throw new Error("no host started");
      const wire = craftInOrbit(false);
      const flight = listed
        ? {
            ...wire,
            "vessel.maneuver": {
              ...wire["vessel.maneuver"],
              nodes: [
                {
                  id: "flown",
                  ut: PAD_UT - 800,
                  ignitionUt: null,
                  cutoffUt: null,
                  frame: ManeuverFrame.RadialNormalPrograde,
                  dvRadial: 0,
                  dvNormal: 0,
                  dvPrograde: 100,
                  dvTotal: 100,
                  patches: [],
                },
              ],
            },
          }
        : wire;
      render(<Screen />);
      await flown(client, () => flying(host as never, flight));
      expect(host.published.at(-1)?.marks?.map((m) => m.label)).not.toContain(
        "Fixed Δv burn 1",
      );
    }
  });

  it("predicts from where the craft is now, burns its manoeuvre node and passes into the Mun's sphere of influence", async () => {
    host = started("Flight");
    const client = inThread();
    setPredictionClient(client);
    setPathSource(keplerSource);
    render(<Screen />);
    await flown(client, () => flying(host as never));
    expect(screen.getByTestId("status").textContent).toBe("ready");
    const last = host.published.at(-1);
    expect(last?.startUt).toBe(PAD_UT);
    expect(last?.endUt).toBeGreaterThan(PAD_UT + 3_600);
    /* T+ counts from the craft's own launch, not from where the prediction starts. */
    expect(last?.launchUt).toBe(PAD_UT - 1_800);
    expect(last?.marks?.map((m) => m.label)).toEqual(
      expect.arrayContaining(["Fixed Δv burn 1", "Enter Mun SOI"]),
    );
    /* Passing a periapsis is no mark: entering and leaving the sphere are. */
    expect(last?.marks?.map((m) => m.label)).toContain("Leave Mun SOI");
    expect(last?.marks?.some((m) => m.label.startsWith("Mun periapsis"))).toBe(
      false,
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
    setPathSource(keplerSource);
    render(<Screen />);
    const wire = craftInOrbit();
    await flown(client, () => flying(host as never, wire));
    const asked = client.asked;

    await flown(client, () =>
      host?.say("vessel.orbit", {
        ...wire["vessel.orbit"],
        meanAnomalyAtEpoch: 0.05,
      }),
    );
    expect(client.asked).toBe(asked);

    const plan = wire["vessel.maneuver"];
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

  it("plans from a later moment the operator sets, coasting there first, and marks it", async () => {
    host = started("Flight");
    const client = inThread();
    setPredictionClient(client);
    setPathSource(keplerSource);
    render(<Screen />);
    await flown(client, () => flying(host as never, craftInOrbit(false)));
    const before = client.asked;
    await flown(client, () => setPlanningFrom(PAD_UT + 5_000));
    expect(client.asked).toBe(before + 1);
    const last = host.published.at(-1);
    expect(last?.startUt).toBe(PAD_UT);
    expect(last?.marks).toContainEqual({
      ut: PAD_UT + 5_000,
      label: "Plan from",
    });
    expect((last?.endUt ?? 0) - PAD_UT).toBeGreaterThan(5_000);
  });

  it("with no node, follows the craft round the orbit it is on", async () => {
    host = started("Flight");
    const client = inThread();
    setPredictionClient(client);
    setPathSource(keplerSource);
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

function Ground() {
  const landing = usePlanningLanding();
  const ground = landing?.ground;
  return (
    <>
      <output data-testid="ground">
        {ground
          ? `${Math.round(ground.altitude)} ${ground.basis} ${ground.source ?? ""}`.trim()
          : "none"}
      </output>
      <output data-testid="down">{landing?.touchdown?.t.toFixed(0)}</output>
    </>
  );
}

/** Does `change` and lets every prediction that follows from it fly out, the second flight down to the ground included. */
const flownToGround = (
  client: ReturnType<typeof inThread>,
  change: () => void,
) => {
  const over = outlived();
  return act(async () => {
    change();
    for (
      let asked = -1, swept = -1;
      (asked !== client.asked || swept !== sweeper.asked()) && !over();
    ) {
      asked = client.asked;
      swept = sweeper.asked();
      await client.idle();
      await sweeper.idle();
      await new Promise((r) => setTimeout(r, 0));
    }
  });
};

const launchOnly: PlanStep[] = [plan[0]];

describe("the ground a planned flight comes down on", () => {
  beforeEach(() => {
    host?.stop();
    host = undefined;
    resetPlanningRun();
  });
  let host: ReturnType<typeof started> | undefined;

  it("is assumed to be sea level when nothing gives its height", async () => {
    host = started();
    const client = inThread();
    setPredictionClient(client);
    setPathSource(keplerSource);
    setPlanningSteps(launchOnly);
    render(<Ground />);
    await flownToGround(client, () => editorOpen(host as never));
    expect(screen.getByTestId("ground").textContent).toBe("0 assumed");
    expect(client.asked).toBe(1);
  });

  it("is asked for once every run has come down, and the runs are flown again down to it", async () => {
    host = started();
    const client = inThread();
    setPredictionClient(client);
    setPathSource(keplerSource);
    setPlanningSteps(launchOnly);
    render(<Ground />);
    await flownToGround(client, () => editorOpen(host as never));
    const atSea = Number(screen.getByTestId("down").textContent);

    const asks: { body: string; points: number }[] = [];
    await flownToGround(client, () =>
      setTerrainSource({
        label: "terrain",
        heights: async (body, points) => {
          asks.push({ body, points: points.length });
          return points.map(() => 400);
        },
      }),
    );
    expect(asks).toEqual([{ body: "Kerbin", points: 17 }]);
    /* The flight before the ground is known is the one already flown, so only the flight down to the ground is asked of the worker. */
    expect(client.asked).toBe(2);
    expect(screen.getByTestId("ground").textContent).toBe(
      "400 terrain terrain",
    );
    expect(Number(screen.getByTestId("down").textContent)).toBeLessThan(atSea);
  });

  it("keeps the first flight, and logs why, when the flight down to the ground fails", async () => {
    host = started();
    const client = inThread();
    const fly = client.predict;
    client.predict = ((request: Parameters<typeof fly>[0]) =>
      request.runs
        ? Promise.reject(new Error("the engine broke"))
        : fly.call(client, request)) as typeof client.predict;
    setPredictionClient(client);
    setPathSource(keplerSource);
    setTerrainSource({
      label: "terrain",
      heights: async (_, points) => points.map(() => 400),
    });
    setPlanningSteps(launchOnly);
    const failures = failuresLogged();
    render(<Ground />);
    await act(async () => editorOpen(host as never));
    await waitFor(() => expect(failures.seen).toHaveLength(1), {
      timeout: 20_000,
    });
    expect(failures.end()).toEqual([
      { pass: "ground", error: "the engine broke" },
    ]);
    await waitFor(() =>
      expect(screen.getByTestId("ground").textContent).toBe("0 assumed"),
    );
    await act(async () => {});
  });

  it("flies again only the runs that come down on ground above sea level, and keeps the first flight of the rest", async () => {
    host = started();
    const client = inThread();
    setPredictionClient(client);
    setPathSource(keplerSource);
    setPlanningSteps(launchOnly);
    render(<Ground />);
    await flownToGround(client, () => editorOpen(host as never));
    let place = 0;
    await flownToGround(client, () =>
      setTerrainSource({
        label: "terrain",
        heights: async (_, points) => points.map(() => (place++ % 2 ? 0 : 400)),
      }),
    );
    expect(client.asked).toBe(2);
    expect(client.runsAsked[0]).toBeUndefined();
    expect(client.runsAsked[1]).toEqual([0, 2, 4, 6, 8, 10, 12, 14, 16]);
  });

  it("shows a plan changed and changed back from what it flew, the flight down to the ground included, asking the worker nothing", async () => {
    host = started();
    const client = inThread();
    setPredictionClient(client);
    setPathSource(keplerSource);
    setTerrainSource({
      label: "terrain",
      heights: async (_, points) => points.map(() => 400),
    });
    setPlanningSteps(launchOnly);
    render(<Ground />);
    await flownToGround(client, () => editorOpen(host as never));
    expect(client.asked).toBe(2);
    const turned: PlanStep[] = [
      {
        ...launchOnly[0],
        inputs: { ...launchOnly[0].inputs, heading: value("°", 90) },
      },
    ];
    await flownToGround(client, () => setPlanningSteps(turned));
    expect(client.asked).toBe(4);
    await flownToGround(client, () => setPlanningSteps(launchOnly));
    expect(client.asked).toBe(4);
    expect(screen.getByTestId("ground").textContent).toBe(
      "400 terrain terrain",
    );
  });

  describe("with a pilot that asks the game while it flies", () => {
    let bootFile = "a";
    const turned: PlanStep[] = [
      {
        ...launchOnly[0],
        inputs: { ...launchOnly[0].inputs, heading: value("°", 90) },
      },
    ];
    const withPilot = (relayKey?: () => string | null) => {
      clearPilots();
      registerPilot({
        id: "test.boot",
        steps: ["launch"],
        module: { url: "blob:test-boot", export: "boot" },
        deps: [],
        settings: () => ({}),
        relay: async () => ({ bootFile }),
        ...(relayKey ? { relayKey } : {}),
      });
    };
    let view: ReturnType<typeof render> | undefined;
    afterEach(() => {
      view?.unmount();
      view = undefined;
      clearPilots();
    });

    it("shows a plan changed and changed back from what it flew when the pilot gives a key, and flies again once what it reads changed", async () => {
      bootFile = "a";
      withPilot(() => bootFile);
      host = started();
      const client = inThread();
      setPredictionClient(client);
      setPathSource(keplerSource);
      setPlanningSteps(launchOnly);
      view = render(<Ground />);
      await flownToGround(client, () => editorOpen(host as never));
      expect(client.asked).toBe(1);
      await flownToGround(client, () => setPlanningSteps(turned));
      expect(client.asked).toBe(2);
      await flownToGround(client, () => setPlanningSteps(launchOnly));
      expect(client.asked).toBe(2);
      bootFile = "b";
      await flownToGround(client, () => setPlanningSteps(turned));
      expect(client.asked).toBe(3);
    });

    it("flies a plan changed and changed back again when the pilot gives no key", async () => {
      withPilot();
      host = started();
      const client = inThread();
      setPredictionClient(client);
      setPathSource(keplerSource);
      setPlanningSteps(launchOnly);
      view = render(<Ground />);
      await flownToGround(client, () => editorOpen(host as never));
      await flownToGround(client, () => setPlanningSteps(turned));
      await flownToGround(client, () => setPlanningSteps(launchOnly));
      expect(client.asked).toBe(3);
    });
  });

  it("is sea level, and the runs are flown once, when every landing place is at sea", async () => {
    host = started();
    const client = inThread();
    setPredictionClient(client);
    setPathSource(keplerSource);
    setPlanningSteps(launchOnly);
    setTerrainSource({
      label: "terrain",
      heights: async (_, points) => points.map(() => -35),
    });
    render(<Ground />);
    await flownToGround(client, () => editorOpen(host as never));
    expect(screen.getByTestId("ground").textContent).toBe(
      "0 sea-level terrain",
    );
    expect(client.asked).toBe(1);
  });

  it("is assumed when the source cannot answer", async () => {
    host = started();
    const client = inThread();
    setPredictionClient(client);
    setPathSource(keplerSource);
    setPlanningSteps(launchOnly);
    setTerrainSource({
      label: "terrain",
      heights: () => Promise.reject(new Error("no stream")),
    });
    render(<Ground />);
    await flownToGround(client, () => editorOpen(host as never));
    expect(screen.getByTestId("ground").textContent).toBe("0 assumed");
    expect(client.asked).toBe(1);
  });
});

describe("a planned flight asks the propagation provider", () => {
  let host: ReturnType<typeof started> | undefined;
  beforeEach(() => {
    host?.stop();
    host = undefined;
    resetPlanningRun();
  });

  function Gaps() {
    const gaps = usePlanningModelGaps();
    return (
      <output data-testid="gaps">{gaps.map((g) => g.label).join("|")}</output>
    );
  }

  const flyInOrbit = async (client: ReturnType<typeof inThread>) => {
    host = started("Flight");
    render(<Gaps />);
    await flownToGround(client, () => {
      host?.say("trackingStation.bodies", kerbinAndMun());
      for (const [topic, payload] of Object.entries(
        flightWire(
          editorWire("editor-two-stage"),
          kerbinAndMun() as never,
          PAD_UT,
          { node: false },
        ),
      ))
        host?.say(topic, payload);
    });
  };

  it("shows a refused coast in the provider's own words", async () => {
    const client = inThread();
    setPredictionClient(client);
    setPathSource({
      ...keplerSource,
      paths: async (all) =>
        all.map(() => ({
          kind: "refused" as const,
          refusal: "Orbit Lab's build is not available to integrate this.",
          stillWorking: false,
        })),
    });
    await flyInOrbit(client);
    await waitFor(() =>
      expect(screen.getByTestId("gaps").textContent).toContain(
        "Orbit Lab's build is not available to integrate this.",
      ),
    );
  });

  it("keeps the refusal on show while the next prediction flies, with the last one still drawn", async () => {
    const client = inThread();
    setPredictionClient(client);
    setPathSource({
      ...keplerSource,
      paths: async (all) =>
        all.map(() => ({
          kind: "refused" as const,
          refusal: "Orbit Lab's build is not available to integrate this.",
          stillWorking: false,
        })),
    });
    await flyInOrbit(client);
    await waitFor(() =>
      expect(screen.getByTestId("gaps").textContent).toContain(
        "Orbit Lab's build is not available to integrate this.",
      ),
    );
    /* A client that never answers keeps the next prediction flying. */
    let asked = 0;
    const flying: PredictionClient = {
      ...client,
      predict: (() => {
        asked += 1;
        return new Promise(() => undefined);
      }) as PredictionClient["predict"],
    };
    await act(async () => {
      setPredictionClient(flying);
      await new Promise((r) => setTimeout(r, 0));
    });
    await waitFor(() => expect(asked).toBe(1));
    expect(screen.getByTestId("gaps").textContent).toContain(
      "Orbit Lab's build is not available to integrate this.",
    );
  });
});

describe("the Timeline's mark for a plan step reached", () => {
  const steps: Parameters<typeof marksOf>[2] = [
    { id: "up", kind: "launch", inputs: {} },
    {
      id: "check",
      kind: "manual",
      inputs: { label: "  Check antenna  " },
    },
    { id: "bare", kind: "manual", inputs: { label: "" } },
  ];
  const run = {
    stages: [],
    events: [],
    steps: steps.map((s, i) => ({
      stepId: s.id,
      covered: true,
      reachedAt: 10 * (i + 1),
    })),
  };

  it("names a manual step by its label, and any other by its number", () => {
    expect(marksOf(run, 1_000, steps).map((m) => m.label)).toEqual([
      "Step 1",
      "Check antenna",
      "Step 3",
    ]);
  });
});

describe("the tone and rank of the Timeline's marks", () => {
  const steps: Parameters<typeof marksOf>[2] = [
    { id: "up", kind: "launch", inputs: {} },
  ];
  const run = {
    stages: [],
    events: [
      {
        t: 10,
        kind: "condition" as const,
        text: "Out of power",
        condition: "power",
      },
      {
        t: 20,
        kind: "condition" as const,
        text: "Crew lost",
        condition: "power",
        consequence: true,
      },
      { t: 30, kind: "note" as const, text: "No scanner reaches", step: "up" },
      { t: 40, kind: "note" as const, text: "Not for a step" },
    ],
    steps: [{ stepId: "up", covered: true, reachedAt: 5 }],
  };

  it("names a step reached by its number in the plan, when the steps flown start part way through it", () => {
    const reached = marksOf(run as never, 1_000, steps, 4);
    expect(reached.find((m) => m.ut === 1_005)?.label).toBe("Step 4");
    expect(
      marksOf(run as never, 1_000, steps).find((m) => m.ut === 1_005)?.label,
    ).toBe("Step 1");
  });

  it("makes a condition a caution, what follows from one and a failed step's reason a failure, and a step reached a ranked mark with no tone", () => {
    const marks = marksOf(run as never, 1_000, steps);
    const by = (label: string) => marks.find((m) => m.label === label);
    expect(by("Out of power")?.tone).toBe("caution");
    expect(by("Crew lost")?.tone).toBe("no-go");
    expect(by("No scanner reaches")).toMatchObject({
      tone: "no-go",
      priority: 2,
    });
    expect(by("Step 1")).toMatchObject({ priority: 1 });
    expect(by("Step 1")?.tone).toBeUndefined();
    expect(marks.map((m) => m.label)).not.toContain("Not for a step");
  });
});

describe("the Timeline's mark for an Action group step", () => {
  const group = {
    id: "fairing",
    kind: "action-group",
    inputs: {
      group: 2,
      label: "Fairing",
      when: "threshold",
      reading: "vessel.flight.altitudeAsl",
      op: ">=",
      limit: 55_000,
      sustain: 0,
    },
  };
  const run = {
    stages: [],
    events: [{ t: 100, kind: "action" as const, text: "Fairing" }],
    steps: [{ stepId: "fairing", covered: true, reachedAt: 100 }],
  };

  it("marks it once, by its label, where its condition holds at the craft", () => {
    expect(marksOf(run, 1_000, [group])).toEqual([
      { ut: 1_100, label: "Fairing" },
    ]);
  });
});

describe("a run that ended before a step", () => {
  const step = (stepId: string, covered: boolean, reachedAt?: number) => ({
    stepId,
    covered,
    reachedAt,
  });
  const plan = [
    { id: "a", kind: "launch", inputs: {} },
    { id: "b", kind: "wait", inputs: {} },
    { id: "c", kind: "manual", inputs: {} },
  ];

  it("is one with a flown step never reached and nothing gone wrong before it", () => {
    const run = {
      steps: [step("a", true, 10), step("b", false)],
    } as never;
    expect(endedBeforeAStep(run, plan)).toBe(true);
  });

  it("is one where the step it never flew rests on a resource that is not known, which nothing else says of it", () => {
    const run = {
      steps: [step("a", true, 10), { ...step("b", false), unknown: true }],
    } as never;
    expect(endedBeforeAStep(run, plan)).toBe(true);
  });

  it("is not one where control was lost, or the run stopped on an error", () => {
    const steps = [step("a", true, 10), step("b", false)];
    expect(endedBeforeAStep({ steps, departedAt: 40 } as never, plan)).toBe(
      false,
    );
    expect(endedBeforeAStep({ steps, error: "x" } as never, plan)).toBe(false);
  });

  it("counts an Action group step with nothing more to wait for, which the run fires once the step before it is reached", () => {
    const run = { steps: [step("a", true, 10), step("g", false)] } as never;
    const group = {
      id: "g",
      kind: "action-group",
      inputs: { group: 2, when: "none" },
    };
    expect(endedBeforeAStep(run, [plan[0], group])).toBe(true);
  });

  it("does not count a step done by hand, which no run flies", () => {
    const run = {
      steps: [step("a", true, 10), step("b", true, 50), step("c", false)],
    } as never;
    expect(endedBeforeAStep(run, plan)).toBe(false);
  });
});

describe("a run's devices on the game's clock", () => {
  it("places each stretch a device is on at the game time of its run seconds, and the second its state stopped being known", () => {
    expect(
      deviceSpans(
        [
          {
            id: "device:7:Scanner:0",
            label: "Scanner",
            on: [
              { from: 10, to: 60 },
              { from: 90, to: 120 },
            ],
            unknownFrom: 200,
          },
          { id: "device:8:Light:0", label: "Light", on: [] },
        ],
        1_000,
      ),
    ).toEqual([
      {
        id: "device:7:Scanner:0",
        label: "Scanner",
        on: [
          { fromUt: 1_010, toUt: 1_060 },
          { fromUt: 1_090, toUt: 1_120 },
        ],
        unknownFromUt: 1_200,
      },
      { id: "device:8:Light:0", label: "Light", on: [] },
    ]);
  });
});

describe("a model that waits for the data rate of the route home", () => {
  beforeEach(() => {
    host?.stop();
    host = undefined;
    resetPlanningRun();
    clearPredictionModels();
    clearCommsModels();
  });
  let host: ReturnType<typeof started> | undefined;

  /* A comms model whose every link carries 8,000,000 bits a second, as a module the app can import. */
  const RATED = `data:text/javascript,${encodeURIComponent(
    "export const model={id:'test.rated',configure:()=>({linkAt:()=>({known:true,connected:true,rateBitsPerSecond:8000000})})};",
  )}`;
  const rated = () =>
    registerCommsModel({
      id: "test.rated",
      module: { url: RATED, export: "model" },
      deps: [],
      data: () => ({ value: {} }),
    });
  const sender = (linked: boolean) =>
    registerPredictionModel({
      id: "test.sender",
      deps: ["editor.parts"],
      build: () => ({
        id: "test.sender",
        ...(linked ? { linked: { id: "test.sender" } } : {}),
      }),
    });
  /* The client the newest of these flights was flown through. */
  let flying: ReturnType<typeof inThread> | undefined;
  /** The editor open on a craft with an antenna, beside one ground station. */
  const flownWithStation = async (steps: PlanStep[] = plan) => {
    host = started();
    const client = inThread();
    flying = client;
    const inputs: PredictionInput[] = [];
    const predict = client.predict.bind(client);
    client.predict = (ask) => {
      inputs.push(ask.input);
      return predict(ask);
    };
    setPredictionClient(client);
    setPathSource(keplerSource);
    setPlanningSteps(steps);
    render(<Screen />);
    const wire = editorWire();
    wire.parts.parts[0].modules = [
      ...wire.parts.parts[0].modules,
      "ModuleDataTransmitter",
    ];
    const radius = Number(kerbin().bodies[0].radius);
    await flownToGround(client, () => {
      host?.say("comms.occlusion", {
        modelId: "commnet",
        modelName: "CommNet",
        bodies: [
          {
            index: 1,
            name: "Kerbin",
            radiusMeters: radius,
            hasAtmosphere: true,
            occludingRadiusMeters: radius * 0.75,
          },
        ],
      });
      host?.say("comms.groundStations", {
        stations: [
          {
            id: "ksc",
            name: "KSC",
            bodyName: wire.launch.bodyName,
            latitude: -0.1,
            longitude: -74.5,
            altitude: 0,
          },
        ],
      });
      host?.say("trackingStation.bodies", kerbinAboutTheSun());
      host?.say("editor.craft", wire.craft);
      host?.say("editor.parts", wire.parts);
      host?.say("editor.launch", wire.launch);
      host?.say("editor.physics", wire.physics);
    });
    return inputs;
  };

  describe("when a contact sweep answers nothing", () => {
    const sweepsThatFail = (failures: number) => {
      let failed = 0;
      setContactSweeper({
        ...sweeper,
        round: () => {
          const round = sweeper.round();
          return {
            ...round,
            sweep: (world, ask) => {
              if (failed >= failures) return round.sweep(world, ask);
              failed += 1;
              return { answer: Promise.resolve(undefined), drop: () => {} };
            },
          };
        },
        dispose: () => {},
      });
      return () => failed;
    };
    afterEach(async () => {
      await act(async () => {
        host?.stop();
        host = undefined;
        setContactSweeper(sweeper);
      });
    });

    it("asks again after one that failed once, and ends with the contacts known", async () => {
      const failed = sweepsThatFail(1);
      await flownWithStation();
      await sweptThrough();
      expect(failed()).toBe(1);
      expect(screen.getByTestId("contacts").textContent).toMatch(/^ready:/);
    });

    it("says the contacts were not heard after three sweeps that answered nothing", async () => {
      const failed = sweepsThatFail(10);
      await flownWithStation();
      await sweptThrough();
      expect(failed()).toBeGreaterThanOrEqual(3);
      expect(screen.getByTestId("contacts").textContent).toMatch(/^not-heard:/);
    });
  });

  it("flies the plan again, once, with the rate the contact sweep found along the first flight", async () => {
    rated();
    sender(true);
    const inputs = await flownWithStation();
    expect(screen.getByTestId("contacts").textContent).toMatch(/^ready:/);
    expect(inputs).toHaveLength(2);
    expect(inputs[0].linkRate).toBeUndefined();
    expect(inputs[1].linkRate?.[0]).toEqual({ t: 0, megabytesPerSecond: 1 });
    expect(inputs[1].linkRate?.length).toBeGreaterThan(1);
  });

  it("shows a plan changed and changed back from what it flew, its flights to the ground and at the link's rate included, asking the worker nothing", async () => {
    rated();
    sender(true);
    setTerrainSource({
      label: "terrain",
      heights: async (_, points) => points.map(() => 400),
    });
    /* The launch alone comes down to the ground in a fraction of the time the plan to orbit takes to fly, and shows the same asks. */
    const inputs = await flownWithStation(launchOnly);
    const first = inputs.length;
    expect(inputs.some((i) => i.ground !== undefined)).toBe(true);
    expect(inputs.some((i) => i.linkRate !== undefined)).toBe(true);
    const client = flying as ReturnType<typeof inThread>;
    const turned: PlanStep[] = [
      {
        ...launchOnly[0],
        inputs: { ...launchOnly[0].inputs, heading: value("°", 90) },
      },
    ];
    await flownToGround(client, () => setPlanningSteps(turned));
    const second = inputs.length;
    expect(second).toBeGreaterThan(first);
    await flownToGround(client, () => setPlanningSteps(launchOnly));
    expect(inputs).toHaveLength(second);
    await flownToGround(client, () => setTerrainSource(undefined));
  });

  it("solves no link again for a comms message that says what the last one said, and solves again for one that says otherwise", async () => {
    const counter = globalThis as { planningRunSolves?: number };
    counter.planningRunSolves = 0;
    registerCommsModel({
      id: "test.counted",
      module: {
        url: `data:text/javascript,${encodeURIComponent(
          "export const model={id:'test.counted',configure:()=>({linkAt:()=>{globalThis.planningRunSolves++;return{known:true,connected:true,rateBitsPerSecond:8000000}}})};",
        )}`,
        export: "model",
      },
      deps: [],
      data: () => ({ value: {} }),
    });
    const wire = editorWire();
    const radius = Number(kerbin().bodies[0].radius);
    const occlusion = () => ({
      modelId: "commnet",
      modelName: "CommNet",
      bodies: [
        {
          index: 1,
          name: "Kerbin",
          radiusMeters: radius,
          hasAtmosphere: true,
          occludingRadiusMeters: radius * 0.75,
        },
      ],
    });
    const stations = (name: string) => ({
      stations: [
        {
          id: "ksc",
          name,
          bodyName: wire.launch.bodyName,
          latitude: -0.1,
          longitude: -74.5,
          altitude: 0,
        },
      ],
    });
    await flownWithStation();
    expect(screen.getByTestId("contacts").textContent).toMatch(/^ready:/);
    const solved = counter.planningRunSolves;
    expect(solved).toBeGreaterThan(0);

    await act(async () => {
      host?.say("comms.occlusion", occlusion());
      host?.say("comms.groundStations", stations("KSC"));
    });
    expect(counter.planningRunSolves).toBe(solved);

    await act(async () => {
      host?.say("comms.groundStations", stations("Space Centre"));
    });
    expect(counter.planningRunSolves).toBeGreaterThan(solved);
    await sweptThrough();
    delete counter.planningRunSolves;
  });

  it("says nothing of contact while the sweep of the run it reads is not back, and asks the comms model of no link on the page's own thread", async () => {
    const counter = globalThis as { planningRunSolves?: number };
    counter.planningRunSolves = 0;
    registerCommsModel({
      id: "test.counted",
      module: {
        url: `data:text/javascript,${encodeURIComponent(
          "export const model={id:'test.counted',configure:()=>({linkAt:()=>{globalThis.planningRunSolves++;return{known:true,connected:true,rateBitsPerSecond:8000000}}})};",
        )}`,
        export: "model",
      },
      deps: [],
      data: () => ({ value: {} }),
    });
    /* A sweeper that holds every sweep until it is let go, and then sweeps as the worker does. */
    let letGo = () => {};
    const held = new Promise<void>((go) => {
      letGo = go;
    });
    let asked = 0;
    setContactSweeper({
      ...sweeper,
      round: () => {
        const round = sweeper.round();
        return {
          ...round,
          sweep: (world, ask) => {
            asked += 1;
            return {
              answer: held.then(() => round.sweep(world, ask).answer),
              drop: () => {},
            };
          },
        };
      },
      dispose: () => {},
    });
    try {
      await flownWithStation();
      expect(asked).toBeGreaterThan(0);
      expect(screen.getByTestId("contacts").textContent).toBe("none");
      expect(
        host?.published
          .at(-1)
          ?.runs?.some((r) => r.samples.some((s) => s.topic === "comms.delay")),
      ).toBe(false);
      expect(counter.planningRunSolves).toBe(0);

      if (!flying) throw new Error("no prediction client");
      await flownToGround(flying, letGo);
      expect(screen.getByTestId("contacts").textContent).toMatch(/^ready:/);
      expect(counter.planningRunSolves).toBeGreaterThan(0);
    } finally {
      /* Setting a sweeper has a running source look again, so the source is stopped first. */
      await act(async () => {
        host?.stop();
        host = undefined;
        setContactSweeper(sweeper);
      });
      delete counter.planningRunSolves;
    }
  });

  it("flies the plan again at the rate where it is known, and leaves a minute with no rate as a range", async () => {
    /* A comms model that cannot say for one minute of the flight, from 120 s to 180 s after it starts. */
    registerCommsModel({
      id: "test.gapped",
      module: {
        url: `data:text/javascript,${encodeURIComponent(
          "let t0;export const model={id:'test.gapped',configure:()=>({linkAt:(a,b,ut)=>{t0??=ut;const k=!(ut-t0>=120&&ut-t0<180);return{known:k,connected:k,rateBitsPerSecond:k?8000000:null}}})};",
        )}`,
        export: "model",
      },
      deps: [],
      data: () => ({ value: {} }),
    });
    /* A sender that draws a hundredth of a unit of charge a second while in contact, stopped at the least end and running at the most while the rate is not known. */
    registerPredictionModel({
      id: "test.sender",
      deps: ["editor.parts"],
      build: (topics) => {
        const partId = topics["editor.parts"]?.parts?.[0]?.id ?? "";
        const sends = (whileRateNotKnown: "stopped" | "full") => ({
          id: "test.sender",
          processes: [
            {
              partId,
              inputs: { ElectricCharge: 0.01 },
              outputs: {},
              inContact: true,
              whileRateNotKnown,
            },
          ],
        });
        return {
          id: "test.sender",
          linked: {
            ...sends("stopped"),
            bounds: { least: sends("stopped"), most: sends("full") },
          },
        };
      },
    });
    const seen: (ReturnType<typeof usePlanningResources> | undefined)[] = [];
    function Reader() {
      seen.push(usePlanningResources());
      return null;
    }
    render(<Reader />);
    const inputs = await flownWithStation();
    expect(inputs).toHaveLength(2);
    const rates = inputs[1].linkRate ?? [];
    const unrated = rates.filter((r) => r.megabytesPerSecond === null);
    expect(unrated.length).toBeGreaterThan(0);
    expect(unrated.every((r) => r.t >= 115 && r.t < 185)).toBe(true);
    expect(rates.some((r) => r.megabytesPerSecond === 1)).toBe(true);
    const series = seen.at(-1);
    const start = series?.samples[0];
    const chargeAt = (t: number) =>
      series?.samples.find((x) => x.ut - (start?.ut ?? 0) >= t)?.amounts
        .ElectricCharge;
    const full = start?.amounts.ElectricCharge.current ?? 0;
    /* Before the minute the charge is the second flight's own figure, drawn down a hundredth of a unit a second, with no range. */
    const before = chargeAt(100);
    expect(before?.current).toBeLessThan(full - 0.9);
    expect(before?.current).toBeGreaterThan(full - 1.5);
    expect(
      (before?.high ?? before?.current ?? 0) -
        (before?.low ?? before?.current ?? 0),
    ).toBeLessThan(1e-6);
    /* After it the two ends are apart by what the minute may have drawn, and no further apart later. */
    const after = chargeAt(200);
    expect((after?.high ?? 0) - (after?.low ?? 0)).toBeGreaterThan(0.5);
    expect((after?.high ?? 0) - (after?.low ?? 0)).toBeLessThan(0.7);
    const later = chargeAt(400);
    expect((later?.high ?? 0) - (later?.low ?? 0)).toBeLessThan(0.7);
  });

  it("flies the plan once where no model has a variant for the rate", async () => {
    rated();
    sender(false);
    expect(await flownWithStation()).toHaveLength(1);
  });

  it("flies the plan once where the comms model gives no rate, as stock CommNet gives none", async () => {
    sender(true);
    expect(await flownWithStation()).toHaveLength(1);
  });
});

describe("an Uplink's flight source", () => {
  beforeEach(() => {
    resetPlanningRun();
    clearFlightSources();
  });

  it("is handed to the prediction with what its settings read, once its Domain is present", async () => {
    const asked: (PredictionRequest | FramedRequest)[] = [];
    const client: PredictionClient = {
      predict: ((ask) => {
        asked.push(ask);
        return new Promise(() => {});
      }) as PredictionClient["predict"],
      balance: () => Promise.resolve(undefined),
      full: () => Promise.resolve(undefined),
      cancel: () => {},
      dispose: () => {},
    };
    const relay = async (message: unknown) => ({ heard: message });
    registerFlightSource({
      id: "test.source",
      requires: "test",
      module: { url: "about:blank#source", export: "source" },
      deps: ["editor.parts"],
      settings: (topics) => ({ parts: topics["editor.parts"]?.parts.length }),
      relay,
    });
    setPredictionClient(client);
    setPathSource(keplerSource);
    setPlanningSteps(plan);
    const host = started();
    editorOpen(host);
    await act(async () => {
      await new Promise((done) => setTimeout(done, 0));
    });
    expect(asked.at(-1)?.flightSources).toBeUndefined();
    host.say("test.available", true);
    await act(async () => {
      await new Promise((done) => setTimeout(done, 0));
    });
    expect(asked.at(-1)?.flightSources).toEqual([
      {
        id: "test.source",
        module: { url: "about:blank#source", export: "source" },
        settings: { parts: editorWire().parts.parts.length },
        relayed: true,
      },
    ]);
    /* What a run of the source sends reaches its own relay. */
    expect(
      await asked.at(-1)?.relay?.({ flightSource: "test.source", message: 7 }),
    ).toEqual({ heard: 7 });
    host.stop();
  });
});

describe("a run's frames built in the prediction worker", () => {
  let host: ReturnType<typeof started> | undefined;
  beforeEach(() => {
    host?.stop();
    host = undefined;
    resetPlanningRun();
  });

  /** Renders what the Flight Plan reads of the run, and waits until the main run has been handed on and published, which is when its frames are first built. */
  const firstRun = async (open: () => void) => {
    let reading: ReturnType<typeof usePlanningRun> | undefined;
    function Reading() {
      reading = usePlanningRun();
      return null;
    }
    const { unmount } = render(<Reading />);
    await act(async () => open());
    const over = outlived();
    await waitFor(() => over() || expect(reading?.status).toBe("ready"), {
      timeout: 60_000,
    });
    return {
      prediction: reading?.status === "ready" ? reading.prediction : undefined,
      unmount,
    };
  };

  /** A client over the worker's own request handler, every message crossing a structured clone as `postMessage` makes it, with each request it posts kept. */
  const overTheWorker = (batches?: number) => {
    setRunFramer((ask, run) => runFrames(planningFrameAsk(ask), run));
    const asked: (PredictionRequest | FramedRequest)[] = [];
    let listener: ((event: { data: WorkerResponse }) => void) | undefined;
    const handle = createRequestHandler(
      (response) =>
        queueMicrotask(() => listener?.({ data: structuredClone(response) })),
      batches === undefined ? {} : { batches },
    );
    const real = createPredictionClient({
      postMessage: (message) => handle(structuredClone(message)),
      addEventListener: (_type, l) => {
        listener = l;
      },
      terminate: () => {},
    });
    ending.push(async () => real.cancel());
    const client: PredictionClient = {
      ...real,
      predict: ((request: FramedRequest) => {
        asked.push(request);
        return real.predict(request);
      }) as PredictionClient["predict"],
    };
    return { client, asked };
  };

  /** What the page published last, against the frames it built before the worker built them: from the run flown whole in this thread, and the ask before it crossed a clone. */
  const pageAndWorker = async (
    asked: readonly (PredictionRequest | FramedRequest)[],
  ) => {
    const last = asked.at(-1);
    if (!last || !("frames" in last)) throw new Error("no frames were asked");
    const whole = await predict(last.input, {
      batches: 0,
      ...(last.paths ? { paths: last.paths } : {}),
    });
    const run = whole?.runs[whole.centre];
    if (!run) throw new Error("the run did not fly");
    const { mode, ...ask } = planningFrameAsk(last.frames);
    const published = host?.published.at(-1)?.frames ?? [];
    const passedOn = recordedModeFrames("planning", published);
    /* The host passes the list on as it is, without reading it again. */
    expect(mode).toBe("planning");
    expect(passedOn).toBe(published);
    /* The summary the list is marked with is what reading every frame gives. */
    const read = published.map(
      (f): { topic: string; meta: { validAt: number } } => JSON.parse(f),
    );
    expect(stampedSummary("planning", published)).toEqual({
      topics: [...new Set(read.map((f) => f.topic))],
      firstValidAt: Math.min(...read.map((f) => f.meta.validAt)),
    });
    /* The layer, and the station relay, carry this list; the replay takes it unstripped, which reads the same as stripped. */
    const epochs = passedOn.map(
      (f): number | undefined => JSON.parse(f).meta.timelineEpoch,
    );
    expect(epochs.every((epoch) => epoch === 0)).toBe(true);
    expect(
      stripEpochs({ subscribedTopics: [], frames: passedOn }).frames,
    ).toEqual(passedOn);
    return {
      page: recordedModeFrames(
        "planning",
        planningFrames({ ...ask, run }).frames,
      ),
      worker: passedOn,
      samples: run.samples.map((s) => ({
        t: s.t,
        body: s.body,
        flight: {
          altitudeAsl: s.flight.altitudeAsl,
          surfaceSpeed: s.flight.surfaceSpeed,
          orbitalSpeed: s.flight.orbitalSpeed,
        },
        orbit: { apoapsis: s.orbit.apoapsis, periapsis: s.orbit.periapsis },
      })),
    };
  };

  /** Flies the plan, then a second plan over it, and gives back what the second published from the moment it was asked. */
  const flownTwice = async (
    client: PredictionClient = overTheWorker(1).client,
  ) => {
    setPredictionClient(client);
    setPathSource(keplerSource);
    setPlanningSteps(plan);
    const source = started("Editor");
    host = source;
    let reading: ReturnType<typeof usePlanningRun> | undefined;
    let progress: ReturnType<typeof usePlanningSimulating> | undefined;
    function Reading() {
      reading = usePlanningRun();
      progress = usePlanningSimulating();
      return null;
    }
    const view = render(<Reading />);
    const settled = () =>
      waitFor(
        () => {
          expect(reading?.status).toBe("ready");
          expect(progress).toBeUndefined();
          expect(source.published.at(-1)?.runs).toHaveLength(8);
        },
        { timeout: 60_000 },
      );
    await act(async () => editorOpen(source));
    await settled();
    const first = source.published.at(-1);
    const from = source.published.length;
    await act(async () =>
      setPlanningSteps([
        {
          ...plan[0],
          inputs: { ...plan[0].inputs, heading: value("°", 90) },
        },
        plan[1],
      ]),
    );
    await waitFor(
      () => expect(source.published.at(-1)?.frames).not.toBe(first?.frames),
      { timeout: 60_000 },
    );
    await settled();
    view.unmount();
    return { first, published: source.published.slice(from) };
  };

  it("publishes the paths of the runs still flying, marks the old result while it is the one on show, and drops both once done", async () => {
    setPlanningPublishSpacingForTests(0);
    try {
      const { first, published } = await flownTwice();
      expect(first?.forming).toBeUndefined();

      const old = published.filter((p) => p.forming?.superseded);
      expect(old.length).toBeGreaterThan(0);
      for (const p of old) expect(p.frames).toBe(first?.frames);
      const main = old.at(-1)?.forming?.paths.find((path) => path.main);
      expect(main?.places.length).toBeGreaterThan(1);
      expect(main?.places[0]).toEqual({
        latitude: expect.any(Number),
        longitude: expect.any(Number),
      });

      const growing = published.filter(
        (p) => p.forming && !p.forming.superseded,
      );
      expect(growing.length).toBeGreaterThan(0);
      const counts = growing.map((p) => p.runs?.length ?? 0);
      expect(counts).toEqual([...counts].sort((a, b) => a - b));
      expect(new Set(counts).size).toBeGreaterThan(3);
      /* A run already published stays where it was in the list, so a station is sent each one once. */
      const shown = published.filter((p) => !p.forming?.superseded);
      expect(shown.at(-1)?.forming).toBeUndefined();
      for (const [i, p] of shown.slice(1).entries()) {
        const before = shown[i].runs ?? [];
        expect(
          (p.runs ?? []).slice(0, before.length).map((r) => r.samples),
        ).toEqual(before.map((r) => r.samples));
      }
      expect(published.at(-1)?.forming).toBeUndefined();
      await act(async () => {});
    } finally {
      setPlanningPublishSpacingForTests(undefined);
    }
  });

  it("keeps a run where it was first published once the prediction is done, when it ended after runs of higher numbers", async () => {
    setPlanningPublishSpacingForTests(0);
    try {
      const { client } = overTheWorker(1);
      /* Run 1 is held back until every run has ended, as a run slower than the ones after it is. */
      const late: PredictionClient = {
        ...client,
        predict: ((request: FramedRequest) =>
          client.predict({
            ...request,
            onPartial: (p) =>
              request.onPartial?.(
                p.runs.length < p.planned
                  ? { ...p, runs: p.runs.filter((r) => r.run !== 1) }
                  : p,
              ),
          })) as PredictionClient["predict"],
      };
      const { published } = await flownTwice(late);
      const shown = published.filter((p) => !p.forming?.superseded);
      const before = shown.filter((p) => p.forming).at(-1)?.runs ?? [];
      expect(before.length).toBeGreaterThan(1);
      expect(
        shown
          .at(-1)
          ?.runs?.slice(0, before.length)
          .map((r) => r.samples),
      ).toEqual(before.map((r) => r.samples));
      await act(async () => {});
    } finally {
      setPlanningPublishSpacingForTests(undefined);
    }
  });

  it("publishes a forming result no more often than its spacing", async () => {
    setPlanningPublishSpacingForTests(60_000);
    try {
      const { published } = await flownTwice();
      /* The old result marked as the round starts, and the main run as soon as it is back. */
      expect(published.filter((p) => p.forming).length).toBeLessThanOrEqual(2);
      expect(published.at(-1)?.forming).toBeUndefined();
      await act(async () => {});
    } finally {
      setPlanningPublishSpacingForTests(undefined);
    }
  });

  it("are the frames the page built from the run whole and the host stamped, for the craft in the editor", async () => {
    const { client, asked } = overTheWorker();
    setPredictionClient(client);
    setPathSource(keplerSource);
    setPlanningSteps(plan);
    host = started("Editor");
    const { prediction: held, unmount } = await firstRun(() => {
      if (host) editorOpen(host);
    });
    client.cancel();
    await sweptThrough();
    unmount();
    const { page, worker, samples } = await pageAndWorker(asked);
    expect(page.length).toBeGreaterThan(100);
    expect(worker).toEqual(page);
    expect(held?.runs[held.centre].samples).toEqual(samples);
    setPredictionClient(undefined);
    setRunFramer(undefined);
  });

  it("are the frames the page built from the run whole and the host stamped, for a craft in orbit with a manoeuvre node", async () => {
    const { client, asked } = overTheWorker();
    setPredictionClient(client);
    setPathSource(keplerSource);
    setPlanningSteps(plan);
    host = started("Flight");
    const node = await transferNodeFor(kerbinAndMun() as never, PAD_UT);
    const { unmount } = await firstRun(() => {
      host?.say("trackingStation.bodies", kerbinAndMun());
      for (const [topic, payload] of Object.entries(
        flightWire(
          editorWire("editor-two-stage"),
          kerbinAndMun() as never,
          PAD_UT,
          { node: node ?? false },
        ),
      ))
        host?.say(topic, payload);
    });
    client.cancel();
    await sweptThrough();
    unmount();
    const { page, worker } = await pageAndWorker(asked);
    expect(page.length).toBeGreaterThan(100);
    expect(page.some((f) => f.includes('"vessel.maneuver"'))).toBe(true);
    expect(worker).toEqual(page);
    setPredictionClient(undefined);
    setRunFramer(undefined);
  });
});
