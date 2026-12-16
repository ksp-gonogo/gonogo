import { askedOnce } from "@ksp-gonogo/core/test";
import {
  createPredictionPool,
  type PredictionInput,
  type PredictionSystem,
  type WorkerLike,
} from "@ksp-gonogo/prediction";
import { conicPlaces, keplerSource } from "@ksp-gonogo/prediction/testing";
import {
  createRequestHandler,
  type WorkerResponse,
} from "@ksp-gonogo/prediction/worker";
import { TelemetryClient, TelemetryProvider } from "@ksp-gonogo/sitrep-client";
import {
  type CoastAsk,
  PerfBudget,
  TrajectoryKind,
  value,
} from "@ksp-gonogo/sitrep-sdk";
import { getPathSource } from "@ksp-gonogo/sitrep-sdk/spine";
import { StubTransport } from "@ksp-gonogo/sitrep-sdk/testing";
import { act, render } from "@ksp-gonogo/test-utils";
import { afterEach, describe, expect, it, vi } from "vitest";
import kerbalX from "../../../prediction/src/__fixtures__/kerbal-x-mun.input.json";
import { PlanningPredictionFeeder } from "./PlanningPredictionFeeder";

type Sent = Parameters<StubTransport["send"]>[0];

/** A seed as it is on the wire, its figures plain numbers. */
interface WireSeed {
  bodyIndex: number;
  mu: number;
  ut: number;
  toUt: number;
  x: number;
  y: number;
  z: number;
  vx: number;
  vy: number;
  vz: number;
  maxPoints: number;
  firstPoint?: number;
  lastPoint?: number;
  stretches?: number[];
  centreBodyIndex?: number;
  fromUt?: number;
  burn?: {
    ut: number;
    forceX: number;
    forceY: number;
    forceZ: number;
    mass: number;
    massFlow: number;
  }[];
}

/** The Sun, Kerbin and the Mun as the game sends them, at `ut`. */
function system(ut: number): NonNullable<PredictionSystem> {
  const still = { ecc: 0, inc: 0, lan: 0, argPe: 0, epoch: 0 };
  const placed: NonNullable<PredictionSystem> = {
    ut,
    bodies: [
      { name: "Sun", index: 0, radius: 261_600_000, mu: 1.1723327948324905e18 },
      {
        name: "Kerbin",
        index: 1,
        parent: "Sun",
        radius: 600_000,
        mu: 3_531_600_000_000,
        soi: 84_159_286.47963049,
        atmosphere: { depth: 70_000 },
        rotationPeriod: 21_549.425183089825,
        initialRotation: 90,
        orbit: {
          ...still,
          sma: 13_599_840_256,
          meanAnomalyAtEpoch: 3.14000010490417,
        },
      },
      {
        name: "Mun",
        index: 2,
        parent: "Kerbin",
        radius: 200_000,
        mu: 65_138_397_520.78069,
        soi: 2_429_559.1165647474,
        rotationPeriod: 138_984.37657447575,
        initialRotation: 230,
        orbit: {
          ...still,
          sma: 12_000_000,
          meanAnomalyAtEpoch: 1.70000004768372,
        },
      },
    ],
  };
  return { ...placed, ephemeris: conicPlaces(placed) };
}

const WORKERS = 4;
const PATHS = "system.trajectory.fromState";

const seedsOf = (args: unknown): WireSeed[] =>
  JSON.parse(JSON.stringify(args)).seeds;

/** A game that answers every path at once, so the next ask is never held back by a reply, and notes what each command sent it. */
class MeteredGame extends StubTransport {
  readonly sent: { at: number; bytes: number; command: string }[] = [];

  constructor(private readonly readsStretches = true) {
    super();
    this.setCommandHandler((command, args) => {
      if (command !== PATHS) throw new Error(`not answered here: ${command}`);
      return this.paths(seedsOf(args));
    });
  }

  override send(message: Sent): void {
    if (message.type === "command-request")
      this.sent.push({
        at: Date.now(),
        bytes: JSON.stringify(message).length,
        command: message.command,
      });
    super.send(message);
  }

  bytesByCommand(): Record<string, number> {
    const by: Record<string, number> = {};
    for (const { command, bytes } of this.sent)
      by[command] = (by[command] ?? 0) + bytes;
    return by;
  }

  mostBytesInOneSecond(): number {
    return Math.max(
      ...this.sent.map(({ at }) =>
        this.sent
          .filter((s) => s.at >= at && s.at < at + 1_000)
          .reduce((sum, s) => sum + s.bytes, 0),
      ),
    );
  }

  private async paths(seeds: readonly WireSeed[]) {
    if (!this.readsStretches && seeds.some((s) => s.stretches))
      throw { code: "invalidEnvelope", message: "args do not fit" };
    const answers = await keplerSource.paths(
      seeds.map(
        ({ x, y, z, vx, vy, vz, burn, stretches: _, ...seed }): CoastAsk => ({
          ...seed,
          pos: [x, y, z],
          vel: [vx, vy, vz],
          ...(burn
            ? {
                burn: burn.map(({ forceX, forceY, forceZ, ...w }) => ({
                  ...w,
                  force: [forceX, forceY, forceZ],
                })),
              }
            : {}),
        }),
      ),
    );
    return {
      paths: answers?.map((answer, n) => {
        if (!answer || answer.kind === "refused")
          return { solved: false, refusal: answer?.refusal };
        const ends = seeds[n].stretches;
        const states = ends
          ? ends.flatMap((first, i) =>
              i % 2 === 0 ? answer.states.slice(first, ends[i + 1] + 1) : [],
            )
          : answer.states;
        return {
          solved: true,
          kind: TrajectoryKind.Analytic,
          centreBodyIndex: answer.centreBodyIndex,
          states: states.map(({ ut, pos, vel }) => ({
            ut,
            x: pos[0],
            y: pos[1],
            z: pos[2],
            vx: vel[0],
            vy: vel[1],
            vz: vel[2],
          })),
        };
      }),
    };
  }
}

