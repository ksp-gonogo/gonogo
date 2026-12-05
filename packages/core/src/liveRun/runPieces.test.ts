// @vitest-environment node

import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { type RelayedRun, runFromRelay } from "./relay";
import { cutRun, joinRun, PIECE_SAMPLES, partRun } from "./runPieces";

/* Tests run from the package folder. */
const kept = (): RelayedRun =>
  JSON.parse(
    readFileSync(
      join(
        process.cwd(),
        "src",
        "liveRun",
        "recordings",
        "space-weather-climb.json",
      ),
      "utf8",
    ),
  );

/** The stages left at the samples they change at, for a run of `n` samples: twice inside the first piece, at the first sample of the second, and at the last. */
function stagesWithin(n: number) {
  const changes: [number, Record<string, unknown>[]][] = [
    [0, [{ stage: 2 }, { stage: 1 }]],
    [3, [{ stage: 2 }, { stage: 1, dvVac: 3 }]],
    [PIECE_SAMPLES, [{ stage: 1 }]],
    [PIECE_SAMPLES + 1, [{ stage: 1, dvVac: 1 }]],
    [3 * PIECE_SAMPLES, []],
  ];
  const held = changes.filter(([from]) => from < n);
  return {
    from: held.map(([from]) => from),
    stages: held.map(([, stages]) => stages),
  };
}

/** A run of `n` samples half a second apart that holds every part a run can: places, figures, resources, stages, a target, stores and a delay. */
function full(n: number): RelayedRun {
  const column = <Entry>(f: (i: number) => Entry) =>
    Array.from({ length: n }, (_, i) => f(i));
  const t = column((i) => i * 0.5);
  const noisy = (seed: number) => column((i) => Math.sin(i * 12.9898 + seed));
  const triple = (seed: number) =>
    column((i): [number, number, number] => [i + seed, i * seed, -i]);
  return {
    generation: 7,
    startUt: 1_000,
    endUt: 1_000 + (n - 1) * 0.5,
    endReason: "the craft reaches the ground",
    gaps: ["terrain ahead of the craft is not known"],
    terminal: true,
    columns: {
      t,
      body: column(() => 1),
      altitudeAsl: noisy(1),
      orbitalSpeed: noisy(2),
      sma: noisy(3),
      ecc: noisy(4),
      inc: noisy(5),
      lan: noisy(6),
      argPe: noisy(7),
      meanAnomalyAtEpoch: noisy(8),
      mu: column(() => 3.5316e12),
      place: {
        px: noisy(9),
        py: noisy(10),
        pz: noisy(11),
        vx: noisy(12),
        vy: noisy(13),
        vz: noisy(14),
      },
      figures: {
        latitude: noisy(15),
        partCount: [12],
        timeToAp: column((i) => (i % 5 === 0 ? null : i)),
      },
      resources: {
        names: ["LiquidFuel", "ElectricCharge"],
        current: [noisy(16), [50]],
        max: [[400], [50]],
      },
      dvStages: stagesWithin(n),
    },
    target: {
      id: "vessel:abc",
      t,
      position: triple(1),
      velocity: triple(2),
      scenePosition: triple(3).slice(0, PIECE_SAMPLES + 10),
      sceneVelocity: triple(4).slice(0, PIECE_SAMPLES + 10),
      endReason: "the craft passes below the height the scene axes turn at",
    },
    stores: {
      t: t.filter((_, i) => i % 4 === 0),
      names: ["lab.data"],
      amounts: [noisy(17).filter((_, i) => i % 4 === 0)],
    },
    delay: {
      t: t.filter((_, i) => i % 10 === 0),
      kind: t.filter((_, i) => i % 10 === 0).map(() => 0 as const),
      seconds: noisy(18).filter((_, i) => i % 10 === 0),
      route: t.filter((_, i) => i % 10 === 0).map(() => ["craft", "ksc"]),
      reason: t.filter((_, i) => i % 10 === 0).map(() => ""),
      gaps: ["relays are taken to stay where they are"],
    },
    regime: { depth: 70_000, throttle: 0, resting: false },
    steps: { "air\0altitudeAsl": [{ lead: 30, residual: 12.5 }] },
  };
}

/** The run a station holds after each piece has crossed the wire as JSON and been joined in order. */
function arrived(run: RelayedRun): RelayedRun[] {
  const { head, tails } = cutRun(run);
  const held: RelayedRun[] = [JSON.parse(JSON.stringify(head)).head];
  for (const tail of tails)
    held.push(joinRun(held[held.length - 1], JSON.parse(JSON.stringify(tail))));
  return held;
}

describe("a run sent in pieces, nearest first", () => {
  it("is the run that was cut, to the last digit, once every piece is joined", () => {
    for (const run of [kept(), full(3 * PIECE_SAMPLES + 5), full(1)]) {
      const whole = JSON.parse(JSON.stringify(run));
      expect(arrived(run).at(-1)).toEqual(whole);
    }
  });

  it("is one piece when the run has no more samples than a piece holds", () => {
    const { head, tails } = cutRun(full(PIECE_SAMPLES));
    expect(tails).toEqual([]);
    expect(head.of).toBe(1);
    expect(head.head).toEqual(full(PIECE_SAMPLES));
  });

  it("holds the samples just ahead of the craft in its first piece, and everything that is not a sample", () => {
    const run = full(3 * PIECE_SAMPLES + 5);
    const { head, tails } = cutRun(run);
    expect(head.of).toBe(4);
    expect(tails.map((tail) => tail.index)).toEqual([1, 2, 3]);
    expect(head.head.columns.t).toEqual(run.columns.t.slice(0, PIECE_SAMPLES));
    expect(head.until).toBe(run.columns.t[PIECE_SAMPLES - 1]);
    expect(head.head.endUt).toBe(run.endUt);
    expect(head.head.steps).toEqual(run.steps);
    expect(head.head.columns.figures?.partCount).toEqual([12]);
    expect(tails.at(-1)?.until).toBe(run.endUt - run.startUt);
  });

  it("reads the same at every sample it holds while pieces are still to come, and nothing past them", () => {
    const run = kept();
    const whole = runFromRelay(run);
    const { head } = cutRun(run);
    const part = runFromRelay(
      partRun(head.head, head.until, "the rest is still to come"),
    );
    expect(part.endUt).toBe(run.startUt + head.until);
    expect(part.endReason).toBe("the rest is still to come");
    for (const t of head.head.columns.t.slice(0, -1)) {
      const ut = run.startUt + t;
      expect(part.stateAt(ut)).toEqual(whole.stateAt(ut));
      expect(part.figuresAt?.(ut)).toEqual(whole.figuresAt?.(ut));
    }
    expect(part.stateAt(run.startUt + head.until + 1)).toBeUndefined();
    expect(whole.stateAt(run.startUt + head.until + 1)).toBeDefined();
  });
});
