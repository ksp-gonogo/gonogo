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

  it("draws the Kerbin leg along its own conic, not as a chord between its moments", () => {
    const chain = crossing();
    const points = chain?.arcs[0]?.points ?? [];
    expect(points.length).toBeGreaterThan(8);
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
