import { gridUts, readBetween } from "@ksp-gonogo/prediction";
import { coast as coastOnConic } from "@ksp-gonogo/prediction/testing";
import { type Value, value } from "@ksp-gonogo/sitrep-sdk";
import { describe, expect, it } from "vitest";
import {
  type BurnStateAt,
  burnStateOf,
  type CurrentOrbit,
  captureAtPeri,
  captureToCircular,
  circularizeAtApo,
  circularizeAtPeri,
  customAtApsis,
  customAtUT,
  gravParameterFromState,
  hohmannRendezvous,
  hohmannToRadius,
  matchInclination,
  matchTargetPlane,
} from "./maneuver";

/**
 * Narrows a planner answer that cannot legitimately be null at the call site.
 *
 * `matchInclination` and `matchTargetPlane` answer `null` for an unbound
 * trajectory: there is no ellipse to burn on and no node to burn at. Every fixture below except `ESCAPING` is a closed orbit, so a null
 * from one of these is the function under test being wrong, and the tests that
 * do expect null (`plane-change presets return null rather than a fabricated
 * normal burn`) assert it directly instead of coming through here.
 *
 * Throwing rather than asserting non-null with `!` so the failure names the
 * function, instead of surfacing as a property access on null several lines
 * further down.
 */
function bound<Answer>(answer: Answer | null, what: string): Answer {
  if (answer === null) {
    throw new Error(`${what} answered null for a closed orbit`);
  }
  return answer;
}

const rad = (deg: number) => (deg * Math.PI) / 180;

/**
 * The stand-in for the propagation provider's path of a craft on `current`,
 * `nuDeg` along it at `now`: its answers at 512 instants a period over three
 * periods, read between. The orbit is in the reference plane with periapsis on
 * +X, which a burn's in-plane state does not depend on.
 */
function burnStateFrom(
  current: CurrentOrbit,
  nuDeg: number,
  mu: number,
  now: Value<"ut">,
): BurnStateAt {
  const e = current.eccentricity;
  const p = current.sma * (1 - e * e);
  const nu = rad(nuDeg);
  const r = p / (1 + e * Math.cos(nu));
  const speed = Math.sqrt(mu / p);
  const from = {
    pos: [r * Math.cos(nu), r * Math.sin(nu), 0] as [number, number, number],
    vel: [-speed * Math.sin(nu), speed * (e + Math.cos(nu)), 0] as [
      number,
      number,
      number,
    ],
  };
  const t0 = now.valueOf();
  const period = 2 * Math.PI * Math.sqrt(current.sma ** 3 / mu);
  const read = readBetween(
    gridUts(t0, t0 + 3 * period, 3 * 512 + 1).map((ut) => {
      const s = coastOnConic(from, mu, ut - t0);
      return { ut, position: s.pos, velocity: s.vel };
    }),
  );
  return (burnUt) => {
    const state = read(burnUt.valueOf());
    if (!state) return null;
    const swept = Math.atan2(
      from.pos[0] * state.position[1] - from.pos[1] * state.position[0],
      from.pos[0] * state.position[0] + from.pos[1] * state.position[1],
    );
    return burnStateOf(
      state.position,
      state.velocity,
      mu,
      nuDeg + (swept * 180) / Math.PI,
    );
  };
}
const ut = (seconds: number) => value("ut", seconds);
const s = (seconds: number) => value("s", seconds);

// Kerbin's gravitational parameter (m³/s²).
const KERBIN_MU = 3.5316e12;
// Equatorial radius in metres.
const KERBIN_R = 600_000;

/**
 * 100 km circular orbit at Kerbin. Used as a neutral "no-op" baseline,
 * circularising a circle should give ~zero ΔV.
 */
const KERBIN_100KM_CIRCULAR: CurrentOrbit = {
  sma: KERBIN_R + 100_000,
  eccentricity: 0,
  ApR: KERBIN_R + 100_000,
  PeR: KERBIN_R + 100_000,
  timeToAp: s(0),
  timeToPe: s(0),
};

/**
 * Elliptic orbit with 80 km peri, 150 km apo. The circularise-at-apo
 * preset should burn prograde to raise the peri to the apo altitude.
 */
const KERBIN_ELLIPTIC: CurrentOrbit = {
  sma: KERBIN_R + (80_000 + 150_000) / 2,
  eccentricity: (150_000 - 80_000) / (2 * KERBIN_R + 80_000 + 150_000),
  ApR: KERBIN_R + 150_000,
  PeR: KERBIN_R + 80_000,
  timeToAp: s(600),
  timeToPe: s(1000),
};

/** A circular orbit in the terms the planner takes, `uDeg` past its ascending node. */
const circle = (r: number, inc: number, lan: number, uDeg: number) => ({
  orbit: {
    sma: r,
    eccentricity: 0,
    ApR: r,
    PeR: r,
    timeToAp: s(0),
    timeToPe: s(0),
  } satisfies CurrentOrbit,
  inc,
  lan,
  argPe: 0,
  nu: uDeg,
});
type Flight = Omit<ReturnType<typeof circle>, "orbit"> & {
  orbit: CurrentOrbit;
};
type Vec = readonly [number, number, number];
type Motion = { pos: Vec; vel: Vec };

const cross = (a: Vec, b: Vec): Vec => [
  a[1] * b[2] - a[2] * b[1],
  a[2] * b[0] - a[0] * b[2],
  a[0] * b[1] - a[1] * b[0],
];
const unit = (v: Vec): Vec => {
  const n = Math.hypot(...v);
  return [v[0] / n, v[1] / n, v[2] / n];
};
const minus = (a: Vec, b: Vec): Vec => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];

function motionOf({ orbit, inc, lan, argPe, nu }: Flight, mu: number): Motion {
  const [i, o, u] = [rad(inc), rad(lan), rad(argPe + nu)];
  const toNode: Vec = [Math.cos(o), Math.sin(o), 0];
  const ahead: Vec = [
    -Math.sin(o) * Math.cos(i),
    Math.cos(o) * Math.cos(i),
    Math.sin(i),
  ];
  const e = orbit.eccentricity;
  const p = orbit.sma * (1 - e * e);
  const r = p / (1 + e * Math.cos(rad(nu)));
  const v = Math.sqrt(mu / p);
  const w = rad(argPe);
  const at = (c: number, d: number): Vec => [
    toNode[0] * c + ahead[0] * d,
    toNode[1] * c + ahead[1] * d,
    toNode[2] * c + ahead[2] * d,
  ];
  return {
    pos: at(r * Math.cos(u), r * Math.sin(u)),
    vel: at(
      -v * (Math.sin(u) + e * Math.sin(w)),
      v * (Math.cos(u) + e * Math.cos(w)),
    ),
  };
}

