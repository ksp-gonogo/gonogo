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
import {
  PACKED_POINT_BYTES,
  TelemetryClient,
  TelemetryProvider,
} from "@ksp-gonogo/sitrep-client";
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
import {
  PATH_REPLY_BYTES_PER_SECOND,
  PlanningPredictionFeeder,
} from "./PlanningPredictionFeeder";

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

/* Enough workers for the runs to be shared out, few enough for the test to be flown twice. */
const WORKERS = 2;
/* Two batches for each worker, so the runs a worker is given are more than it once flew together. */
const BATCHES = 2 * WORKERS;
/* The game runs its commands once a frame, every command that has reached it by then, and a path costs it about a millisecond. */
const FRAME_MS = 40;
const ASK_MS = 1;
/* The way to the game and back, each way. */
const NET_MS = 12;
const PATHS = "system.trajectory.fromState";

const seedsOf = (args: unknown): WireSeed[] =>
  JSON.parse(JSON.stringify(args)).seeds;

/** The most of `sends` bytes within any one second. */
const mostInOneSecond = (sends: readonly { at: number; bytes: number }[]) =>
  Math.max(
    0,
    ...sends.map(({ at }) =>
      sends
        .filter((s) => s.at >= at && s.at < at + 1000)
        .reduce((sum, s) => sum + s.bytes, 0),
    ),
  );

/** A game that takes a frame to answer, and notes the bytes each request sent it and the bytes of points each reply carried. */
class FramedGame extends StubTransport {
  readonly sent: { at: number; bytes: number }[] = [];
  readonly replied: { at: number; bytes: number }[] = [];
  private free = 0;

  constructor() {
    super();
    this.setCommandHandler(async (command, args) => {
      if (command !== PATHS) throw new Error(`not answered here: ${command}`);
      const seeds = seedsOf(args);
      const frame = Math.ceil((Date.now() + NET_MS) / FRAME_MS) * FRAME_MS;
      this.free = Math.max(frame, this.free) + ASK_MS * seeds.length;
      await new Promise((r) => setTimeout(r, this.free + NET_MS - Date.now()));
      const reply = await this.paths(seeds);
      this.replied.push({
        at: Date.now(),
        bytes: reply.paths.reduce(
          (sum, path) => sum + (path.states?.length ?? 0) * PACKED_POINT_BYTES,
          0,
        ),
      });
      return reply;
    });
  }

  override send(message: Sent): void {
    if (message.type === "command-request")
      this.sent.push({
        at: Date.now(),
        bytes: JSON.stringify(message).length,
      });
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

/** Flies the Mun transfer through the mounted feeder against a game of its own, a batch to a job or each worker's share in one. */
async function flown(shareInOne: boolean) {
  const game = new FramedGame();
  const client = new TelemetryClient(game);
  client.setDelaySource(() => 0);
  const { unmount } = render(
    <TelemetryProvider client={client}>
      <PlanningPredictionFeeder />
    </TelemetryProvider>,
  );
  const source = getPathSource();
  if (!source) throw new Error("nothing to ask");
  const pool = createPredictionPool(Array.from({ length: WORKERS }, worker));
  let mainAt: number | undefined;
  let settled = false;
  const prediction = pool.predict({
    input: munInput(),
    paths: askedOnce(source),
    batches: BATCHES,
    asRunsEnd: shareInOne,
    onPartial: () => {
      mainAt ??= Date.now();
    },
  });
  const settle = () => {
    settled = true;
  };
  prediction.then(settle, settle);
  await act(async () => {
    while (!settled) await vi.advanceTimersByTimeAsync(4);
  });
  const ended = Date.now();
  const { runs = [] } = (await prediction) ?? {};
  pool.dispose();
  unmount();
  /* The pacers are the page's, so the next flight starts with their second clear. */
  await act(async () => {
    await vi.advanceTimersByTimeAsync(5_000);
  });
  return {
    runs,
    spreadMs: ended - (mainAt ?? ended),
    requests: game.sent.length,
    sentInOneSecond: mostInOneSecond(game.sent),
    repliedInOneSecond: mostInOneSecond(game.replied),
    replied: game.replied.reduce((sum, r) => sum + r.bytes, 0),
  };
}

describe("a prediction's drawn runs against a game that takes a frame to answer", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it("are the same runs in under three quarters of the time with each worker's share flown together, inside both byte rates", async () => {
    vi.useFakeTimers();
    const budget = PerfBudget.getAll().find(
      (b) => b.name === "Sitrep stream bytes sent/sec",
    );
    if (!budget) throw new Error("the bytes-sent budget is not there");

    const batched = await flown(false);
    const together = await flown(true);

    expect(together.runs.length).toBe(1 + BATCHES * 8);
    expect(together.runs).toEqual(batched.runs);
    /* Which asks travel in one request moves a stretch of points or two between them. */
    expect(together.replied / batched.replied).toBeCloseTo(1, 3);
    expect(together.requests).toBeLessThan(batched.requests * 0.75);
    expect(together.spreadMs).toBeLessThan(batched.spreadMs * 0.75);
    for (const flight of [batched, together]) {
      expect(flight.sentInOneSecond).toBeLessThan(budget.threshold);
      expect(flight.repliedInOneSecond).toBeLessThanOrEqual(
        PATH_REPLY_BYTES_PER_SECOND,
      );
    }
  }, 900_000);
});
