import { describe, expect, it } from "vitest";
import { solveOrbit } from "../testing/legacy-orbit-solve";
import { value } from "../unit-system/value";
import { solve } from "./kepler";
import { buildElements, type WireOrbitElements } from "./kepler-reckoning";
import { LIVE_RUN_INPUT } from "./live-run";
import {
  bodyRadiusOf,
  solveOrbitAtEpoch,
  solveOrbitViaProvider,
  solveSelfOrbit,
} from "./orbital-solve";
import type { CoastAnswer, CoastAsk, PathSource } from "./path-source";
import { seedAtEpoch } from "./state-at-epoch";

const ut = (seconds: number) => value("ut", seconds);

/**
 * The orbital solve, pinned as a pure function before anything is wired to it.
 *
 * The fixtures are chosen so every expected figure can be written down from the
 * elements rather than recomputed by the code under test: a circular orbit at a
 * round `sma`, and a body whose radius is a round fraction of it.
 */

const MU = 3.5316e12;
const SMA = 2_000_000;
const BODY_RADIUS = 600_000;

/**
 * A circular equatorial orbit with the craft at periapsis at UT 0.
 *
 * Typed as the solve's own input rather than cast into it: the input is
 * `WireOrbitElements`, whose members are all `Quantityish`, so a literal
 * satisfies it outright and an `as unknown as` would only have hidden a
 * mismatch if one existed.
 */
function circular(sma = SMA, ecc = 0): WireOrbitElements {
  return {
    sma: { magnitude: sma },
    ecc: { magnitude: ecc },
    inc: { magnitude: 0 },
    lan: { magnitude: 0 },
    argPe: { magnitude: 0 },
    meanAnomalyAtEpoch: { magnitude: 0 },
    epoch: { magnitude: 0 },
    mu: { magnitude: MU },
  };
}

const PERIOD = 2 * Math.PI * Math.sqrt(SMA ** 3 / MU);

