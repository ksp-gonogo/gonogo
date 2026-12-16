import {
  createPredictionClient,
  type FramedRun,
  type PlanStep,
  type Prediction,
  type PredictionClient,
  type PredictionRequest,
} from "@ksp-gonogo/prediction";
import { keplerSource } from "@ksp-gonogo/prediction/testing";
import {
  createRequestHandler,
  setRunFramer,
  type WorkerResponse,
} from "@ksp-gonogo/prediction/worker";
import { getModeSource, type PathSource, value } from "@ksp-gonogo/sitrep-sdk";
import { act, render } from "@ksp-gonogo/sitrep-sdk/testing";
import {
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import { inThreadContactSweeper } from "../test/helpers";
import { editorWire } from "./editorFixture";
import {
  PLANNING_SETTLE_MS,
  resetPlanningRun,
  setContactSweeper,
  setPathSource,
  setPlanningSteps,
  setPredictionClient,
  setTerrainSource,
  type TerrainSource,
  usePlanningOutOfDate,
  usePlanningRun,
} from "./planningRun";
import { planningFrameAsk, runFrames } from "./predictedFrames";

const PAD_UT = 50_000;

const sweeper = inThreadContactSweeper();
beforeAll(() => {
  setContactSweeper(sweeper);
  setRunFramer((ask, run) => runFrames(planningFrameAsk(ask), run));
});

const planTo = (clearAltitude: number): PlanStep[] => [
  {
    id: "up",
    kind: "launch",
    inputs: {
      heading: value("°", 180),
      clearAltitude: value("m", clearAltitude),
    },
  },
];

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

/** The Sun, Kerbin and the Mun as a stock game lists them in `trackingStation.bodies`, so there are bodies whose places the provider is asked for. */
const kerbinAndMun = () => ({
  bodies: [
    {
      ...kerbin().bodies[0],
      parentIndex: 0,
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
      name: "Sun",
      index: 0,
      parentIndex: null,
      radius: 261_600_000,
      gravParameter: 1.1723327948324905e18,
      rotationPeriod: 432_000,
    },
    {
      name: "Mun",
      index: 2,
      parentIndex: 1,
      radius: 200_000,
      gravParameter: 65_138_397_520.78069,
      rotationPeriod: 138_984.37657447575,
      orbit: {
        sma: 12_000_000,
        ecc: 0,
        inc: 0,
        lan: 0,
        argPe: 0,
        meanAnomalyAtEpoch: 1.7,
        epoch: 0,
      },
    },
  ],
});

/** The planning source started in the editor, with the editor's craft and its readings to say. */
function startedEditor() {
  const watchers = new Map<
    string,
    (payload: unknown, validAt: number | undefined, current: boolean) => void
  >();
  const source = getModeSource("planning");
  if (!source) throw new Error("no planning source is registered");
  const stop = source.start({
    inputs: {},
    watch: (topic, onValue) => {
      watchers.set(topic, onValue);
      return () => watchers.delete(topic);
    },
    publish: () => undefined,
  });
  const say = (topic: string, payload: unknown) =>
    watchers.get(topic)?.(payload, PAD_UT, true);
  say("spaceCenter.scene", { scene: "Editor" });
  const open = (bodies: unknown = kerbin()) => {
    const wire = editorWire();
    say("trackingStation.bodies", bodies);
    say("editor.craft", wire.craft);
    say("editor.parts", wire.parts);
    say("editor.launch", wire.launch);
    say("editor.physics", wire.physics);
  };
  return { stop, open, say };
}

/** A client the test answers by hand: each request is kept with what answers it. */
function byHand() {
  const asks: {
    steps: string[];
    /** The thrust of each stage row the frames are built from. */
    stageThrusts: number[];
    partial: (p: Prediction<FramedRun>) => void;
    answer: (p: Prediction<FramedRun> | undefined) => void;
  }[] = [];
  const client: PredictionClient = {
    predict: ((request: PredictionRequest) =>
      new Promise((resolve) => {
        asks.push({
          steps: request.input.plan.steps.map((s) => s.id),
          stageThrusts:
            "frames" in request
              ? planningFrameAsk(request.frames).craft.stages.map((s) =>
                  Number(s.thrustActual),
                )
              : [],
          partial: (p) => request.onPartial?.(p as never),
          answer: (p) => resolve(p as never),
        });
      })) as PredictionClient["predict"],
    balance: () => Promise.resolve(undefined),
    full: () => Promise.resolve(undefined),
    cancel: () => {
      asks.at(-1)?.answer(undefined);
    },
    dispose: () => undefined,
  };
  return { client, asks };
}

/** A prediction with only its main run, which met every step. */
const mainRunOf = (steps: readonly string[]): Prediction<FramedRun> => ({
  runs: [
    {
      run: 0,
      weight: 0,
      draws: {},
      track: [],
      samples: [],
      stages: [],
      apex: { t: 20, altitude: 9_000 },
      outcome: { kind: "impact", t: 60, latitude: 0, longitude: -74, speed: 9 },
      steps: steps.map((stepId) => ({ stepId, covered: true, reachedAt: 30 })),
      events: [],
      maxAngleOfAttack: 0,
    },
  ],
  centre: 0,
  planned: 9,
  aeroModel: "stock",
  pilot: "plan",
  feasibility: [],
  gaps: [],
});

let seen: { run: ReturnType<typeof usePlanningRun>; outOfDate: boolean } = {
  run: { status: "none" },
  outOfDate: false,
};
function Seen() {
  seen = { run: usePlanningRun(), outOfDate: usePlanningOutOfDate() };
  return null;
}

describe("a change to the craft or plan while a prediction is on show", () => {
  let stop: (() => void) | undefined;
  /* Before, not after: the planning state is the page's, and clearing it under a tree still mounted re-renders that tree outside the test. */
  beforeEach(() => {
    stop?.();
    stop = undefined;
    resetPlanningRun();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  /** The editor open with a plan, its first prediction's main run back, and the clock in the test's hands. */
  const shown = async () => {
    vi.useFakeTimers();
    const { client, asks } = byHand();
    setPredictionClient(client);
    setPathSource(keplerSource);
    setPlanningSteps(planTo(5_000));
    render(<Seen />);
    const host = startedEditor();
    stop = host.stop;
    await act(async () => {
      host.open();
      await vi.advanceTimersByTimeAsync(0);
    });
    expect(asks).toHaveLength(1);
    const first = mainRunOf(asks[0].steps);
    await act(async () => {
      asks[0].partial(first);
      await vi.advanceTimersByTimeAsync(0);
    });
    return { asks, first, host };
  };

  it("starts the next prediction only once the plan has stood unchanged for the settle, keeping the one on show out of date meanwhile", async () => {
    const { asks, first } = await shown();
    expect(seen.outOfDate).toBe(false);
    for (const height of [6_000, 7_000, 8_000]) {
      await act(async () => {
        setPlanningSteps(planTo(height));
        await vi.advanceTimersByTimeAsync(PLANNING_SETTLE_MS - 100);
      });
      expect(asks).toHaveLength(1);
      expect(seen.run.status === "ready" && seen.run.prediction).toBe(first);
      expect(seen.outOfDate).toBe(true);
    }
    await act(async () => {
      await vi.advanceTimersByTimeAsync(100);
    });
    expect(asks).toHaveLength(2);
    /* The prediction on show stays, out of date, until the new one's first result replaces it. */
    expect(seen.run.status === "ready" && seen.run.prediction).toBe(first);
    expect(seen.outOfDate).toBe(true);
    const next = mainRunOf(asks[1].steps);
    await act(async () => {
      asks[1].partial(next);
      await vi.advanceTimersByTimeAsync(0);
    });
    expect(seen.run.status === "ready" && seen.run.prediction).toBe(next);
    expect(seen.outOfDate).toBe(false);
  });

  it("shows a plan changed and changed back the prediction it already flew whole, asking the worker nothing", async () => {
    const { asks } = await shown();
    const whole = (steps: readonly string[]) => ({
      ...mainRunOf(steps),
      planned: 1,
    });
    const first = whole(asks[0].steps);
    await act(async () => {
      asks[0].partial(first);
      asks[0].answer(first);
      await vi.advanceTimersByTimeAsync(0);
    });
    await act(async () => {
      setPlanningSteps(planTo(6_000));
      await vi.advanceTimersByTimeAsync(PLANNING_SETTLE_MS);
    });
    expect(asks).toHaveLength(2);
    const second = whole(asks[1].steps);
    await act(async () => {
      asks[1].partial(second);
      asks[1].answer(second);
      await vi.advanceTimersByTimeAsync(0);
    });
    await act(async () => {
      setPlanningSteps(planTo(5_000));
      await vi.advanceTimersByTimeAsync(PLANNING_SETTLE_MS);
    });
    expect(asks).toHaveLength(2);
    expect(seen.run.status === "ready" && seen.run.prediction).toBe(first);
    expect(seen.outOfDate).toBe(false);
  });

  it("predicts again when the game's own stage figures for the same craft arrive after it", async () => {
    const { asks, host } = await shown();
    const { craft } = editorWire();
    const stages = craft.stages.map((s) => ({ ...s, thrustActual: 777 }));
    await act(async () => {
      host.say("editor.craft", { ...craft, stages });
      await vi.advanceTimersByTimeAsync(PLANNING_SETTLE_MS);
    });
    expect(asks).toHaveLength(2);
    expect(asks[1].stageThrusts).toContain(777);
  });

  it("lets the prediction in flight go on through the settle, and cancels it when the next one starts", async () => {
    const { asks } = await shown();
    let cancelled = false;
    const answer = asks[0].answer;
    asks[0].answer = (p) => {
      if (p === undefined) cancelled = true;
      answer(p);
    };
    await act(async () => {
      setPlanningSteps(planTo(6_000));
      await vi.advanceTimersByTimeAsync(PLANNING_SETTLE_MS - 1);
    });
    expect(cancelled).toBe(false);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1);
    });
    expect(cancelled).toBe(true);
    expect(asks).toHaveLength(2);
  });

  it("starts nothing for a change undone within the settle, or a reading that changes nothing the prediction flies", async () => {
    const { asks, host } = await shown();
    await act(async () => {
      setPlanningSteps(planTo(6_000));
      await vi.advanceTimersByTimeAsync(PLANNING_SETTLE_MS / 2);
      setPlanningSteps(planTo(5_000));
      await vi.advanceTimersByTimeAsync(PLANNING_SETTLE_MS * 2);
    });
    expect(asks).toHaveLength(1);
    expect(seen.outOfDate).toBe(false);
    await act(async () => {
      host.say("editor.craft", editorWire().craft);
      await vi.advanceTimersByTimeAsync(PLANNING_SETTLE_MS * 2);
    });
    expect(asks).toHaveLength(1);
    expect(seen.outOfDate).toBe(false);
  });

  it("starts the first prediction for a craft at once, with nothing on show to keep", async () => {
    vi.useFakeTimers();
    const { client, asks } = byHand();
    setPredictionClient(client);
    setPathSource(keplerSource);
    setPlanningSteps(planTo(5_000));
    const host = startedEditor();
    stop = host.stop;
    await act(async () => {
      host.open();
      await vi.advanceTimersByTimeAsync(0);
    });
    expect(asks).toHaveLength(1);
  });
});