/** Flies the burns as the game makes a node's, each in the prograde, normal and radial of the path it is on. */
function fly(
  from: Motion,
  mu: number,
  burns: readonly {
    ut: Value<"ut">;
    prograde: number;
    normal: number;
    radial: number;
  }[],
): { state: Motion; ut: number } {
  let state = from;
  let now = 0;
  for (const burn of burns) {
    state = coastOnConic(state, mu, burn.ut.valueOf() - now);
    now = burn.ut.valueOf();
    const prograde = unit(state.vel);
    const normal = unit(cross(state.pos, state.vel));
    const radial = cross(prograde, normal);
    const { pos, vel } = state;
    const pushed = (k: 0 | 1 | 2) =>
      vel[k] +
      prograde[k] * burn.prograde +
      normal[k] * burn.normal +
      radial[k] * burn.radial;
    state = { pos, vel: [pushed(0), pushed(1), pushed(2)] };
  }
  return { state, ut: now };
}

/** The orbit a motion is on, worked out from the motion alone. */
function orbitOf({ pos, vel }: Motion, mu: number) {
  const r = Math.hypot(...pos);
  const sma = 1 / (2 / r - Math.hypot(...vel) ** 2 / mu);
  const h = cross(pos, vel);
  const eccentricity = Math.sqrt(
    Math.max(0, 1 - Math.hypot(...h) ** 2 / (mu * sma)),
  );
  return {
    ApR: sma * (1 + eccentricity),
    PeR: sma * (1 - eccentricity),
    pole: unit(h),
  };
}

describe("gravParameterFromState", () => {
  it("recovers μ from a circular orbit's v and r", () => {
    // For a circular orbit v = √(μ/r), so μ = v²·r.
    const r = 700_000;
    const v = Math.sqrt(KERBIN_MU / r);
    const mu = gravParameterFromState(v, r, r);
    expect(mu).toBeCloseTo(KERBIN_MU, -3);
  });

  it("recovers μ from a point on an elliptic orbit", () => {
    const a = KERBIN_ELLIPTIC.sma;
    const r = KERBIN_ELLIPTIC.ApR;
    const v = Math.sqrt(KERBIN_MU * (2 / r - 1 / a));
    const mu = gravParameterFromState(v, r, a);
    expect(mu).toBeCloseTo(KERBIN_MU, -3);
  });
});

describe("gravParameterFromState on an open orbit", () => {
  it("recovers μ from a point on a hyperbola", () => {
    const mu = 6.5138398e10;
    const a = -mu / 300 ** 2;
    const r = 5_000_000;
    const v = Math.sqrt(mu * (2 / r - 1 / a));
    expect(gravParameterFromState(v, r, a)).toBeCloseTo(mu, -3);
  });
});

describe("captureAtPeri", () => {
  // A Mun approach: 300 m/s at infinity, periapsis 10 km above the 200 km surface.
  const MUN_MU = 6.5138398e10;
  const PE_R = 210_000;
  const V_INF = 300;
  const open = {
    sma: -MUN_MU / V_INF ** 2,
    eccentricity: 1.290151,
    PeR: PE_R,
    timeToPe: value("s", 600),
  };

  it("burns retrograde by the circular speed less the periapsis speed", () => {
    const plan = captureAtPeri(open, MUN_MU, ut(1000));
    // v_pe = √(v∞² + 2μ/r) = 842.83, v_circ = √(μ/r) = 556.94
    expect(plan.prograde).toBeCloseTo(-285.891, 2);
    expect(plan.requiredDeltaV).toBeCloseTo(285.891, 2);
    expect(plan.normal).toBe(0);
    expect(plan.radial).toBe(0);
  });

  it("burns at periapsis and leaves a circular orbit at its radius", () => {
    const plan = captureAtPeri(open, MUN_MU, ut(1000));
    expect(plan.ut.magnitude).toBe(1600);
    expect(plan.projected).toMatchObject({
      sma: PE_R,
      eccentricity: 0,
      ApR: PE_R,
      PeR: PE_R,
    });
    expect(plan.projected?.period).toBeCloseTo(2369.14, 1);
  });

  it("leaves its apoapsis at a radius above the periapsis and burns less than a circular capture", () => {
    const AP_R = 1_000_000;
    const plan = captureAtPeri(open, MUN_MU, ut(1000), AP_R);
    const sma = (PE_R + AP_R) / 2;
    expect(plan.projected).toMatchObject({ sma, ApR: AP_R, PeR: PE_R });
    expect(plan.projected?.eccentricity).toBeCloseTo(
      (AP_R - PE_R) / (AP_R + PE_R),
      10,
    );
    const vAfter = Math.sqrt(MUN_MU * (2 / PE_R - 1 / sma));
    const vBefore = Math.sqrt(MUN_MU * (2 / PE_R - 1 / open.sma));
    expect(plan.prograde).toBeCloseTo(vAfter - vBefore, 6);
    expect(plan.requiredDeltaV).toBeLessThan(285.891);
  });

  it("makes the approach periapsis the apoapsis when the other radius is lower", () => {
    const LOW_R = 205_000;
    const plan = captureAtPeri(open, MUN_MU, ut(1000), LOW_R);
    expect(plan.projected).toMatchObject({ ApR: PE_R, PeR: LOW_R });
    expect(plan.prograde).toBeLessThan(0);
  });
});

describe("captureToCircular", () => {
  const MUN_MU = 6.5138398e10;
  const PE_R = 210_000;
  const open = {
    sma: -MUN_MU / 300 ** 2,
    eccentricity: 1.290151,
    PeR: PE_R,
    timeToPe: value("s", 600),
  };

  it("circularises at the apoapsis of the capture ellipse, half a period later", () => {
    const AP_R = 1_000_000;
    const seq = captureToCircular(open, MUN_MU, ut(1000), AP_R);
    if (seq === null) throw new Error("no sequence");
    const [capture, circularise] = seq.burns;
    expect(capture.ut.magnitude).toBe(1600);
    const transferSma = (PE_R + AP_R) / 2;
    const period = 2 * Math.PI * Math.sqrt(transferSma ** 3 / MUN_MU);
    expect(circularise.ut.magnitude).toBeCloseTo(1600 + period / 2, 3);
    // Circular speed at AP_R less the ellipse's speed there.
    const expected =
      Math.sqrt(MUN_MU / AP_R) -
      Math.sqrt(MUN_MU * (2 / AP_R - 1 / transferSma));
    expect(circularise.prograde).toBeCloseTo(expected, 6);
    expect(circularise.prograde).toBeGreaterThan(0);
    expect(seq.finalProjected).toMatchObject({ ApR: AP_R, PeR: AP_R });
    expect(seq.totalDeltaV).toBeCloseTo(
      capture.requiredDeltaV + circularise.requiredDeltaV,
      9,
    );
  });

  it("circularises at the periapsis of the capture ellipse when the target is below the approach periapsis", () => {
    const LOW_R = 205_000;
    const seq = captureToCircular(open, MUN_MU, ut(1000), LOW_R);
    if (seq === null) throw new Error("no sequence");
    const [capture, circularise] = seq.burns;
    expect(capture.projected).toMatchObject({ ApR: PE_R, PeR: LOW_R });
    expect(circularise.prograde).toBeLessThan(0);
    expect(seq.finalProjected).toMatchObject({ ApR: LOW_R, PeR: LOW_R });
  });

  it("needs no second burn at the approach periapsis radius", () => {
    const seq = captureToCircular(open, MUN_MU, ut(1000), PE_R);
    if (seq === null) throw new Error("no sequence");
    expect(seq.burns[1].requiredDeltaV).toBeLessThan(1e-6);
  });
});