describe("solveOrbit", () => {
  it("gives the period the elements imply", () => {
    expect(solveOrbit(circular(), ut(0), BODY_RADIUS).period).toBeCloseTo(
      PERIOD,
      6,
    );
  });

  it("puts both apsis radii at the semi-major axis for a circle", () => {
    const s = solveOrbit(circular(), ut(0), BODY_RADIUS);
    expect(s.apoapsisRadius).toBeCloseTo(SMA, 6);
    expect(s.periapsisRadius).toBeCloseTo(SMA, 6);
  });

  it("subtracts the reference body's radius to reach an altitude", () => {
    const s = solveOrbit(circular(), ut(0), BODY_RADIUS);
    expect(s.apoapsisAlt).toBeCloseTo(SMA - BODY_RADIUS, 6);
    expect(s.periapsisAlt).toBeCloseTo(SMA - BODY_RADIUS, 6);
  });

  /**
   * The three-way discipline the caller's channel owns, passed through rather
   * than flattened: a radius that cannot be resolved yet is not the same answer
   * as one whose channel is a confirmed tombstone, and both differ from a real
   * altitude. Only the two altitude fields see it.
   */
  it("passes the body-radius discipline through to the altitudes alone", () => {
    const pending = solveOrbit(circular(), ut(0), undefined);
    expect(pending.apoapsisAlt).toBeUndefined();
    expect(pending.periapsisAlt).toBeUndefined();
    expect(pending.apoapsisRadius).toBeCloseTo(SMA, 6);

    const tombstone = solveOrbit(circular(), ut(0), null);
    expect(tombstone.apoapsisAlt).toBeNull();
    expect(tombstone.periapsisAlt).toBeNull();
    expect(tombstone.periapsisRadius).toBeCloseTo(SMA, 6);
  });

  /**
   * `sma·(1+ecc)` is still finite when `sma < 0`, just meaningless, so a finite
   * guard cannot catch this one and it needs its own check. Periapsis stays a
   * real positive radius for both signs.
   */
  it("has no apoapsis on a hyperbolic orbit, and still has a periapsis", () => {
    const s = solveOrbit(circular(-SMA, 1.5), ut(0), BODY_RADIUS);
    expect(s.apoapsisRadius).toBeNull();
    expect(s.apoapsisAlt).toBeNull();
    expect(s.periapsisRadius).toBeCloseTo(-SMA * (1 - 1.5), 6);
  });

  /**
   * `2π/n` is finite on a hyperbola and is not a period, so the shape withholds
   * it and not the arithmetic. The craft still has a place on the orbit, and
   * here it left periapsis 500 s ago, so there is no apsis ahead of it.
   */
  it("reads null for the period and the apsis countdowns on a hyperbolic orbit past periapsis, and still places the craft", () => {
    const s = solveOrbit(circular(-SMA, 1.2), ut(500), BODY_RADIUS);
    expect(s.period).toBeNull();
    expect(s.timeToAp).toBeNull();
    expect(s.timeToPe).toBeNull();
    expect(s.nextApsisType).toBeNull();
    expect(s.timeToNextApsis).toBeNull();
    expect(s.trueAnomaly).toBeGreaterThan(0);
    expect(s.trueAnomaly).toBeLessThan(180);
    expect(s.orbitalRadius).toBeGreaterThan(-SMA * (1 - 1.2));
    expect(s.periapsisAlt).toBeCloseTo(-SMA * (1 - 1.2) - BODY_RADIUS, 6);
  });

  it("reads null for every solved figure on a parabolic orbit, without throwing", () => {
    let s: ReturnType<typeof solveOrbit> | undefined;
    expect(() => {
      s = solveOrbit(circular(SMA, 1), ut(500), BODY_RADIUS);
    }).not.toThrow();
    expect(s?.period).toBeNull();
    expect(s?.trueAnomaly).toBeNull();
    expect(s?.timeToPe).toBeNull();
    expect(s?.orbitalRadius).toBeNull();
    expect(s?.apoapsisRadius).toBeNull();
  });

  it("counts down to periapsis from just past it, and names that apsis next", () => {
    // A quarter period after periapsis: apoapsis is half a period away, and periapsis three quarters, so apoapsis is next.
    const s = solveOrbit(circular(), ut(PERIOD / 4), BODY_RADIUS);
    expect(s.timeToAp).toBeCloseTo(PERIOD / 4, 3);
    expect(s.timeToPe).toBeCloseTo((PERIOD * 3) / 4, 3);
    expect(s.nextApsisType).toBe(1);
    expect(s.timeToNextApsis).toBeCloseTo(PERIOD / 4, 3);
  });

  it("advances the true anomaly with the view time, wrapped into [0, 360)", () => {
    expect(solveOrbit(circular(), ut(0), BODY_RADIUS).trueAnomaly).toBeCloseTo(
      0,
      6,
    );
    const half = solveOrbit(
      circular(),
      ut(PERIOD / 2),
      BODY_RADIUS,
    ).trueAnomaly;
    expect(half).toBeCloseTo(180, 3);
    // A full period later it is back where it started rather than at 360.
    const full = solveOrbit(circular(), ut(PERIOD), BODY_RADIUS).trueAnomaly;
    expect(full).toBeGreaterThanOrEqual(0);
    expect(full).toBeLessThan(360);
  });

  /**
   * The whole reason this is a function rather than a hook: one implementation
   * has to serve the craft's orbit and its target's, which are the same
   * `VesselOrbit` shape solved at the same instant. Nothing in here can reach
   * for a topic, so an orbit is an orbit.
   */
  it("solves a second, unrelated orbit the same way", () => {
    const target = solveOrbit(circular(SMA * 2), ut(0), BODY_RADIUS);
    expect(target.period).toBeCloseTo(
      2 * Math.PI * Math.sqrt((SMA * 2) ** 3 / MU),
      6,
    );
    expect(target.periapsisAlt).toBeCloseTo(SMA * 2 - BODY_RADIUS, 6);
  });
});

describe("solveOrbit on an eccentric orbit", () => {
  const ECC = 0.1;

  it("puts the apsis radii at sma(1 +/- ecc), with no body radius needed", () => {
    const s = solveOrbit(circular(SMA, ECC), ut(0), undefined);
    expect(s.apoapsisRadius).toBeCloseTo(SMA * (1 + ECC), 6);
    expect(s.periapsisRadius).toBeCloseTo(SMA * (1 - ECC), 6);
  });

  it("measures the orbital radius off the solved position at the view time", () => {
    const viewUt = 1_234;
    const { position } = solve(buildElements(circular(SMA, ECC)), viewUt);
    expect(
      solveOrbit(circular(SMA, ECC), ut(viewUt), BODY_RADIUS).orbitalRadius,
    ).toBeCloseTo(Math.hypot(...position), 3);
  });

  it("names periapsis next while the craft is at it", () => {
    const s = solveOrbit(circular(SMA, ECC), ut(0), BODY_RADIUS);
    expect(s.nextApsisType).toBe(-1);
    expect(s.timeToNextApsis).toBe(s.timeToPe);
    expect(s.timeToNextApsis).toBe(0);
  });

  it("names apoapsis next a moment after periapsis", () => {
    const s = solveOrbit(circular(SMA, ECC), ut(PERIOD * 0.01), BODY_RADIUS);
    expect(s.nextApsisType).toBe(1);
    expect(s.timeToNextApsis).toBe(s.timeToAp);
  });
});

