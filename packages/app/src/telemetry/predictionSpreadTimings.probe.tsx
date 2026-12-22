import { writeFileSync } from "node:fs";
import { Worker as Thread } from "node:worker_threads";
import { askedOnce, pathsHeld } from "@ksp-gonogo/core/test";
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
import { type CoastAsk, TrajectoryKind, value } from "@ksp-gonogo/sitrep-sdk";
import { getPathSource } from "@ksp-gonogo/sitrep-sdk/spine";
import { StubTransport } from "@ksp-gonogo/sitrep-sdk/testing";
import { act, render } from "@ksp-gonogo/test-utils";
import { describe, expect, it } from "vitest";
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

const WORKERS = Number(process.env.SPREAD_WORKERS ?? 2);
const BATCHES = Number(process.env.SPREAD_BATCHES ?? 6);
const DELAY_MS = Number(process.env.SPREAD_DELAY_MS ?? 0);
const OUT = process.env.SPREAD_OUT ?? "";
/* A bundled script that answers the worker's messages on a thread of its own; absent, the workers share this thread. */
const THREAD = process.env.SPREAD_THREAD ?? "";
/* "serial" answers one request at a time, each taking the delay; "any" answers each request the delay after it arrives, however many are waiting. */
const GAME = process.env.SPREAD_GAME ?? "serial";
const PATHS = "system.trajectory.fromState";

const seedsOf = (args: unknown): WireSeed[] =>
  JSON.parse(JSON.stringify(args)).seeds;

/** A game that takes `DELAY_MS` to answer a command, one at a time or any number at once as `GAME` says. */
class SlowGame extends StubTransport {
  readonly sent: number[] = [];
  seeds = 0;
  private free = 0;

  constructor() {
    super();
    this.setCommandHandler(async (command, args) => {
      if (command !== PATHS) throw new Error(`not answered here: ${command}`);
      const seeds = seedsOf(args);
      this.seeds += seeds.length;
      this.free =
        (GAME === "any" ? Date.now() : Math.max(Date.now(), this.free)) +
        DELAY_MS;
      await new Promise((r) => setTimeout(r, this.free - Date.now()));
      return this.paths(seeds);
    });
  }

  override send(message: Sent): void {
    if (message.type === "command-request") this.sent.push(Date.now());
    super.send(message);
  }

  private async paths(seeds: readonly WireSeed[]) {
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
      paths: (answers ?? []).map((answer, n) => {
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

/* Every request a worker sent the page for paths: when, which worker, how many asks. */
const workerAsks: [number, number, number][] = [];
let workersMade = 0;

/** The prediction's worker on this thread, its messages copied as a real one's are. */
function worker(): WorkerLike {
  const listeners: ((event: { data: WorkerResponse }) => void)[] = [];
  const me = workersMade++;
  const handle = createRequestHandler((data) => {
    const sent = data as { type: string; asks?: unknown[] };
    if (sent.type === "paths-ask")
      workerAsks.push([Date.now(), me, sent.asks?.length ?? -1]);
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

/** The prediction's worker on a thread of its own. */
function thread(): WorkerLike {
  const made = new Thread(THREAD);
  return {
    postMessage: (message) => made.postMessage(message),
    addEventListener: (_type, listener) => {
      made.on("message", (data: WorkerResponse) => listener({ data }));
    },
    terminate: () => void made.terminate(),
  };
}

const munInput = (): PredictionInput => {
  const {
    ut,
    ...craft
  }: Omit<PredictionInput, "plan" | "system"> & {
    ut: number;
  } = JSON.parse(JSON.stringify(kerbalX));
  return {
    ...craft,
    system: system(ut),
    plan: {
      steps: [
        {
          id: "launch",
          kind: "launch",
          inputs: { heading: value("°", 90), clearAltitude: value("km", 10) },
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
};

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** Flies the Mun transfer once whole, or with a second prediction asked for `secondAfterMs` after the first one's main run, which ends the flight at the second's main run. */
async function flown(secondAfterMs?: number) {
  const game = new SlowGame();
  const client = new TelemetryClient(game);
  client.setDelaySource(() => 0);
  const { unmount } = render(
    <TelemetryProvider client={client}>
      <PlanningPredictionFeeder />
    </TelemetryProvider>,
  );
  const source = getPathSource();
  if (!source) throw new Error("nothing to ask");
  const paths = askedOnce(source);
  const pool = createPredictionPool(
    Array.from({ length: WORKERS }, THREAD ? thread : worker),
  );
  const t0 = Date.now();
  let mainAt: number | undefined;
  let requestsAtMain = 0;
  let firstDrawnAt: number | undefined;
  const drawnAt: number[] = [];
  let settled = false;
  let secondAsked: number | undefined;
  let secondMainAt: number | undefined;
  let requestsAtSecond = 0;
  const settle = () => {
    settled = true;
  };
  const second = () => {
    secondAsked = Date.now();
    requestsAtSecond = game.sent.length;
    void pool.predict({
      input: munInput(),
      paths,
      batches: BATCHES,
      asRunsEnd: true,
      onPartial: () => {
        secondMainAt ??= Date.now();
        settle();
      },
    });
  };
  let seen = 0;
  const prediction = pool.predict({
    input: munInput(),
    paths,
    batches: BATCHES,
    asRunsEnd: true,
    onPartial: (p) => {
      if (mainAt === undefined) {
        mainAt = Date.now();
        requestsAtMain = game.sent.length;
        if (secondAfterMs !== undefined) setTimeout(second, secondAfterMs);
      }
      if (p.runs.length > 1) firstDrawnAt ??= Date.now();
      for (; seen < p.runs.length - 1; seen++) drawnAt.push(Date.now() - t0);
    },
  });
  if (secondAfterMs === undefined) prediction.then(settle, settle);
  await act(async () => {
    while (!settled) await wait(20);
  });
  const ended = Date.now();
  const { runs = [] } =
    secondAfterMs === undefined ? ((await prediction) ?? {}) : {};
  pool.dispose();
  await act(async () => {
    await wait(500);
  });
  unmount();
  return {
    runs,
    mainMs: (mainAt ?? ended) - t0,
    mainRequests: requestsAtMain,
    firstDrawnMs: (firstDrawnAt ?? ended) - t0,
    medianDrawnMs: drawnAt[drawnAt.length >> 1],
    wholeMs: ended - t0,
    requests: game.sent.length,
    seeds: game.seeds,
    held: pathsHeld(paths),
    secondFirstPassMs:
      secondAsked === undefined
        ? undefined
        : (secondMainAt ?? ended) - secondAsked,
    secondRequests: game.sent.length - requestsAtSecond,
  };
}

describe("timings of a prediction's spread", () => {
  it("are written out", async () => {
    if (!OUT)
      throw new Error("Set SPREAD_OUT to the path the figures are written to");
    const whole = await flown();
    const { runs, ...figures } = whole;
    writeFileSync(`${OUT}.runs.json`, JSON.stringify(runs));
    writeFileSync(`${OUT}.asks.json`, JSON.stringify(workerAsks));
    const again = await flown(3_000);
    const line = {
      delayMs: DELAY_MS,
      workers: WORKERS,
      drawn: runs.length - 1,
      ...figures,
      secondFirstPassMs: again.secondFirstPassMs,
      secondRequests: again.secondRequests,
    };
    writeFileSync(`${OUT}.json`, JSON.stringify(line));
    expect(runs.length).toBe(1 + BATCHES * 8);
  }, 3_600_000);
});