describe("circularizeAtApo", () => {
  it("needs ~zero ΔV for an already-circular orbit", () => {
    const plan = circularizeAtApo(KERBIN_100KM_CIRCULAR, KERBIN_MU, ut(0));
    expect(Math.abs(plan.prograde)).toBeLessThan(1e-6);
    expect(plan.requiredDeltaV).toBeLessThan(1e-6);
  });

  it("returns a positive prograde burn to circularise an elliptic orbit", () => {
    const plan = circularizeAtApo(KERBIN_ELLIPTIC, KERBIN_MU, ut(1000));
    expect(plan.prograde).toBeGreaterThan(0);
    expect(plan.ut.magnitude).toBe(1000 + KERBIN_ELLIPTIC.timeToAp.magnitude);
    expect(plan.normal).toBe(0);
    expect(plan.radial).toBe(0);
  });

  it("projects a circular post-burn orbit at the apoapsis radius", () => {
    const plan = circularizeAtApo(KERBIN_ELLIPTIC, KERBIN_MU, ut(0));
    expect(plan.projected).not.toBeNull();
    expect(plan.projected?.eccentricity).toBe(0);
    expect(plan.projected?.sma).toBe(KERBIN_ELLIPTIC.ApR);
    expect(plan.projected?.ApR).toBe(KERBIN_ELLIPTIC.ApR);
    expect(plan.projected?.PeR).toBe(KERBIN_ELLIPTIC.ApR);
  });
});

describe("circularizeAtPeri", () => {
  it("returns a negative prograde burn when peri is below apo", () => {
    // Circularising at the low point requires braking, the orbit is moving too fast for a circle at that radius.
    const plan = circularizeAtPeri(KERBIN_ELLIPTIC, KERBIN_MU, ut(0));
    expect(plan.prograde).toBeLessThan(0);
    expect(plan.requiredDeltaV).toBe(Math.abs(plan.prograde));
  });

  it("projects a circle at periapsis radius", () => {
    const plan = circularizeAtPeri(KERBIN_ELLIPTIC, KERBIN_MU, ut(0));
    expect(plan.projected?.eccentricity).toBe(0);
    expect(plan.projected?.sma).toBe(KERBIN_ELLIPTIC.PeR);
  });
});

describe("customAtApsis", () => {
  it("produces an unchanged orbit for a zero-ΔV plan", () => {
    const plan = customAtApsis(
      KERBIN_ELLIPTIC,
      KERBIN_MU,
      ut(0),
      "apo",
      0,
      0,
      0,
    );
    expect(plan.requiredDeltaV).toBe(0);
    expect(plan.projected?.ApR).toBeCloseTo(KERBIN_ELLIPTIC.ApR, -2);
    expect(plan.projected?.PeR).toBeCloseTo(KERBIN_ELLIPTIC.PeR, -2);
    expect(plan.projected?.eccentricity).toBeCloseTo(
      KERBIN_ELLIPTIC.eccentricity,
      5,
    );
  });

  it("retrograde at apoapsis lowers periapsis", () => {
    const plan = customAtApsis(
      KERBIN_ELLIPTIC,
      KERBIN_MU,
      ut(0),
      "apo",
      -50,
      0,
      0,
    );
    expect(plan.projected?.PeR).toBeLessThan(KERBIN_ELLIPTIC.PeR);
    // Apoapsis unchanged: the burn happens AT apoapsis, and prograde burns at apoapsis change only the opposite apsis.
    expect(plan.projected?.ApR).toBeCloseTo(KERBIN_ELLIPTIC.ApR, -1);
  });

  it("prograde at periapsis raises apoapsis", () => {
    const plan = customAtApsis(
      KERBIN_ELLIPTIC,
      KERBIN_MU,
      ut(0),
      "peri",
      100,
      0,
      0,
    );
    expect(plan.projected?.ApR).toBeGreaterThan(KERBIN_ELLIPTIC.ApR);
    expect(plan.projected?.PeR).toBeCloseTo(KERBIN_ELLIPTIC.PeR, -1);
  });

  it("carries normal component through but doesn't reshape in-plane orbit", () => {
    const plan = customAtApsis(
      KERBIN_ELLIPTIC,
      KERBIN_MU,
      ut(0),
      "apo",
      0,
      120,
      0,
    );
    expect(plan.normal).toBe(120);
    expect(plan.requiredDeltaV).toBeCloseTo(120, 5);
    expect(plan.projected?.ApR).toBeCloseTo(KERBIN_ELLIPTIC.ApR, -1);
    expect(plan.projected?.PeR).toBeCloseTo(KERBIN_ELLIPTIC.PeR, -1);
  });

  it("returns null projection when the burn escapes (hyperbolic)", () => {
    // Huge prograde kick at apo should push past escape velocity.
    const plan = customAtApsis(
      KERBIN_ELLIPTIC,
      KERBIN_MU,
      ut(0),
      "apo",
      5000,
      0,
      0,
    );
    expect(plan.projected).toBeNull();
  });
});

describe("an unbound trajectory has no plan, and says so with null", () => {
  // The elliptical solver these presets propagate with does not describe an escape
  // trajectory, and the shared kernel refuses rather than returning a confident
  // wrong number. Refusing has to surface as an ANSWER
  // rather than as a thrown error, because a throw reaching the widget takes the
  // whole panel down over one unplannable burn. `ProjectedRows` already renders a
  // null projection as "escape / invalid".
  const ESCAPING: CurrentOrbit = { ...KERBIN_ELLIPTIC, eccentricity: 1.4 };

  /** The provider's path at an instant where the craft moves faster than escape speed: an unbound state, so the in-plane ellipse a burn is projected on does not exist. */
  const escapingState: BurnStateAt = () =>
    burnStateOf([700_000, 0, 0], [0, 5_000, 0], KERBIN_MU, 30);

  it("an unbound state has no burn state rather than a fabricated one", () => {
    expect(escapingState(ut(600))).toBeNull();
  });

  it("a bound state has one", () => {
    expect(
      burnStateOf([700_000, 0, 0], [0, 2_246, 0], KERBIN_MU, 0),
    ).not.toBeNull();
  });

  it("customAtUT yields a plan with no projection rather than throwing", () => {
    const plan = customAtUT(
      KERBIN_MU,
      ut(0),
      ut(600),
      100,
      0,
      0,
      escapingState,
    );

    expect(plan.projected).toBeNull();
    // The requested burn is still echoed back: what is unknowable is the SHAPE it would produce, not what the operator asked for.
    expect(plan.requiredDeltaV).toBeCloseTo(100, 6);
  });

  it("plane-change presets return null rather than a fabricated normal burn", () => {
    expect(
      matchInclination(ESCAPING, 30, 0, 0, KERBIN_MU, ut(0), 30, escapingState),
    ).toBeNull();
  });
});