describe("solveOrbit on degenerate elements", () => {
  it("answers null for the period and countdowns of a zero mu, never NaN or Infinity", () => {
    const zeroMu = { ...circular(), mu: { magnitude: 0 } };
    const s = solveOrbit(zeroMu, ut(0), BODY_RADIUS);
    expect(s.period).toBeNull();
    expect(s.timeToAp).toBeNull();
    expect(s.timeToPe).toBeNull();
  });
});

describe("bodyRadiusOf", () => {
  const table = {
    bodies: [
      { index: 1, radius: BODY_RADIUS },
      { index: 4, radius: null },
    ],
  };

  it("finds a body by its STABLE index, not its array position", () => {
    expect(bodyRadiusOf(table, 1)).toBe(BODY_RADIUS);
  });

  /**
   * The three-way discipline, which is the whole reason this is not a plain
   * lookup: four different absences, and only one of them is a confirmed one.
   */
  it("tells a confirmed absence from every other kind", () => {
    // The channel itself is a tombstone: confirmed absent.
    expect(bodyRadiusOf(null, 1)).toBeNull();
    // Not arrived yet.
    expect(bodyRadiusOf(undefined, 1)).toBeUndefined();
    // Arrived, but this body is not in it yet.
    expect(bodyRadiusOf(table, 99)).toBeUndefined();
    // Arrived, body present, but it has not reported a radius.
    expect(bodyRadiusOf(table, 4)).toBeUndefined();
    // Nothing to resolve.
    expect(bodyRadiusOf(table, null)).toBeUndefined();
  });
});

/**
 * Which of the solve survives a reckoning that declines under physics.
 *
 * The elements are osculating, so a conic cannot be carried forward from them,
 * but nothing drawn needs that: the apsides and the period are algebra on them
 * as they stand, the craft's anomaly at their own epoch is where it was when
 * they were taken, and the countdowns are the game's own at the sample's instant,
 * run down by the time since.
 */