/** The prediction's worker on this thread, its messages copied as a real one's are. */
function worker(): WorkerLike {
  const listeners: ((event: { data: WorkerResponse }) => void)[] = [];
  const handle = createRequestHandler((data) => {
    const copy = structuredClone(data);
    setTimeout(() => {
      for (const listener of listeners) listener({ data: copy });
    }, 0);
  });
  return {
    postMessage: (message) => {
      const copy = structuredClone(message);
      setTimeout(() => handle(copy), 0);
    },
    addEventListener: (_type, listener) => {
      listeners.push(listener);
    },
    terminate: () => {},
  };
}

/** The game's paths, as planning asks for them once the feeder is mounted. */
function pathsFrom(game: MeteredGame) {
  const client = new TelemetryClient(game);
  client.setDelaySource(() => 0);
  render(
    <TelemetryProvider client={client}>
      <PlanningPredictionFeeder />
    </TelemetryProvider>,
  );
  const source = getPathSource();
  if (!source) throw new Error("nothing to ask");
  return source;
}

describe("what a prediction sends the game", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  /* Each worker flies one batch of drawn runs at a time, so a batch for each is as many runs asking at once as a longer prediction ever has. */
  it("stays inside the stream's bytes-sent budget with every worker flying to the Mun", async () => {
    vi.useFakeTimers();
    const budget = PerfBudget.getAll().find(
      (b) => b.name === "Sitrep stream bytes sent/sec",
    );
    if (!budget) throw new Error("the bytes-sent budget is not there");

    const {
      ut,
      ...craft
    }: Omit<PredictionInput, "plan" | "system"> & {
      ut: number;
    } = JSON.parse(JSON.stringify(kerbalX));
    const input: PredictionInput = {
      ...craft,
      system: system(ut),
      plan: {
        steps: [
          {
            id: "launch",
            kind: "launch",
            inputs: {
              heading: value("°", 90),
              clearAltitude: value("km", 10),
            },
          },
          {
            id: "orbit",
            kind: "reach-orbit",
            inputs: { body: "Kerbin", periapsis: value("km", 80) },
          },
          {
            id: "transfer",
            kind: "transfer",
            inputs: { to: "Mun", periapsis: value("km", 30) },
          },
        ],
      },
    };

    const game = new MeteredGame();
    const paths = askedOnce(pathsFrom(game));
    const pool = createPredictionPool(Array.from({ length: WORKERS }, worker));
    let settled = false;
    const prediction = pool.predict({ input, paths, batches: WORKERS });
    const settle = () => {
      settled = true;
    };
    prediction.then(settle, settle);
    await act(async () => {
      while (!settled) await vi.advanceTimersByTimeAsync(50);
    });

    const { runs = [] } = (await prediction) ?? {};
    expect(runs.length).toBeGreaterThan(WORKERS);
    expect(runs.filter((run) => run.refused)).toEqual([]);
    expect(runs[0].steps.map((step) => step.stepId)).toEqual([
      "launch",
      "orbit",
      "transfer",
    ]);
    expect(Object.keys(game.bytesByCommand())).toEqual([PATHS]);
    expect(game.mostBytesInOneSecond()).toBeLessThan(budget.threshold);
  }, 300_000);
});

describe("stretches of one path", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  const whole: CoastAsk = {
    bodyIndex: 1,
    mu: 3_531_600_000_000,
    ut: 0,
    toUt: 1_900,
    pos: [700_000, 0, 0],
    vel: [0, 2_246, 0],
    maxPoints: 64,
  };
  const windows: CoastAsk[] = [
    { ...whole, firstPoint: 3, lastPoint: 6 },
    { ...whole, firstPoint: 20, lastPoint: 23 },
    { ...whole, firstPoint: 62, lastPoint: 70 },
  ];

  const readTwice = async (game: MeteredGame) => {
    vi.useFakeTimers();
    const source = pathsFrom(game);
    let answers: Awaited<ReturnType<typeof source.paths>>[] = [];
    await act(async () => {
      const both = (async () => [
        await source.paths(windows),
        await source.paths(windows),
      ])();
      await vi.advanceTimersByTimeAsync(5_000);
      answers = await both;
    });
    const expected = await keplerSource.paths(windows);
    return { answers, expected };
  };

  it("are asked as one seed and answered apart", async () => {
    const game = new MeteredGame();
    const { answers, expected } = await readTwice(game);

    expect(answers).toEqual([expected, expected]);
    expect(
      game.sentCommands.map((c) => seedsOf(c.args).map((s) => s.stretches)),
    ).toEqual([[[3, 6, 20, 23, 62, 70]], [[3, 6, 20, 23, 62, 70]]]);
  });

  it("are asked as a seed each once a game has refused them as one", async () => {
    const game = new MeteredGame(false);
    const { answers, expected } = await readTwice(game);

    expect(answers).toEqual([expected, expected]);
    expect(game.sentCommands.map((c) => seedsOf(c.args).length)).toEqual([
      1, 3, 3,
    ]);
  });
});