describe("the burn state read from the provider's path", () => {
  const at = (orbit: CurrentOrbit, nu: number, at: number) =>
    bound(burnStateFrom(orbit, nu, KERBIN_MU, ut(0))(ut(at)), "burn state");

  it("is the current state at the instant the path starts", () => {
    // True anomaly 0 = at periapsis on the elliptic orbit.
    const s = at(KERBIN_ELLIPTIC, 0, 0);
    expect(s.r).toBeCloseTo(KERBIN_ELLIPTIC.PeR, -1);
    // At periapsis γ = 0.
    expect(s.flightPathAngle).toBeCloseTo(0, 6);
  });

  it("returns to the same state after one full period", () => {
    const a = KERBIN_ELLIPTIC.sma;
    const period = 2 * Math.PI * Math.sqrt((a * a * a) / KERBIN_MU);
    const at0 = at(KERBIN_ELLIPTIC, 30, 0);
    const at1 = at(KERBIN_ELLIPTIC, 30, period);
    expect(at1.r).toBeCloseTo(at0.r, -1);
    expect(at1.speed).toBeCloseTo(at0.speed, -1);
    expect(at1.flightPathAngle).toBeCloseTo(at0.flightPathAngle, 4);
    expect(at1.trueAnomalyDeg).toBeCloseTo(at0.trueAnomalyDeg, 3);
  });

  it("has constant r / speed and γ=0 on a circular orbit", () => {
    const s0 = at(KERBIN_100KM_CIRCULAR, 0, 0);
    const s1 = at(KERBIN_100KM_CIRCULAR, 0, 500);
    expect(s1.r).toBeCloseTo(s0.r, -1);
    expect(s1.speed).toBeCloseTo(s0.speed, -1);
    expect(s1.flightPathAngle).toBeCloseTo(0, 6);
  });

  it("reaches apoapsis r half a period after periapsis", () => {
    const a = KERBIN_ELLIPTIC.sma;
    const halfPeriod = Math.PI * Math.sqrt((a * a * a) / KERBIN_MU);
    const s = at(KERBIN_ELLIPTIC, 0, halfPeriod);
    expect(s.r).toBeCloseTo(KERBIN_ELLIPTIC.ApR, -1);
    expect(s.flightPathAngle).toBeCloseTo(0, 4);
    expect(s.trueAnomalyDeg).toBeCloseTo(180, 3);
  });

  it("tracks the true anomaly the burn is dragged to, read between the provider's answers", () => {
    const a = KERBIN_ELLIPTIC.sma;
    const period = 2 * Math.PI * Math.sqrt((a * a * a) / KERBIN_MU);
    const nu = (ut0: number) => at(KERBIN_ELLIPTIC, 20, ut0).trueAnomalyDeg;
    let last = nu(0);
    for (let k = 1; k <= 60; k++) {
      const next = nu((period * k) / 60 + 0.37);
      expect((next - last + 360) % 360).toBeGreaterThan(0);
      last = next;
    }
  });

  it("knows nothing at an instant the path does not reach", () => {
    const read = burnStateFrom(KERBIN_ELLIPTIC, 30, KERBIN_MU, ut(0));
    expect(read(ut(-1))).toBeNull();
    const a = KERBIN_ELLIPTIC.sma;
    const period = 2 * Math.PI * Math.sqrt((a * a * a) / KERBIN_MU);
    expect(read(ut(3 * period + 1))).toBeNull();
  });

  it("gives a plan with no projection, and no normal burn, where the provider has not answered", () => {
    const unanswered: BurnStateAt = () => null;
    expect(
      customAtUT(KERBIN_MU, ut(0), ut(600), 100, 0, 0, unanswered).projected,
    ).toBeNull();
    expect(
      matchInclination(
        KERBIN_100KM_CIRCULAR,
        0,
        0,
        0,
        KERBIN_MU,
        ut(0),
        30,
        unanswered,
      ),
    ).toBeNull();
  });
});

describe("customAtUT", () => {
  it("is a no-op for zero ΔV at any future UT", () => {
    const plan = customAtUT(
      KERBIN_MU,
      ut(0),
      ut(800),
      0,
      0,
      0,
      burnStateFrom(KERBIN_ELLIPTIC, 30, KERBIN_MU, ut(0)),
    );
    expect(plan.projected).not.toBeNull();
    expect(plan.projected?.sma).toBeCloseTo(KERBIN_ELLIPTIC.sma, -2);
    expect(plan.projected?.eccentricity).toBeCloseTo(
      KERBIN_ELLIPTIC.eccentricity,
      4,
    );
  });

  it("matches customAtApsis when burnUT lands on the next apoapsis", () => {
    const currentUT = ut(1000);
    // Start at periapsis (trueAnomaly = 0). Apoapsis is half a period later.
    const a = KERBIN_ELLIPTIC.sma;
    const halfPeriod = Math.PI * Math.sqrt((a * a * a) / KERBIN_MU);
    const orbit: CurrentOrbit = { ...KERBIN_ELLIPTIC, timeToAp: s(halfPeriod) };
    const apoPlan = customAtApsis(
      orbit,
      KERBIN_MU,
      currentUT,
      "apo",
      -100,
      0,
      0,
    );
    const utPlan = customAtUT(
      KERBIN_MU,
      currentUT,
      currentUT.plus(s(halfPeriod)),
      -100,
      0,
      0,
      burnStateFrom(orbit, 0, KERBIN_MU, currentUT),
    );
    expect(utPlan.ut.magnitude).toBe(apoPlan.ut.magnitude);
    expect(utPlan.projected?.ApR).toBeCloseTo(apoPlan.projected?.ApR ?? 0, -1);
    expect(utPlan.projected?.PeR).toBeCloseTo(apoPlan.projected?.PeR ?? 0, -1);
    expect(utPlan.projected?.eccentricity).toBeCloseTo(
      apoPlan.projected?.eccentricity ?? 0,
      4,
    );
  });

  it("yields a non-zero flight-path-angle projection mid-orbit", () => {
    // Partway between peri and apo: γ is non-zero, so the in-plane math exercises the full projectBurn (not just the apsis shortcut).
    const a = KERBIN_ELLIPTIC.sma;
    const quarterPeriod = (Math.PI / 2) * Math.sqrt((a * a * a) / KERBIN_MU);
    const plan = customAtUT(
      KERBIN_MU,
      ut(0),
      ut(quarterPeriod),
      50,
      0,
      0,
      burnStateFrom(KERBIN_ELLIPTIC, 0, KERBIN_MU, ut(0)),
    );
    expect(plan.projected).not.toBeNull();
    // Prograde boost away from an apsis raises sma.
    expect(plan.projected?.sma).toBeGreaterThan(KERBIN_ELLIPTIC.sma);
  });

  it("refuses to plan burns in the past", () => {
    const plan = customAtUT(
      KERBIN_MU,
      ut(1000),
      ut(500),
      100,
      0,
      0,
      burnStateFrom(KERBIN_ELLIPTIC, 0, KERBIN_MU, ut(1000)),
    );
    expect(plan.projected).toBeNull();
    expect(plan.ut.magnitude).toBe(500);
    expect(plan.requiredDeltaV).toBe(100);
  });
});