describe("solveSelfOrbit under a declining reckoning", () => {
  const ELEMENTS = { ...circular(SMA, 0.2), referenceBodyIndex: 1 };
  const BODIES = { bodies: [{ index: 1, radius: { magnitude: BODY_RADIUS } }] };
  const UNDER_PHYSICS = {
    status: "declined" as const,
    declined: { reason: "under-physics" as const, input: "@vessel.orbit" },
  };
  /** At periapsis at UT 0, so KSP would say half a period to apoapsis and none to periapsis. */
  const WITH_KSP_COUNTDOWNS = {
    ...ELEMENTS,
    timeToAp: { magnitude: PERIOD / 2 },
    timeToPe: { magnitude: 0 },
  };

  it("answers the apsides, period and anomaly of a CURRENT reading under physics", () => {
    const s = solveSelfOrbit(ELEMENTS, UNDER_PHYSICS, BODIES, ut(500), ut(0));

    expect(s?.apoapsisRadius).toBeCloseTo(SMA * 1.2, 6);
    expect(s?.periapsisRadius).toBeCloseTo(SMA * 0.8, 6);
    expect(s?.apoapsisAlt).toBeCloseTo(SMA * 1.2 - BODY_RADIUS, 6);
    expect(s?.period).toBeCloseTo(PERIOD, 6);
    // At the elements' own epoch (UT 0, periapsis), not advanced to UT 500.
    expect(s?.trueAnomaly).toBeCloseTo(0, 6);
    expect(s?.orbitalRadius).toBeCloseTo(SMA * 0.8, 6);
  });

  it("answers a CURRENT reading the same way where no live run could be read for the figure", () => {
    const NO_RUN = {
      status: "declined" as const,
      declined: {
        reason: "input-absent" as const,
        input: LIVE_RUN_INPUT,
      },
    };
    const s = solveSelfOrbit(ELEMENTS, NO_RUN, BODIES, ut(500), ut(0));

    expect(s?.apoapsisRadius).toBeCloseTo(SMA * 1.2, 6);
    expect(s?.trueAnomaly).toBeCloseTo(0, 6);
    expect(solveSelfOrbit(ELEMENTS, NO_RUN, BODIES, ut(500))).toBeNull();
  });

  it("answers the countdowns from the game's own, at the sample instant", () => {
    const s = solveSelfOrbit(
      WITH_KSP_COUNTDOWNS,
      UNDER_PHYSICS,
      BODIES,
      ut(0),
      ut(0),
    );

    expect(s?.timeToAp).toBeCloseTo(PERIOD / 2, 6);
    expect(s?.timeToPe).toBe(0);
  });

  it("runs the countdowns down by the time since the sample", () => {
    const s = solveSelfOrbit(
      WITH_KSP_COUNTDOWNS,
      UNDER_PHYSICS,
      BODIES,
      ut(1500),
      ut(1000),
    );

    expect(s?.timeToAp).toBeCloseTo(PERIOD / 2 - 500, 6);
    // Periapsis passed 500 seconds ago, so the next one is a period after it.
    expect(s?.timeToPe).toBeCloseTo(PERIOD - 500, 6);
    expect(s?.nextApsisType).toBe(1);
    expect(s?.timeToNextApsis).toBe(s?.timeToAp);
  });

  it("gives a hyperbolic orbit no apoapsis, and its periapsis at the sample", () => {
    const flyby = {
      ...circular(-SMA, 1.5),
      referenceBodyIndex: 1,
      timeToAp: { magnitude: 1234 },
      timeToPe: { magnitude: 300 },
    };

    const at = solveSelfOrbit(flyby, UNDER_PHYSICS, BODIES, ut(0), ut(0));
    expect(at?.timeToAp).toBeNull();
    expect(at?.timeToPe).toBe(300);
    expect(at?.nextApsisType).toBe(-1);

    const later = solveSelfOrbit(flyby, UNDER_PHYSICS, BODIES, ut(400), ut(0));
    expect(later?.timeToAp).toBeNull();
    expect(later?.timeToPe).toBeNull();
    expect(later?.nextApsisType).toBeNull();
  });

  it("answers no countdown for a sample that carries none", () => {
    const s = solveSelfOrbit(ELEMENTS, UNDER_PHYSICS, BODIES, ut(500), ut(0));

    expect(s?.timeToAp).toBeNull();
    expect(s?.timeToPe).toBeNull();
    expect(s?.nextApsisType).toBeNull();
    expect(s?.timeToNextApsis).toBeNull();
  });

  it("answers nothing for a STALE reading under physics: under thrust old elements describe no current orbit", () => {
    expect(
      solveSelfOrbit(WITH_KSP_COUNTDOWNS, UNDER_PHYSICS, BODIES, ut(500)),
    ).toBeNull();
  });

  it("answers nothing for any other decline", () => {
    for (const reason of [
      "beyond-horizon",
      "model-inapplicable",
      "input-absent",
      "contested",
      "insufficient-history",
    ] as const) {
      expect(
        solveSelfOrbit(
          WITH_KSP_COUNTDOWNS,
          { status: "declined", declined: { reason } },
          BODIES,
          ut(500),
          ut(0),
        ),
      ).toBeNull();
    }
  });

  it("solves at the elements' own epoch when the model is available, which is the instant the live run stamps them with", () => {
    // The control: the live run's elements are given for the instant shown, a quarter of the way round, so that is where the craft is.
    const stamped = {
      ...ELEMENTS,
      ecc: { magnitude: 0 },
      epoch: { magnitude: PERIOD / 4 },
      meanAnomalyAtEpoch: { magnitude: Math.PI / 2 },
    };
    const s = solveSelfOrbit(
      stamped,
      { status: "available" },
      BODIES,
      ut(PERIOD / 4),
      ut(0),
    );

    expect(s?.trueAnomaly).toBeCloseTo(90, 6);
    expect(s?.timeToAp).toBeCloseTo(PERIOD / 4, 3);
  });
});