/** A client over the worker's own request handler in this thread, every message crossing a structured clone, with how many predictions it has under way. */
function overTheWorker(batches: number) {
  let listener: ((event: { data: WorkerResponse }) => void) | undefined;
  const handle = createRequestHandler(
    (response) =>
      queueMicrotask(() => listener?.({ data: structuredClone(response) })),
    { batches },
  );
  const real = createPredictionClient({
    postMessage: (message) => handle(structuredClone(message)),
    addEventListener: (_type, l) => {
      listener = l;
    },
    terminate: () => {},
  });
  const flying = { count: 0 };
  const client: PredictionClient = {
    ...real,
    predict: ((request: Parameters<PredictionClient["predict"]>[0]) => {
      flying.count += 1;
      return real.predict(request).finally(() => {
        flying.count -= 1;
      });
    }) as PredictionClient["predict"],
  };
  return { client, flying };
}

/** A game that counts what planning asks it, as the feeder sends it: one send for each group of paths of one kind, one for each body, and one for each 256 places. */
function countingGame() {
  const asks = { paths: 0, bodies: 0, terrain: 0, pending: 0 };
  const counted =
    <A extends unknown[], R>(ask: (...a: A) => Promise<R>) =>
    async (...a: A): Promise<R> => {
      asks.pending += 1;
      try {
        return await ask(...a);
      } finally {
        asks.pending -= 1;
      }
    };
  const paths: PathSource = {
    paths: counted((list: Parameters<PathSource["paths"]>[0]) => {
      asks.paths +=
        (list.some((a) => a.analytic) ? 1 : 0) +
        (list.some((a) => !a.analytic) ? 1 : 0);
      return keplerSource.paths(list);
    }),
    bodies: counted((...a: Parameters<PathSource["bodies"]>) => {
      asks.bodies += 1;
      return keplerSource.bodies(...a);
    }),
  };
  /* Every place a few metres up, so each run is flown again down to its ground. */
  const terrain: TerrainSource = {
    label: "terrain",
    heights: async (_body, points) => {
      asks.terrain += Math.ceil(points.length / 256);
      return points.map(() => 5);
    },
  };
  return { asks, paths, terrain };
}