describe("matchInclination", () => {
  it("requires ~zero ΔV when the target equals the current inclination", () => {
    const plan = bound(
      matchInclination(
        KERBIN_100KM_CIRCULAR,
        0, // ν
        0, // argPe (AN at ν = 0)
        45, // current inc
        KERBIN_MU,
        ut(0),
        45, // same target
        burnStateFrom(KERBIN_100KM_CIRCULAR, 0, KERBIN_MU, ut(0)),
      ),
      "matchInclination",
    );
    expect(Math.abs(plan.normal)).toBeLessThan(1e-6);
    expect(plan.prograde).toBe(0);
    expect(plan.radial).toBe(0);
    expect(plan.projected?.inclination).toBeCloseTo(45, 6);
  });

  it("matches the textbook pure-inclination formula on a circular orbit", () => {
    // 100 km Kerbin circular: v ≈ sqrt(μ/r)
    const r = KERBIN_100KM_CIRCULAR.sma;
    const v = Math.sqrt(KERBIN_MU / r);
    const deltaIRad = (30 * Math.PI) / 180;
    const expected = 2 * v * Math.sin(deltaIRad / 2);

    const plan = bound(
      matchInclination(
        KERBIN_100KM_CIRCULAR,
        0,
        0,
        0, // current inc
        KERBIN_MU,
        ut(0),
        30, // target +30°
        burnStateFrom(KERBIN_100KM_CIRCULAR, 0, KERBIN_MU, ut(0)),
      ),
      "matchInclination",
    );
    expect(plan.requiredDeltaV).toBeCloseTo(expected, 0);
    expect(plan.projected?.inclination).toBeCloseTo(30, 6);
  });

  it("reverses the normal sign when the target inclination is lower", () => {
    const planUp = bound(
      matchInclination(
        KERBIN_100KM_CIRCULAR,
        0,
        0,
        0,
        KERBIN_MU,
        ut(0),
        30,
        burnStateFrom(KERBIN_100KM_CIRCULAR, 0, KERBIN_MU, ut(0)),
      ),
      "matchInclination",
    );
    const planDown = bound(
      matchInclination(
        KERBIN_100KM_CIRCULAR,
        0,
        0,
        30,
        KERBIN_MU,
        ut(0),
        0,
        burnStateFrom(KERBIN_100KM_CIRCULAR, 0, KERBIN_MU, ut(0)),
      ),
      "matchInclination",
    );
    // Same geometry → same magnitude, opposite sign.
    expect(Math.abs(planUp.normal + planDown.normal)).toBeLessThan(1e-6);
  });

  it("schedules the burn at the nearer of AN / DN", () => {
    // argPe = 0 → AN at ν = 0, DN at ν = 180. Current ν just past AN →
    // DN is nearer.
    const plan = bound(
      matchInclination(
        KERBIN_100KM_CIRCULAR,
        10, // current ν just past AN
        0, // argPe
        0,
        KERBIN_MU,
        ut(1000),
        10,
        burnStateFrom(KERBIN_100KM_CIRCULAR, 10, KERBIN_MU, ut(1000)),
      ),
      "matchInclination",
    );
    // ν needs to reach 180° (DN). On a circular orbit with period T,
    // that takes roughly (170°/360°)·T seconds.
    const period =
      2 * Math.PI * Math.sqrt(KERBIN_100KM_CIRCULAR.sma ** 3 / KERBIN_MU);
    const expectedDt = (170 / 360) * period;
    expect(plan.ut.magnitude - 1000).toBeCloseTo(expectedDt, -1);
  });
});

describe("a plane change flown as planned", () => {
  /** 100 by 400 km with its nodes away from the apsides, so the craft is climbing or falling at them. */
  const eccentric = (inc: number, lan: number): Flight => {
    const ApR = KERBIN_R + 400_000;
    const PeR = KERBIN_R + 100_000;
    return {
      orbit: {
        sma: (ApR + PeR) / 2,
        eccentricity: (ApR - PeR) / (ApR + PeR),
        ApR,
        PeR,
        timeToAp: s(0),
        timeToPe: s(0),
      },
      inc,
      lan,
      argPe: 70,
      nu: 20,
    };
  };
  const round = (inc: number, lan: number): Flight =>
    circle(KERBIN_R + 100_000, inc, lan, 20);

  it.each([
    ["a circular orbit, 6°", round(0, 0), 6, 0],
    ["a circular orbit, 60°", round(0, 0), 60, 0],
    ["a circular orbit, down 40°", round(50, 30), 10, 30],
    ["an eccentric orbit, 60°", eccentric(5, 30), 65, 30],
    ["an eccentric orbit, past the pole", eccentric(80, 30), 110, 30],
    ["a circular orbit, another node", round(30, 10), 45, 70],
    ["an eccentric orbit, another node", eccentric(30, 10), 60, 110],
  ])("reaches the plane asked for and keeps its apsides: %s", (_, craft, inc, lan) => {
    const { orbit, nu, argPe } = craft;
    const burnState = burnStateFrom(orbit, nu, KERBIN_MU, ut(0));
    const plans = [
      matchTargetPlane(
        orbit,
        nu,
        argPe,
        craft.inc,
        craft.lan,
        inc,
        lan,
        KERBIN_MU,
        ut(0),
        burnState,
      ),
      lan === craft.lan
        ? matchInclination(
            orbit,
            nu,
            argPe,
            craft.inc,
            KERBIN_MU,
            ut(0),
            inc,
            burnState,
          )
        : undefined,
    ].filter((p) => p !== undefined);

    for (const answered of plans) {
      const plan = bound(answered, "the plane change");
      const { state } = fly(motionOf(craft, KERBIN_MU), KERBIN_MU, [plan]);
      const after = orbitOf(state, KERBIN_MU);
      const [i, o] = [rad(inc), rad(lan)];
      const wanted: Vec = [
        Math.sin(i) * Math.sin(o),
        -Math.sin(i) * Math.cos(o),
        Math.cos(i),
      ];
      const off = Math.hypot(...minus(after.pole, wanted));
      expect((off * 180) / Math.PI).toBeLessThan(0.001);
      expect(Math.abs(after.ApR - orbit.ApR)).toBeLessThan(20);
      expect(Math.abs(after.PeR - orbit.PeR)).toBeLessThan(20);

      /* What the presets show beside the burn is what flying it gives. */
      expect(plan.projected?.inclination).toBeCloseTo(inc, 6);
      expect(Math.abs((plan.projected?.ApR ?? 0) - after.ApR)).toBeLessThan(20);
      expect(Math.abs((plan.projected?.PeR ?? 0) - after.PeR)).toBeLessThan(20);
      expect(plan.requiredDeltaV).toBeCloseTo(
        Math.hypot(plan.prograde, plan.normal, plan.radial),
        6,
      );
    }
  });
});

