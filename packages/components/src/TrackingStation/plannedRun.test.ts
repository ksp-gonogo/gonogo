import { elementsFromState } from "@ksp-gonogo/sitrep-sdk";
import { stateAtEpoch } from "@ksp-gonogo/sitrep-sdk/spine";
import { describe, expect, it } from "vitest";
import { plannedRunChain, plannedRunSteps, type RunBody } from "./plannedRun";

const KERBIN_MU = 3.5316e12;
const MUN_MU = 6.5138398e10;

const KERBIN: RunBody = { name: "Kerbin", referenceBody: "Kerbol" };
const MUN: RunBody = { name: "Mun", referenceBody: "Kerbin" };

const KERBIN_ELEMENTS = {
  sma: 6_300_000,
  ecc: 0.9,
  inc: 0,
  lan: 0,
  argPe: 0,
  meanAnomalyAtEpoch: 0,
  epoch: 0,
  mu: KERBIN_MU,
};

const ENTRY_UT = 20_000;

const MUN_ELEMENTS = {
  sma: 1_000_000,
  ecc: 0,
  inc: 0,
  lan: 0,
  argPe: 0,
  meanAnomalyAtEpoch: 0,
  epoch: ENTRY_UT,
  mu: MUN_MU,
};

function sample(body: number, e: typeof KERBIN_ELEMENTS) {
  return {
    payload: {
      referenceBodyIndex: body,
      sma: e.sma,
      ecc: e.ecc,
      inc: e.inc,
      lan: e.lan,
      argPe: e.argPe,
      meanAnomalyAtEpoch: e.meanAnomalyAtEpoch,
      epoch: e.epoch,
      mu: e.mu,
    },
  };
}

/** A thinned coast: one Kerbin moment at the start, then the first moment inside the Mun's sphere of influence, far apart in time. */
function crossing() {
  const kerbinAtEntry = stateAtEpoch({
    ...KERBIN_ELEMENTS,
    meanAnomalyAtEpoch:
      Math.sqrt(KERBIN_MU / KERBIN_ELEMENTS.sma ** 3) * ENTRY_UT,
    epoch: ENTRY_UT,
  });
  const munRelative = stateAtEpoch(MUN_ELEMENTS);
  if (kerbinAtEntry === null || munRelative === null) throw new Error("state");
  const munOrigin = {
    x: kerbinAtEntry.pos[0] - munRelative.pos[0],
    y: kerbinAtEntry.pos[1] - munRelative.pos[1],
    z: kerbinAtEntry.pos[2] - munRelative.pos[2],
  };
  return plannedRunChain(
    [sample(1, KERBIN_ELEMENTS), sample(2, MUN_ELEMENTS)],
    "Kerbin",
    (i) => (i === 1 ? KERBIN : i === 2 ? MUN : undefined),
    (name) => (name === "Mun" ? munOrigin : null),
  );
}

describe("plannedRunChain over a thinned coast into another body's sphere of influence", () => {
  it("ends the Kerbin leg where the Mun leg starts", () => {
    const chain = crossing();
    const [kerbinLeg, munLeg] = chain?.arcs ?? [];
    const end = kerbinLeg?.points.at(-1);
    const start = munLeg?.points[0];
    expect(end).toBeDefined();
    expect(start).toBeDefined();
    if (!end || !start) return;
    const gap = Math.hypot(end.x - start.x, end.y - start.y, end.z - start.z);
    expect(gap).toBeLessThan(1_000);
  });
});

type Vec = [number, number, number];

const MUN_AT: Vec = [-12_000_000, 0, 0];

/** The pull on the craft of Kerbin and of a Mun held still, which no conic about Kerbin follows. */
function pull(p: Vec): Vec {
  const kerbin = KERBIN_MU / Math.hypot(...p) ** 3;
  const toMun: Vec = [MUN_AT[0] - p[0], MUN_AT[1] - p[1], MUN_AT[2] - p[2]];
  const mun = MUN_MU / Math.hypot(...toMun) ** 3;
  return [
    toMun[0] * mun - p[0] * kerbin,
    toMun[1] * mun - p[1] * kerbin,
    toMun[2] * mun - p[2] * kerbin,
  ];
}