describe("solveSelfOrbit at the end of a patch", () => {
  const ELEMENTS = {
    ...circular(SMA, 0.2),
    referenceBodyIndex: 1,
    encounter: { transitionUt: { magnitude: 100 } },
  };
  const BODIES = { bodies: [{ index: 1, radius: { magnitude: BODY_RADIUS } }] };
  const PAST_PATCH_END = {
    status: "declined" as const,
    declined: { reason: "beyond-horizon" as const, input: "@vessel.orbit" },
  };

  it("answers nothing for a current reading past its predicted end, which would be an advance to the end of the patch", () => {
    expect(
      solveSelfOrbit(ELEMENTS, PAST_PATCH_END, BODIES, ut(100.5), ut(90)),
    ).toBeNull();
  });

  it("answers nothing for a reading past its patch end", () => {
    expect(
      solveSelfOrbit(ELEMENTS, PAST_PATCH_END, BODIES, ut(100.5), undefined),
    ).toBeNull();
  });

  it("answers nothing once a refusal is for another reason than the patch end", () => {
    const elsewhere = {
      status: "declined" as const,
      declined: {
        reason: "beyond-horizon" as const,
        input: "@trackingStation.bodies",
      },
    };
    expect(
      solveSelfOrbit(ELEMENTS, elsewhere, BODIES, ut(100.5), ut(90)),
    ).toBeNull();
  });

  it("answers nothing for an orbit that predicts no end", () => {
    const { encounter: _, ...open } = ELEMENTS;
    expect(
      solveSelfOrbit(open, PAST_PATCH_END, BODIES, ut(100.5), ut(90)),
    ).toBeNull();
  });
});

describe("solveOrbitViaProvider", () => {
  /** A provider that answers with the conic, as the one the app elects does, and counts what it is asked. */
  function provider(over: Partial<CoastAnswer> | undefined = {}) {
    const asks: CoastAsk[] = [];
    const source: PathSource = {
      paths: async (batch) => {
        asks.push(...batch);
        return batch.map((ask) => {
          const state = solve(
            {
              ...buildElements(slanted()),
            },
            ask.toUt,
          );
          return {
            kind: "analytic" as const,
            centreBodyIndex: ask.bodyIndex,
            states: [
              { ut: ask.ut, pos: ask.pos, vel: ask.vel },
              { ut: ask.toUt, pos: state.position, vel: state.velocity },
            ],
            ...over,
          } as CoastAnswer;
        });
      },
      bodies: async () => {
        throw new Error("not asked");
      },
    };
    return { source, asks };
  }

  /** An eccentric, inclined orbit with its elements stamped at UT 100, so the instants asked about are away from it. */
  const slanted = (): WireOrbitElements & { referenceBodyIndex: number } => ({
    sma: { magnitude: SMA },
    ecc: { magnitude: 0.3 },
    inc: { magnitude: 20 },
    lan: { magnitude: 40 },
    argPe: { magnitude: 60 },
    meanAnomalyAtEpoch: { magnitude: 0.7 },
    epoch: { magnitude: 100 },
    mu: { magnitude: MU },
    referenceBodyIndex: 1,
  });

  it("gives the same figures as the conic at an instant after the epoch, read off the provider's state", async () => {
    const { source, asks } = provider();
    const answer = await solveOrbitViaProvider(
      source,
      slanted(),
      1_900,
      BODY_RADIUS,
    );
    if (!("solve" in answer)) throw new Error(answer.notKnown);
    const oracle = solveOrbit(slanted(), ut(1_900), BODY_RADIUS);
    expect(asks).toHaveLength(1);
    expect(asks[0]).toMatchObject({ bodyIndex: 1, ut: 100, toUt: 1_900 });
    for (const key of [
      "period",
      "trueAnomaly",
      "timeToAp",
      "timeToPe",
      "apoapsisRadius",
      "periapsisRadius",
      "orbitalRadius",
      "apoapsisAlt",
      "periapsisAlt",
      "timeToNextApsis",
    ] as const) {
      expect(answer.solve[key]).toBeCloseTo(oracle[key] as number, 3);
    }
    expect(answer.solve.nextApsisType).toBe(oracle.nextApsisType);
  });

  it("asks nothing at the orbit's own epoch", async () => {
    const { source, asks } = provider();
    const answer = await solveOrbitViaProvider(
      source,
      slanted(),
      100,
      BODY_RADIUS,
    );
    expect(asks).toHaveLength(0);
    if (!("solve" in answer)) throw new Error(answer.notKnown);
    expect(answer.solve.trueAnomaly).toBeCloseTo(
      solveOrbit(slanted(), ut(100), BODY_RADIUS).trueAnomaly as number,
      6,
    );
  });

  it("says the provider's own words when it refuses", async () => {
    const { source } = provider({
      kind: "refused",
      refusal: "the integrator is busy",
      stillWorking: true,
    });
    expect(
      await solveOrbitViaProvider(source, slanted(), 500, BODY_RADIUS),
    ).toEqual({
      notKnown: "the integrator is busy",
    });
  });

  it.each([
    [
      "no provider is elected",
      undefined,
      500,
      "nothing is set to work out where the craft goes",
    ],
  ])("is not known when %s", async (_name, source, at, why) => {
    expect(
      await solveOrbitViaProvider(source, slanted(), at, BODY_RADIUS),
    ).toEqual({
      notKnown: why,
    });
  });

  it("is not known before the orbit's epoch, and when the path ends early or leaves the body", async () => {
    const { source } = provider();
    expect(
      await solveOrbitViaProvider(source, slanted(), 50, BODY_RADIUS),
    ).toEqual({
      notKnown: "that instant is before the orbit's own epoch",
    });
    const early = provider({
      states: [{ ut: 100, pos: [1, 1, 1], vel: [1, 1, 1] }],
    });
    expect(
      await solveOrbitViaProvider(early.source, slanted(), 500, BODY_RADIUS),
    ).toEqual({ notKnown: "the game's path ends before that instant" });
    const left = provider({ centreBodyIndex: 0 });
    expect(
      await solveOrbitViaProvider(left.source, slanted(), 500, BODY_RADIUS),
    ).toEqual({ notKnown: "the craft has left the body the orbit is about" });
  });

  it("is not known for an open orbit's period, and keeps its periapsis", async () => {
    const open = {
      ...slanted(),
      ecc: { magnitude: 1.4 },
      sma: { magnitude: -SMA },
    };
    const answer = await solveOrbitViaProvider(
      undefined,
      open,
      100,
      BODY_RADIUS,
    );
    if (!("solve" in answer)) throw new Error(answer.notKnown);
    expect(answer.solve.period).toBeNull();
    expect(answer.solve.periapsisRadius).toBeCloseTo(SMA * 0.4, 3);
  });
});