describe("matchTargetPlane", () => {
  it("requires ~zero ΔV when the target plane equals the current plane", () => {
    const plan = bound(
      matchTargetPlane(
        KERBIN_100KM_CIRCULAR,
        45, // ν
        20, // argPe
        30, // inc
        50, // LAN
        30, // target inc (same)
        50, // target LAN (same)
        KERBIN_MU,
        ut(0),
        burnStateFrom(
          KERBIN_100KM_CIRCULAR,
          45, // target LAN (same)
          KERBIN_MU,
          ut(0),
        ),
      ),
      "matchTargetPlane",
    );
    expect(Math.abs(plan.normal)).toBeLessThan(1e-6);
    expect(plan.requiredDeltaV).toBeLessThan(1e-6);
  });

  it("reduces to pure inclination change when LAN matches", () => {
    // Same LAN → the relative-plane intersection is our own AN/DN line, so matchTargetPlane should produce the same ΔV as matchInclination.
    const targetInc = 30;
    const tp = bound(
      matchTargetPlane(
        KERBIN_100KM_CIRCULAR,
        10,
        0,
        0,
        0,
        targetInc,
        0,
        KERBIN_MU,
        ut(0),
        burnStateFrom(KERBIN_100KM_CIRCULAR, 10, KERBIN_MU, ut(0)),
      ),
      "matchTargetPlane",
    );
    const mi = bound(
      matchInclination(
        KERBIN_100KM_CIRCULAR,
        10,
        0,
        0,
        KERBIN_MU,
        ut(0),
        targetInc,
        burnStateFrom(KERBIN_100KM_CIRCULAR, 10, KERBIN_MU, ut(0)),
      ),
      "matchInclination",
    );
    expect(Math.abs(tp.normal)).toBeCloseTo(Math.abs(mi.normal), 0);
  });

  it("produces a non-zero ΔV when only LAN differs", () => {
    const plan = bound(
      matchTargetPlane(
        KERBIN_100KM_CIRCULAR,
        0,
        0,
        10, // non-zero inc so the LAN distinction matters geometrically
        0,
        10,
        45, // LAN shifted 45° → relative plane differs
        KERBIN_MU,
        ut(0),
        burnStateFrom(
          KERBIN_100KM_CIRCULAR,
          0, // LAN shifted 45° → relative plane differs
          KERBIN_MU,
          ut(0),
        ),
      ),
      "matchTargetPlane",
    );
    expect(plan.requiredDeltaV).toBeGreaterThan(0);
    expect(plan.projected?.inclination).toBeCloseTo(10, 6);
  });
});

describe("hohmannToRadius", () => {
  // 200 km circular target from a 100 km circular start.
  const KERBIN_200KM = KERBIN_R + 200_000;

  it("returns null for a non-positive targetR", () => {
    expect(
      hohmannToRadius(KERBIN_100KM_CIRCULAR, KERBIN_MU, ut(0), 0),
    ).toBeNull();
    expect(
      hohmannToRadius(KERBIN_100KM_CIRCULAR, KERBIN_MU, ut(0), -10),
    ).toBeNull();
  });

  it("returns null when μ is non-positive", () => {
    expect(
      hohmannToRadius(KERBIN_100KM_CIRCULAR, 0, ut(0), KERBIN_200KM),
    ).toBeNull();
  });

  it("matches the textbook ΔV for circular→circular raise (Kerbin 100→200 km)", () => {
    const seq = hohmannToRadius(
      KERBIN_100KM_CIRCULAR,
      KERBIN_MU,
      ut(0),
      KERBIN_200KM,
    );
    expect(seq).not.toBeNull();
    if (!seq) return;

    // Closed-form vis-viva: dv1 = v_t(r1) − v_circ(r1); dv2 = v_circ(r2) − v_t(r2).
    const r1 = KERBIN_R + 100_000;
    const r2 = KERBIN_200KM;
    const at = (r1 + r2) / 2;
    const vCircR1 = Math.sqrt(KERBIN_MU / r1);
    const vCircR2 = Math.sqrt(KERBIN_MU / r2);
    const vTransR1 = Math.sqrt(KERBIN_MU * (2 / r1 - 1 / at));
    const vTransR2 = Math.sqrt(KERBIN_MU * (2 / r2 - 1 / at));
    const expectedDv1 = vTransR1 - vCircR1;
    const expectedDv2 = vCircR2 - vTransR2;

    expect(seq.burns[0].prograde).toBeCloseTo(expectedDv1, 3);
    expect(seq.burns[1].prograde).toBeCloseTo(expectedDv2, 3);
    expect(seq.totalDeltaV).toBeCloseTo(
      Math.abs(expectedDv1) + Math.abs(expectedDv2),
      3,
    );
  });

  it("burns are pure prograde, no normal or radial components", () => {
    const seq = hohmannToRadius(
      KERBIN_100KM_CIRCULAR,
      KERBIN_MU,
      ut(0),
      KERBIN_200KM,
    );
    if (!seq) throw new Error("expected sequence");
    for (const b of seq.burns) {
      expect(b.normal).toBe(0);
      expect(b.radial).toBe(0);
    }
  });

  it("schedules burn 2 half a transfer period after burn 1", () => {
    const seq = hohmannToRadius(
      KERBIN_100KM_CIRCULAR,
      KERBIN_MU,
      ut(0),
      KERBIN_200KM,
    );
    if (!seq) throw new Error("expected sequence");
    const at = (KERBIN_R + 100_000 + KERBIN_200KM) / 2;
    const halfPeriod = Math.PI * Math.sqrt((at * at * at) / KERBIN_MU);
    expect(seq.burns[1].ut.minus(seq.burns[0].ut).magnitude).toBeCloseTo(
      halfPeriod,
      3,
    );
  });

  it("final orbit is circular at targetR", () => {
    const seq = hohmannToRadius(
      KERBIN_100KM_CIRCULAR,
      KERBIN_MU,
      ut(0),
      KERBIN_200KM,
    );
    if (!seq) throw new Error("expected sequence");
    expect(seq.finalProjected).not.toBeNull();
    expect(seq.finalProjected?.eccentricity).toBe(0);
    expect(seq.finalProjected?.ApR).toBe(KERBIN_200KM);
    expect(seq.finalProjected?.PeR).toBe(KERBIN_200KM);
  });

  it("transfer ellipse spans r1 and targetR", () => {
    const seq = hohmannToRadius(
      KERBIN_100KM_CIRCULAR,
      KERBIN_MU,
      ut(0),
      KERBIN_200KM,
    );
    if (!seq) throw new Error("expected sequence");
    expect(seq.transferEllipse).not.toBeNull();
    expect(seq.transferEllipse?.PeR).toBe(KERBIN_R + 100_000);
    expect(seq.transferEllipse?.ApR).toBe(KERBIN_200KM);
  });

  it("both burns are negative when lowering to a smaller radius", () => {
    // 200 km → 100 km circular: brake at apo to lower opposite peri, then brake at peri to circularise.
    const start: CurrentOrbit = {
      sma: KERBIN_200KM,
      eccentricity: 0,
      ApR: KERBIN_200KM,
      PeR: KERBIN_200KM,
      timeToAp: s(0),
      timeToPe: s(0),
    };
    const seq = hohmannToRadius(start, KERBIN_MU, ut(0), KERBIN_R + 100_000);
    if (!seq) throw new Error("expected sequence");
    expect(seq.burns[0].prograde).toBeLessThan(0);
    expect(seq.burns[1].prograde).toBeLessThan(0);
  });

  it("default heuristic picks peri when raising, apo when lowering", () => {
    // Raise from elliptic. Heuristic should burn at peri (timeToPe = 1000).
    const raise = hohmannToRadius(
      KERBIN_ELLIPTIC,
      KERBIN_MU,
      ut(0),
      KERBIN_R + 300_000,
    );
    if (!raise) throw new Error("expected raise sequence");
    expect(raise.burns[0].ut.magnitude).toBe(
      KERBIN_ELLIPTIC.timeToPe.magnitude,
    );

    // Lower from elliptic. Heuristic should burn at apo (timeToAp = 600).
    const lower = hohmannToRadius(
      KERBIN_ELLIPTIC,
      KERBIN_MU,
      ut(0),
      KERBIN_R + 50_000,
    );
    if (!lower) throw new Error("expected lower sequence");
    expect(lower.burns[0].ut.magnitude).toBe(
      KERBIN_ELLIPTIC.timeToAp.magnitude,
    );
  });

  it("respects explicit fromApsis override", () => {
    // Force apo-first even though we're raising: the burn UT should match timeToAp, not timeToPe.
    const seq = hohmannToRadius(
      KERBIN_ELLIPTIC,
      KERBIN_MU,
      ut(0),
      KERBIN_R + 300_000,
      "apo",
    );
    if (!seq) throw new Error("expected sequence");
    expect(seq.burns[0].ut.magnitude).toBe(KERBIN_ELLIPTIC.timeToAp.magnitude);
  });

  it("zero ΔV when target equals current circular radius", () => {
    const seq = hohmannToRadius(
      KERBIN_100KM_CIRCULAR,
      KERBIN_MU,
      ut(0),
      KERBIN_R + 100_000,
    );
    if (!seq) throw new Error("expected sequence");
    expect(seq.totalDeltaV).toBeCloseTo(0, 6);
  });
});