describe("what planning asks the game", () => {
  let stop: (() => void) | undefined;
  afterEach(() => {
    stop?.();
    stop = undefined;
    resetPlanningRun();
  });

  it("asks each path once, for every run and every flight of the craft, and again for no edit that asks the same", async () => {
    const game = countingGame();
    const { client, flying } = overTheWorker(2);
    setPredictionClient(client);
    setPathSource(game.paths);
    setTerrainSource(game.terrain);
    setPlanningSteps(planTo(5_000));
    const host = startedEditor();
    stop = host.stop;
    /* Quiet once nothing is flying or asked for three looks running. */
    const quiet = async () => {
      for (let still = 0; still < 3; ) {
        await new Promise((r) => setTimeout(r, 30));
        still = flying.count === 0 && game.asks.pending === 0 ? still + 1 : 0;
      }
    };
    await act(async () => {
      host.open();
      await quiet();
    });
    /*
     * Every run of this craft asks for the same burn from the pad: before it
     * was kept, once for each of the prediction's three sends of runs, and
     * again when the runs were flown down to their ground.
     */
    expect(game.asks).toMatchObject({ paths: 1, terrain: 1 });
    await act(async () => {
      setPlanningSteps(planTo(6_000));
      await new Promise((r) => setTimeout(r, PLANNING_SETTLE_MS));
      await quiet();
    });
    expect(game.asks).toMatchObject({ paths: 1, terrain: 2 });
  }, 300_000);

  it("asks where the bodies are once for edits whose flights stay inside what was asked", async () => {
    const game = countingGame();
    const { client, flying } = overTheWorker(2);
    setPredictionClient(client);
    setPathSource(game.paths);
    setTerrainSource(game.terrain);
    const waiting = (seconds: number): PlanStep[] => [
      ...planTo(5_000),
      { id: "wait", kind: "wait", inputs: { duration: value("s", seconds) } },
    ];
    setPlanningSteps(waiting(600));
    const host = startedEditor();
    stop = host.stop;
    const quiet = async () => {
      for (let still = 0; still < 3; ) {
        await new Promise((r) => setTimeout(r, 30));
        still = flying.count === 0 && game.asks.pending === 0 ? still + 1 : 0;
      }
    };
    await act(async () => {
      host.open(kerbinAndMun());
      await quiet();
    });
    const asked = game.asks.bodies;
    expect(asked).toBeGreaterThan(0);
    for (const steps of [
      waiting(900),
      [...waiting(900), { id: "drop", kind: "stage", inputs: {} }],
    ]) {
      await act(async () => {
        setPlanningSteps(steps);
        await new Promise((r) => setTimeout(r, PLANNING_SETTLE_MS));
        await quiet();
      });
      expect(game.asks.bodies).toBe(asked);
    }
  }, 300_000);
});