describe("a circular orbit's true anomaly", () => {
  /* Each is measured from the periapsis the elements state, which a planner adds to it */
  const stated = [
    { name: "inclined", inc: 30, lan: 40, argPe: 75 },
    { name: "equatorial", inc: 0, lan: 40, argPe: 75 },
    { name: "equatorial and retrograde", inc: 180, lan: 40, argPe: 75 },
  ];
  const orbit = (angles: (typeof stated)[number]) => ({
    ...circular(),
    referenceBodyIndex: 1,
    inc: { magnitude: angles.inc },
    lan: { magnitude: angles.lan },
    argPe: { magnitude: angles.argPe },
    meanAnomalyAtEpoch: { magnitude: (100 * Math.PI) / 180 },
  });

  it.each(
    stated,
  )("is from the stated periapsis at the epoch, $name", async (angles) => {
    const answer = await solveOrbitViaProvider(
      undefined,
      orbit(angles),
      0,
      BODY_RADIUS,
    );
    if (!("solve" in answer)) throw new Error(answer.notKnown);
    expect(answer.solve.trueAnomaly).toBeCloseTo(100, 6);
    expect(answer.solve.timeToPe).toBeCloseTo((PERIOD * 260) / 360, 4);
    expect(
      solveOrbitAtEpoch(orbit(angles), BODY_RADIUS)?.trueAnomaly,
    ).toBeCloseTo(100, 6);
  });

  it.each(
    stated,
  )("is from the stated periapsis at a later instant, $name", async (angles) => {
    const later = PERIOD / 4;
    const state = seedAtEpoch(
      buildElements({
        ...orbit(angles),
        meanAnomalyAtEpoch: { magnitude: (190 * Math.PI) / 180 },
      }),
    );
    if (!state) throw new Error("no state");
    const path: CoastAnswer = {
      kind: "integrated",
      centreBodyIndex: 1,
      states: [{ ut: later, pos: state.pos, vel: state.vel }],
    };
    const source: PathSource = {
      paths: async () => [path],
      bodies: () => Promise.reject(new Error("no body is asked for")),
    };
    const answer = await solveOrbitViaProvider(
      source,
      orbit(angles),
      later,
      BODY_RADIUS,
    );
    if (!("solve" in answer)) throw new Error(answer.notKnown);
    expect(answer.solve.trueAnomaly).toBeCloseTo(190, 6);
  });
});