describe("hohmannRendezvous", () => {
  // Coplanar circular vessel @100km, target circular @200km, clean Hohmann.
  const VESSEL_100KM_CIRCULAR_RICH = {
    ...KERBIN_100KM_CIRCULAR,
    trueAnomaly: 0,
    argPe: 0,
    inc: 0,
    lan: 0,
  };
  const TARGET_200KM_CIRCULAR = {
    sma: KERBIN_R + 200_000,
    PeR: KERBIN_R + 200_000,
    inclinationDeg: 0,
    lanDeg: 0,
    argPeDeg: 0,
    trueAnomalyDeg: 90, // 90° ahead of vessel
    period: 2 * Math.PI * Math.sqrt((KERBIN_R + 200_000) ** 3 / KERBIN_MU),
  };

  it("returns null on degenerate inputs", () => {
    const v = VESSEL_100KM_CIRCULAR_RICH;
    expect(
      hohmannRendezvous(
        v,
        0,
        0,
        0,
        0,
        0,
        ut(0),
        TARGET_200KM_CIRCULAR,
        0,
        burnStateFrom(v, 0, 0, ut(0)),
      ),
    ).toBeNull();
    expect(
      hohmannRendezvous(
        v,
        0,
        0,
        0,
        0,
        KERBIN_MU,
        ut(0),
        {
          ...TARGET_200KM_CIRCULAR,
          PeR: 0,
        },
        0,
        burnStateFrom(v, 0, KERBIN_MU, ut(0)),
      ),
    ).toBeNull();
  });

  it("coplanar case produces 2 burns (no plane match)", () => {
    const v = VESSEL_100KM_CIRCULAR_RICH;
    const seq = hohmannRendezvous(
      v,
      v.trueAnomaly,
      v.argPe,
      v.inc,
      v.lan,
      KERBIN_MU,
      ut(0),
      TARGET_200KM_CIRCULAR,
      0,
      burnStateFrom(v, v.trueAnomaly, KERBIN_MU, ut(0)),
    );
    if (!seq) throw new Error("expected sequence");
    expect(seq.burns).toHaveLength(2);
    // Both prograde burns positive (raising)
    expect(seq.burns[0].prograde).toBeGreaterThan(0);
    expect(seq.burns[1].prograde).toBeGreaterThan(0);
    expect(seq.burns[0].normal).toBe(0);
    expect(seq.burns[1].normal).toBe(0);
  });

  it("inclined target prepends a plane-match burn", () => {
    const v = VESSEL_100KM_CIRCULAR_RICH;
    const seq = hohmannRendezvous(
      v,
      v.trueAnomaly,
      v.argPe,
      v.inc,
      v.lan,
      KERBIN_MU,
      ut(0),
      { ...TARGET_200KM_CIRCULAR, inclinationDeg: 5 },
      0,
      burnStateFrom(v, v.trueAnomaly, KERBIN_MU, ut(0)),
    );
    if (!seq) throw new Error("expected sequence");
    expect(seq.burns).toHaveLength(3);
    // First burn is the plane match, with the retrograde part that keeps the orbit's speed
    expect(seq.burns[0].prograde).toBeLessThan(0);
    expect(Math.abs(seq.burns[0].prograde)).toBeLessThan(
      Math.abs(seq.burns[0].normal),
    );
    expect(Math.abs(seq.burns[0].normal)).toBeGreaterThan(0);
    expect(seq.burns[0].radial).toBe(0);
    // Subsequent burns are the Hohmann, prograde-only
    expect(seq.burns[1].normal).toBe(0);
    expect(seq.burns[2].normal).toBe(0);
  });

  it("plane-match threshold is 0.5°, below that, no plane match", () => {
    const v = VESSEL_100KM_CIRCULAR_RICH;
    const seqLow = hohmannRendezvous(
      v,
      v.trueAnomaly,
      v.argPe,
      v.inc,
      v.lan,
      KERBIN_MU,
      ut(0),
      { ...TARGET_200KM_CIRCULAR, inclinationDeg: 0.3 },
      0,
      burnStateFrom(v, v.trueAnomaly, KERBIN_MU, ut(0)),
    );
    if (!seqLow) throw new Error("expected sequence");
    expect(seqLow.burns).toHaveLength(2);
  });

  it("burn 2 is half a transfer period after burn 1", () => {
    const v = VESSEL_100KM_CIRCULAR_RICH;
    const seq = hohmannRendezvous(
      v,
      v.trueAnomaly,
      v.argPe,
      v.inc,
      v.lan,
      KERBIN_MU,
      ut(0),
      TARGET_200KM_CIRCULAR,
      0,
      burnStateFrom(v, v.trueAnomaly, KERBIN_MU, ut(0)),
    );
    if (!seq) throw new Error("expected sequence");
    const transferSma = (KERBIN_R + 100_000 + (KERBIN_R + 200_000)) / 2;
    const halfPeriod = Math.PI * Math.sqrt(transferSma ** 3 / KERBIN_MU);
    const [b1, b2] = seq.burns;
    expect(b2.ut.minus(b1.ut).magnitude).toBeCloseTo(halfPeriod, 3);
  });

  it("standoff > 0 increases the wait (arrives behind target)", () => {
    const v = VESSEL_100KM_CIRCULAR_RICH;
    const noStandoff = hohmannRendezvous(
      v,
      v.trueAnomaly,
      v.argPe,
      v.inc,
      v.lan,
      KERBIN_MU,
      ut(0),
      TARGET_200KM_CIRCULAR,
      0,
      burnStateFrom(v, v.trueAnomaly, KERBIN_MU, ut(0)),
    );
    const withStandoff = hohmannRendezvous(
      v,
      v.trueAnomaly,
      v.argPe,
      v.inc,
      v.lan,
      KERBIN_MU,
      ut(0),
      TARGET_200KM_CIRCULAR,
      500,
      burnStateFrom(v, v.trueAnomaly, KERBIN_MU, ut(0)),
    );
    if (!noStandoff || !withStandoff) throw new Error("expected sequences");
    // Same Hohmann ΔV (standoff doesn't change radii, just timing)
    expect(withStandoff.burns[0].prograde).toBeCloseTo(
      noStandoff.burns[0].prograde,
      3,
    );
    // But burn 1 happens later (or at most a synodic period earlier, not equal)
    expect(withStandoff.burns[0].ut.magnitude).not.toBe(
      noStandoff.burns[0].ut.magnitude,
    );
  });

  it("eccentric target rendezvous radius is target.PeR, not target.sma", () => {
    // Target with PeR = 150 km, ApR = 250 km (ecc = ~0.077).
    const peR = KERBIN_R + 150_000;
    const apR = KERBIN_R + 250_000;
    const eccTargetSma = (peR + apR) / 2;
    const eccTarget: typeof TARGET_200KM_CIRCULAR = {
      sma: eccTargetSma,
      PeR: peR,
      inclinationDeg: 0,
      lanDeg: 0,
      argPeDeg: 0,
      trueAnomalyDeg: 0,
      period: 2 * Math.PI * Math.sqrt(eccTargetSma ** 3 / KERBIN_MU),
    };
    const v = VESSEL_100KM_CIRCULAR_RICH;
    const seq = hohmannRendezvous(
      v,
      v.trueAnomaly,
      v.argPe,
      v.inc,
      v.lan,
      KERBIN_MU,
      ut(0),
      eccTarget,
      0,
      burnStateFrom(v, v.trueAnomaly, KERBIN_MU, ut(0)),
    );
    if (!seq) throw new Error("expected sequence");
    // Final orbit should be circular at PeR, not at SMA.
    expect(seq.finalProjected?.ApR).toBe(peR);
    expect(seq.finalProjected?.PeR).toBe(peR);
  });

  it("totalDeltaV sums all burns' magnitudes", () => {
    const v = VESSEL_100KM_CIRCULAR_RICH;
    const seq = hohmannRendezvous(
      v,
      v.trueAnomaly,
      v.argPe,
      v.inc,
      v.lan,
      KERBIN_MU,
      ut(0),
      { ...TARGET_200KM_CIRCULAR, inclinationDeg: 5 },
      0,
      burnStateFrom(v, v.trueAnomaly, KERBIN_MU, ut(0)),
    );
    if (!seq) throw new Error("expected sequence");
    const summed = seq.burns.reduce((s, b) => s + b.requiredDeltaV, 0);
    expect(seq.totalDeltaV).toBeCloseTo(summed, 6);
  });

  function rendezvous(craft: Flight, target: Flight) {
    const seq = hohmannRendezvous(
      craft.orbit,
      craft.nu,
      craft.argPe,
      craft.inc,
      craft.lan,
      KERBIN_MU,
      ut(0),
      {
        sma: target.orbit.sma,
        PeR: target.orbit.PeR,
        inclinationDeg: target.inc,
        lanDeg: target.lan,
        argPeDeg: target.argPe,
        trueAnomalyDeg: target.nu,
        period: 2 * Math.PI * Math.sqrt(target.orbit.sma ** 3 / KERBIN_MU),
      },
      0,
      burnStateFrom(craft.orbit, craft.nu, KERBIN_MU, ut(0)),
    );
    if (!seq) throw new Error("expected sequence");
    const from = motionOf(craft, KERBIN_MU);
    const end = fly(from, KERBIN_MU, seq.burns);
    const there = coastOnConic(motionOf(target, KERBIN_MU), KERBIN_MU, end.ut);
    return {
      seq,
      from,
      miss: Math.hypot(...minus(end.state.pos, there.pos)),
      closing: Math.hypot(...minus(end.state.vel, there.vel)),
    };
  }

  const at = ([km, inc, lan, u]: readonly [number, number, number, number]) =>
    circle(KERBIN_R + km * 1000, inc, lan, u);

  it.each([
    ["5.9° apart, raising", [200, 0, 0, 40], [400, 5.9, 30, 200]],
    ["5.9° apart, lowering", [400, 5.9, 30, 200], [200, 0, 0, 40]],
    ["both inclined, nodes apart", [200, 30, 10, 0], [350, 45, 70, 120]],
    ["a wide plane change", [200, 5, 0, 10], [300, 60, 100, 300]],
  ] as const)("burns flown as planned meet the target: %s", (_, from, to) => {
    const { miss, closing } = rendezvous(at(from), at(to));
    expect(miss).toBeLessThan(1);
    expect(closing).toBeLessThan(0.01);
  });

  it("a target within half a degree is met to within the angle left between the planes", () => {
    const { seq, miss } = rendezvous(
      at([200, 51.6, 10, 0]),
      at([400, 51.8, 10.3, 120]),
    );
    expect(seq.burns).toHaveLength(2);
    // 0.31° at a radius of 1,000 km
    expect(miss).toBeLessThan(5_450);
  });

  it("a plane match before a transfer leaves the orbit's size and shape as they were", () => {
    const craft = circle(KERBIN_R + 200_000, 0, 0, 40);
    const { seq, from } = rendezvous(
      craft,
      circle(KERBIN_R + 400_000, 5.9, 30, 200),
    );
    const [match] = seq.burns;
    const { state } = fly(from, KERBIN_MU, [match]);
    const speed = Math.hypot(...state.vel);
    const r = Math.hypot(...state.pos);
    expect(1 / (2 / r - speed ** 2 / KERBIN_MU)).toBeCloseTo(
      craft.orbit.sma,
      0,
    );
    const pole = unit(cross(state.pos, state.vel));
    expect((Math.acos(pole[2]) * 180) / Math.PI).toBeCloseTo(5.9, 4);

    expect(match.projected?.ApR).toBeCloseTo(craft.orbit.ApR, 0);
    expect(match.projected?.PeR).toBeCloseTo(craft.orbit.PeR, 0);
    expect(match.projected?.inclination).toBeCloseTo(5.9, 6);
    expect(match.requiredDeltaV).toBeCloseTo(
      2 * Math.sqrt(KERBIN_MU / craft.orbit.sma) * Math.sin(rad(5.9) / 2),
      2,
    );
  });
});