/** A coast towards the Mun flown second by second, as a run that feels both bodies flies it. */
function flown(seconds: number): { at: Vec; velocity: Vec }[] {
  let at: Vec = [-7_000_000, 1_500_000, 0];
  let velocity: Vec = [-600, 100, 0];
  const out = [{ at, velocity }];
  for (let t = 0; t < seconds; t++) {
    const half = pull(at);
    const mid = velocity.map((v, i) => v + half[i] / 2) as Vec;
    at = at.map((p, i) => p + mid[i]) as Vec;
    const end = pull(at);
    velocity = mid.map((v, i) => v + end[i] / 2) as Vec;
    out.push({ at, velocity });
  }
  return out;
}

const COAST = 5_400;
const EVERY = 1_800;

/** The moment the run holds at `ut`: where the craft was and how fast it moved, stated as the orbit it was on. */
function recorded(path: ReturnType<typeof flown>, ut: number) {
  const state = path[ut];
  if (state === undefined) throw new Error("not flown");
  const e = elementsFromState(
    { position: state.at, velocity: state.velocity },
    KERBIN_MU,
    ut,
  );
  const degrees = 180 / Math.PI;
  return sample(1, {
    ...e,
    inc: e.inc * degrees,
    lan: e.lan * degrees,
    argPe: e.argPe * degrees,
  });
}

describe("plannedRunChain between two moments a run holds", () => {
  const path = flown(COAST);
  const uts = Array.from({ length: COAST / EVERY + 1 }, (_, i) => i * EVERY);
  const points =
    plannedRunChain(
      uts.map((ut) => recorded(path, ut)),
      "Kerbin",
      () => KERBIN,
      () => null,
    )?.arcs[0]?.points ?? [];

  it("draws the path the run flew, not the orbit the earlier moment alone would give", () => {
    const furthest = Math.max(
      ...points.map((p) =>
        Math.min(
          ...path.map((s) =>
            Math.hypot(p.x - s.at[0], p.y - s.at[1], p.z - s.at[2]),
          ),
        ),
      ),
    );
    /* The flown path is held once a second, so a point on it is within half a second's travel of one. */
    expect(furthest).toBeLessThan(600);
  });

  it("draws a curve between them, not a chord", () => {
    expect(points.length).toBeGreaterThan(uts.length * 2);
  });

  it("leaves a gap between moments too far apart to say what lies between, never a line across the orbit", () => {
    const rate = Math.sqrt(KERBIN_MU / MUN_ELEMENTS.sma ** 3);
    const at = (turns: number) =>
      sample(1, {
        ...MUN_ELEMENTS,
        mu: KERBIN_MU,
        epoch: (2 * Math.PI * turns) / rate,
        meanAnomalyAtEpoch: 2 * Math.PI * turns,
      });
    const chain = plannedRunChain(
      [at(0), at(0.05), at(0.1), at(2.4), at(4.7), at(4.75)],
      "Kerbin",
      () => KERBIN,
      () => null,
    );
    expect(chain?.arcs).toHaveLength(2);
    expect(chain?.crossings).toHaveLength(0);
    const nearest = Math.min(
      ...(chain?.arcs ?? []).flatMap(({ points }) =>
        points.slice(1).map((p, i) => {
          const q = points[i] ?? p;
          return Math.hypot((p.x + q.x) / 2, (p.y + q.y) / 2, (p.z + q.z) / 2);
        }),
      ),
    );
    expect(nearest).toBeGreaterThan(MUN_ELEMENTS.sma * 0.99);
  });
});

describe("plannedRunSteps", () => {
  const bodyAt = (index: number) => (index === 1 ? KERBIN : MUN);
  const offsetAt = () => ({ x: 0, y: 0, z: 0 });
  const run = Array.from({ length: 30 }, (_, i) =>
    sample(1, {
      ...KERBIN_ELEMENTS,
      epoch: i * 100,
      meanAnomalyAtEpoch: i * 0.1,
    }),
  );

  it("hands control back once for each moment, so a long run can be worked out between frames", () => {
    const steps = plannedRunSteps(run, "Kerbin", bodyAt, offsetAt);
    let yields = 0;
    for (;;) {
      const step = steps.next();
      if (step.done) break;
      yields++;
    }
    expect(yields).toBe(run.length);
  });

  it("ends in the chain the whole run gives", () => {
    const steps = plannedRunSteps(run, "Kerbin", bodyAt, offsetAt);
    let step = steps.next();
    while (!step.done) step = steps.next();
    expect(step.value).toEqual(
      plannedRunChain(run, "Kerbin", bodyAt, offsetAt),
    );
  });
});
