import type { PorkchopGrid, TransferSolution } from "@ksp-gonogo/core";
import {
  ANALYTIC_BODY_HORIZON,
  type OrbitElements,
  solve,
} from "@ksp-gonogo/sitrep-client";
import { describe, expect, it } from "vitest";
import type { CelestialBody } from "../TrackingStation/useCelestialBodies";
import { placedAt, posesOf } from "../test/bodyPoses";
import {
  bodyTrueLongitudeDeg,
  buildTransferPorkchop,
  celestialToOrbitElements,
  computeTransfer,
  nextGridWindow,
  parentMu,
  phaseAngleDeg,
  porkchopAxes,
  porkchopGridQuantum,
  quantiseGridUt,
  type ReachEntry,
  reachEntries,
  reachFromPorkchops,
  reachVerdict,
  transferDestinations,
  upcomingWindows,
  windowStatus,
} from "./transferData";

const MU_SUN = 1.32712440018e20;
const MU_EARTH = 3.986004418e14;
const MU_MARS = 4.282837e13;
const DAY = 86400;
const DEG = Math.PI / 180;

function mkBody(
  over: Partial<CelestialBody> & { index: number },
): CelestialBody {
  return {
    name: null,
    referenceBody: null,
    radius: null,
    soi: null,
    gravParameter: null,
    semiMajorAxis: null,
    eccentricity: null,
    inclination: null,
    lan: null,
    argumentOfPeriapsis: null,
    meanAnomalyAtEpoch: null,
    epoch: null,
    // Geometry fixtures: every body here is unbounded and analytic.
    horizon: ANALYTIC_BODY_HORIZON,
    deterministic: true,
    period: null,
    mass: null,
    geeASL: null,
    escapeVelocity: null,
    hillSphere: null,
    rotationPeriod: null,
    initialRotation: null,
    tidallyLocked: null,
    rotates: null,
    hasOcean: null,
    description: null,
    atmosphere: null,
    hasAtmosphere: null,
    maxAtmosphere: null,
    hasOxygen: null,
    figures: {
      radius: null,
      mass: null,
      surfaceGravity: null,
      dayLength: null,
      atmosphereDepth: null,
    },
    ...over,
  };
}

const sun = mkBody({ index: 0, name: "Sun", gravParameter: MU_SUN });
const earth = mkBody({
  index: 1,
  name: "Earth",
  referenceBody: "Sun",
  gravParameter: MU_EARTH,
  semiMajorAxis: 1.495978707e11,
  eccentricity: 0,
  inclination: 0,
  lan: 0,
  argumentOfPeriapsis: 0,
  meanAnomalyAtEpoch: 0,
  epoch: 0,
  period: 365.256 * DAY,
});
placedAt(earth, 0);
const mars = mkBody({
  index: 2,
  name: "Mars",
  referenceBody: "Sun",
  gravParameter: MU_MARS,
  semiMajorAxis: 2.279392e11,
  eccentricity: 0,
  inclination: 0,
  lan: 0,
  argumentOfPeriapsis: 0,
  meanAnomalyAtEpoch: 44.3 * DEG,
  epoch: 0,
  period: 686.98 * DAY,
});
placedAt(mars, 44.3);
const bodies = [sun, earth, mars];
const poses = posesOf(bodies);

/** A stand-in for the game's propagation provider: the bodies on their catalogue conics, as a test's fixed answer. */
function providerStates() {
  const states = (body: CelestialBody) => {
    const elements = celestialToOrbitElements(body, bodies);
    if (!elements) throw new Error("the fixture body has no elements");
    return (ut: number) => solve(elements, ut);
  };
  return {
    propagateOrigin: states(earth),
    propagateDest: states(mars),
  };
}

describe("transferData bridge", () => {
  it("parentMu resolves the shared parent's μ", () => {
    expect(parentMu(earth, bodies)).toBe(MU_SUN);
    expect(parentMu(sun, bodies)).toBeNull();
  });

  it("bodyTrueLongitudeDeg = (Ω+ω)+ν, wrapped", () => {
    expect(bodyTrueLongitudeDeg(earth, poses)).toBeCloseTo(0, 6);
    expect(bodyTrueLongitudeDeg(mars, poses)).toBeCloseTo(44.3, 6);
  });

  it("bodyTrueLongitudeDeg takes the node and periapsis as degrees, as the catalogue states them", () => {
    const tilted = placedAt(
      mkBody({ ...mars, lan: 350, argumentOfPeriapsis: 20 }),
      30,
    );
    expect(bodyTrueLongitudeDeg(tilted, posesOf([tilted]))).toBeCloseTo(40, 6);
  });

  it("bodyTrueLongitudeDeg is unknown while the body has no pose", () => {
    expect(bodyTrueLongitudeDeg(mars, undefined)).toBeNull();
  });

  it("phaseAngleDeg = dest longitude − origin longitude", () => {
    expect(phaseAngleDeg(earth, mars, poses)).toBeCloseTo(44.3, 6);
  });

  it("celestialToOrbitElements converts the catalogue's degrees to the radians the solver takes", () => {
    const tilted = mkBody({
      ...mars,
      inclination: 5.1,
      lan: 49.6,
      argumentOfPeriapsis: 286.5,
    });
    const el = celestialToOrbitElements(tilted, bodies);
    expect(el?.inc).toBeCloseTo(5.1 * DEG, 9);
    expect(el?.lan).toBeCloseTo(49.6 * DEG, 9);
    expect(el?.argPe).toBeCloseTo(286.5 * DEG, 9);
  });

  it("the grid's default propagation puts a tilted body where its elements do", () => {
    const tilted = mkBody({
      ...mars,
      inclination: 30,
      lan: 90,
      argumentOfPeriapsis: 0,
      meanAnomalyAtEpoch: 0,
    });
    const el = celestialToOrbitElements(tilted, bodies);
    const state = solve(el as OrbitElements, 0);
    // At periapsis with the node at 90 degrees the body sits on the +y axis of its plane.
    expect(state.position[0]).toBeCloseTo(0, 0);
    expect(state.position[1]).toBeCloseTo(tilted.semiMajorAxis as number, -3);
  });

  it("celestialToOrbitElements carries the parent μ and the epoch", () => {
    const el = celestialToOrbitElements(mars, bodies);
    expect(el).not.toBeNull();
    if (!el) return;
    expect(el.mu).toBe(MU_SUN);
    expect(el.sma).toBe(2.279392e11);
    expect(el.meanAnomalyAtEpoch).toBeCloseTo(44.3 * DEG, 9);
  });

  it("celestialToOrbitElements returns null when elements are missing", () => {
    expect(celestialToOrbitElements(sun, bodies)).toBeNull();
  });

  it("transferDestinations lists same-parent siblings only", () => {
    expect(transferDestinations(earth, bodies).map((b) => b.name)).toEqual([
      "Mars",
    ]);
    // Sun (no parent) has no siblings here.
    expect(transferDestinations(sun, bodies)).toEqual([]);
  });

  it("computeTransfer produces a GO solution when phase sits on the ideal", () => {
    const sol = computeTransfer({
      origin: earth,
      dest: mars,
      bodies,
      poses,
      parkingRadius: 6.571e6,
      nowUt: 0,
    });
    expect(sol).not.toBeNull();
    if (!sol) return;
    expect(sol.status).toBe("go");
    expect(sol.ejectionDeltaV).toBeCloseTo(3613, -2);
  });

  it("buildTransferPorkchop returns a grid with a finite best cell", () => {
    const grid = buildTransferPorkchop({
      origin: earth,
      dest: mars,
      bodies,
      nowUt: 0,
      departureSamples: 12,
      arrivalSamples: 12,
      ...providerStates(),
    });
    expect(grid).not.toBeNull();
    if (!grid) return;
    expect(grid.cells).toHaveLength(12);
    expect(grid.best).not.toBeNull();
    expect(grid.best && Number.isFinite(grid.best.deltaV)).toBe(true);
    expect(grid.best && grid.best.deltaV > 0).toBe(true);
  });

  /*
   * A correct Earth to Mars window is a fully solved SMOOTH BOWL with a single
   * central minimum. `nowUt` sits well before the window so the departure axis
   * is not clamped and the bowl is symmetric around its known optimum (UT 0).
   */
  it("buildTransferPorkchop is a hole-free bowl with an interior minimum", () => {
    const N = 16;
    const grid = buildTransferPorkchop({
      origin: earth,
      dest: mars,
      bodies,
      nowUt: -10 * 365 * DAY,
      centerDepUt: 0,
      departureSamples: N,
      arrivalSamples: N,
      ...providerStates(),
    });
    expect(grid).not.toBeNull();
    if (!grid?.best) return;

    // No holes: every cell solved.
    const nulls = grid.cells
      .flat()
      .filter((c) => c.deltaV == null || !Number.isFinite(c.deltaV));
    expect(nulls).toHaveLength(0);

    // The best cell is interior; an edge minimum means the window missed the optimum.
    expect(grid.best.i).toBeGreaterThan(0);
    expect(grid.best.i).toBeLessThan(N - 1);
    expect(grid.best.j).toBeGreaterThan(0);
    expect(grid.best.j).toBeLessThan(N - 1);

    // All four corners cost strictly more than the centre.
    const corner = (i: number, j: number) => grid.cells[i][j].deltaV ?? 0;
    const best = grid.best.deltaV;
    expect(corner(0, 0)).toBeGreaterThan(best);
    expect(corner(0, N - 1)).toBeGreaterThan(best);
    expect(corner(N - 1, 0)).toBeGreaterThan(best);
    expect(corner(N - 1, N - 1)).toBeGreaterThan(best);
  });

  // The instants a caller pre-fetches must be the instants the grid then asks about.
  it("porkchopAxes names exactly the instants the grid it describes asks about", () => {
    const input = {
      origin: earth,
      dest: mars,
      bodies,
      nowUt: -10 * 365 * DAY,
      centerDepUt: 0,
      departureSamples: 8,
      arrivalSamples: 8,
    };
    const axes = porkchopAxes(input);
    const grid = buildTransferPorkchop({ ...input, ...providerStates() });
    expect(axes).not.toBeNull();
    expect(grid).not.toBeNull();
    if (!axes || !grid) return;

    expect(grid.cells.map((row) => row[0].depUt)).toEqual(axes.departureUts);
    expect(grid.cells[0].map((cell) => cell.arrUt)).toEqual(axes.arrivalUts);
  });

  // The grid must read the states it is given: fed states the catalogue conic cannot produce, they must come back out.
  it("buildTransferPorkchop propagates through the states it is given", () => {
    const base = {
      origin: earth,
      dest: mars,
      bodies,
      nowUt: -10 * 365 * DAY,
      centerDepUt: 0,
      departureSamples: 8,
      arrivalSamples: 8,
    };
    const asked: { origin: number[]; dest: number[] } = {
      origin: [],
      dest: [],
    };
    // Both bodies frozen, a quarter turn apart: a well-conditioned 90-degree transfer that the moving conic cannot reproduce at any instant.
    const injected = buildTransferPorkchop({
      ...base,
      propagateOrigin: (ut) => {
        asked.origin.push(ut);
        return { position: [1.5e11, 0, 0], velocity: [0, 29780, 0] };
      },
      propagateDest: (ut) => {
        asked.dest.push(ut);
        return { position: [0, 2.28e11, 0], velocity: [-24070, 0, 0] };
      },
    });
    const local = buildTransferPorkchop({ ...base, ...providerStates() });
    expect(injected?.best).toBeTruthy();
    expect(local?.best).toBeTruthy();
    if (!injected?.best || !local?.best) return;

    // Once per axis line rather than once per cell: `buildPorkchop` caches per UT.
    expect(asked.origin).toHaveLength(8);
    expect(asked.dest).toHaveLength(8);

    expect(injected.best.deltaV).not.toBeCloseTo(local.best.deltaV, 0);
  });
});

describe("upcomingWindows", () => {
  const DAY = 86400;
  const SYNODIC = 780 * DAY;

  function mkGrid(
    bestDepUt: number,
    bestDv: number,
    departureVInf = 2945,
    arrivalVInf = 2650,
  ): PorkchopGrid {
    return {
      cells: [
        [
          {
            depUt: bestDepUt,
            arrUt: bestDepUt + 1e7,
            tofSec: 1e7,
            deltaV: bestDv,
          },
        ],
      ],
      departureUts: [bestDepUt],
      arrivalUts: [bestDepUt + 1e7],
      best: {
        depUt: bestDepUt,
        arrUt: bestDepUt + 1e7,
        tofSec: 259 * DAY,
        deltaV: bestDv,
        i: 0,
        j: 0,
        departureVInf,
        arrivalVInf,
        solution: { v1: [0, 0, 0], v2: [0, 0, 0] },
      },
      minDeltaV: bestDv,
      maxDeltaV: bestDv,
    };
  }

  function mkSolution(
    overrides: Partial<TransferSolution> = {},
  ): TransferSolution {
    return {
      idealPhaseDeg: 44.3,
      currentPhaseDeg: 44.3,
      phaseDeltaDeg: 0,
      status: "go",
      synodicPeriodSec: SYNODIC,
      waitSeconds: 0,
      nowUt: 0,
      departureUt: 0,
      transferTimeSec: 259 * DAY,
      arrivalUt: 259 * DAY,
      vInf: 2945,
      ejectionDeltaV: 3511,
      ejectionAngleDeg: 151,
      ...overrides,
    };
  }

  /** A 200 km-ish parking orbit about Earth, the one `mkSolution`'s coplanar burn was worked for. */
  const DEPARTURE = { muOrigin: MU_EARTH, parkingRadius: 6.571e6 };
  const listed = (
    solution: TransferSolution,
    grids: readonly (PorkchopGrid | null)[],
    nowUt: number,
    count: number,
  ) => upcomingWindows(solution, grids, DEPARTURE, nowUt, count);

  it("gives a window with no porkchop its phase-angle date and transit, and no v∞", () => {
    const sol = mkSolution({ departureUt: 100 * DAY });
    const empty: PorkchopGrid = {
      cells: [],
      departureUts: [],
      arrivalUts: [],
      best: null,
      minDeltaV: null,
      maxDeltaV: null,
    };
    for (const grids of [[], [empty]]) {
      const windows = listed(sol, grids, 0, 3);
      expect(windows.map((w) => w.departureUt)).toEqual([
        100 * DAY,
        100 * DAY + SYNODIC,
        100 * DAY + 2 * SYNODIC,
      ]);
      for (const w of windows) {
        expect(w).toMatchObject({
          transferTimeSec: 259 * DAY,
          arrivalUt: (w.departureUt ?? 0) + 259 * DAY,
          deltaV: null,
        });
      }
    }
  });

  it("takes each window's date, transfer time and Δv from its own grid's optimum", () => {
    const sol = mkSolution({ departureUt: 100 * DAY });
    const windows = listed(
      sol,
      [mkGrid(130 * DAY, 5600), mkGrid(905 * DAY, 5900), null],
      0,
      3,
    );
    expect(windows[0].departureUt).toBe(130 * DAY);
    expect(windows[0].waitSeconds).toBe(130 * DAY);
    expect(windows[0].transferTimeSec).toBe(259 * DAY);
    expect(windows[0].arrivalUt).toBe(389 * DAY);
    expect(windows.map((w) => w.deltaV)).toEqual([5600, 5900, null]);
    expect(windows[1].departureUt).toBe(905 * DAY);
  });

  it("works each window's ejection burn from that window's own departure v∞", () => {
    const windows = listed(
      mkSolution(),
      [mkGrid(0, 5600, 2945), mkGrid(SYNODIC, 7000, 5000), null],
      0,
      3,
    );
    expect(windows[0].ejectionDeltaV).toBeCloseTo(3613, -1);
    expect(windows[1].ejectionDeltaV).toBeCloseTo(4308, -1);
    expect(windows[1].ejectionAngleDeg).toBeCloseTo(135.1, 0);
    // The coplanar figure stands in where there is no porkchop
    expect(windows[2].ejectionDeltaV).toBe(3511);
    expect(windows[2].ejectionAngleDeg).toBe(151);
  });

  it("reads the phase verdict from the listed window's date", () => {
    const sol = mkSolution({ status: "off" });
    const statusAt = (departUt: number) =>
      windowStatus(listed(sol, [mkGrid(departUt, 5600)], 0, 1)[0], sol);
    expect(statusAt(0)).toBe("go");
    // 780 d synodic: 10 d is 4.6 degrees off, 100 d is 46
    expect(statusAt(10 * DAY)).toBe("soon");
    expect(statusAt(100 * DAY)).toBe("off");
    expect(windowStatus(undefined, sol)).toBe("off");
  });

  it("clamps a negative countdown to zero (window already at now)", () => {
    const windows = listed(mkSolution(), [mkGrid(0, 5600)], 500 * DAY, 1);
    expect(windows[0].waitSeconds).toBe(0);
  });

  it("returns a single window when the synodic period is degenerate", () => {
    const windows = listed(
      mkSolution({ synodicPeriodSec: Number.POSITIVE_INFINITY }),
      [mkGrid(0, 5600)],
      0,
      4,
    );
    expect(windows).toHaveLength(1);
  });
});

describe("reachEntries: what this craft can get to, and on what", () => {
  const venus = mkBody({
    index: 3,
    name: "Venus",
    referenceBody: "Sun",
    gravParameter: 3.24859e14,
    radius: 6.0518e6,
    maxAtmosphere: 2.5e5,
    semiMajorAxis: 1.08209e11,
    eccentricity: 0,
    inclination: 0,
    lan: 0,
    argumentOfPeriapsis: 0,
    meanAnomalyAtEpoch: 0,
    epoch: 0,
    period: 224.7 * DAY,
  });
  placedAt(venus, 0);
  const reachPoses = posesOf([earth, mars, venus]);
  // Mars needs a surface to circularise above; the shared fixture has none.
  const marsWithSurface = mkBody({
    ...mars,
    radius: 3.3895e6,
    maxAtmosphere: 1.25e5,
  });
  const reachBodies = [sun, earth, marsWithSurface, venus];
  const R_LEO = 6.571e6;

  const entries = () =>
    reachEntries({
      origin: earth,
      bodies: reachBodies,
      poses: reachPoses,
      parkingRadius: R_LEO,
      nowUt: 0,
    });

  /** The row this fixture guarantees, failing by name if it is missing. */
  const rowFor = (rows: readonly ReachEntry[], name: string): ReachEntry => {
    const row = rows.find((r) => r.body.name === name);
    if (!row) throw new Error(`no reach entry for ${name}`);
    return row;
  };

  /** A cost these fixtures produce; `null` is a fixture failure, not a figure. */
  const cost = (v: number | null): number => {
    if (v === null) throw new Error("expected a delta-v figure, got null");
    return v;
  };

  it("covers every sibling destination, cheapest first", () => {
    const rows = entries();
    expect(rows.map((r) => r.body.name).sort()).toEqual(["Mars", "Venus"]);
    expect(cost(rows[0].totalDeltaV)).toBeLessThan(cost(rows[1].totalDeltaV));
  });

  // Venus is cheaper to depart for than Mars and dearer to arrive at, so ranking on ejection alone would order them backwards.
  it("ranks on the whole trip, which reverses the departure-only order here", () => {
    const rows = entries();
    const mars_ = rowFor(rows, "Mars");
    const venus_ = rowFor(rows, "Venus");

    expect(cost(venus_.ejectionDeltaV)).toBeLessThan(
      cost(mars_.ejectionDeltaV),
    );
    expect(cost(venus_.captureDeltaV)).toBeGreaterThan(
      cost(mars_.captureDeltaV),
    );
    expect(cost(venus_.totalDeltaV)).toBeGreaterThan(cost(mars_.totalDeltaV));
    expect(rows[0].body.name).toBe("Mars");
  });

  it("quotes ejection + capture, not the porkchop's characteristic figure", () => {
    const mars_ = rowFor(entries(), "Mars");
    expect(mars_.ejectionDeltaV).toBeCloseTo(3613, -2);
    expect(mars_.captureDeltaV).toBeCloseTo(2081, -2);
    expect(mars_.totalDeltaV).toBeCloseTo(3613 + 2081, -2);
  });

  it("costs a destination from its porkchop's departure and arrival v∞", () => {
    const grid = {
      cells: [],
      departureUts: [],
      arrivalUts: [],
      minDeltaV: 15000,
      maxDeltaV: 15000,
      best: {
        depUt: 0,
        arrUt: 1e7,
        tofSec: 1e7,
        deltaV: 15000,
        departureVInf: 9000,
        arrivalVInf: 6000,
        i: 0,
        j: 0,
        solution: { v1: [0, 0, 0], v2: [0, 0, 0] },
      },
    } satisfies PorkchopGrid;
    const rows = reachFromPorkchops(
      entries(),
      new Map([[marsWithSurface.index, grid]]),
      { muOrigin: MU_EARTH, parkingRadius: R_LEO },
    );
    const mars_ = rowFor(rows, "Mars");
    const burn = (vInf: number, mu: number, r: number) =>
      Math.sqrt(vInf * vInf + (2 * mu) / r) - Math.sqrt(mu / r);
    expect(mars_.ejectionDeltaV).toBeCloseTo(burn(9000, MU_EARTH, R_LEO), 3);
    expect(mars_.captureDeltaV).toBeCloseTo(
      burn(6000, MU_MARS, 3.3895e6 + 1.25e5 + 1e4),
      3,
    );
    // Sorted on the figure shown, so Mars now comes after Venus
    expect(rows.map((r) => r.body.name)).toEqual(["Venus", "Mars"]);
  });

  // A destination whose elements have not arrived is a row with no numbers, NOT a row that vanishes.
  it("keeps a destination whose elements are incomplete, with null figures", () => {
    const halfSynced = mkBody({
      index: 4,
      name: "Halfsynced",
      referenceBody: "Sun",
      semiMajorAxis: 3e11,
      period: 900 * DAY,
    });
    const rows = reachEntries({
      origin: earth,
      bodies: [...reachBodies, halfSynced],
      poses: reachPoses,
      parkingRadius: R_LEO,
      nowUt: 0,
    });
    const row = rowFor(rows, "Halfsynced");
    expect(row.totalDeltaV).toBeNull();
    expect(row.captureDeltaV).toBeNull();
  });

  it("rows with no cost sort last, so the affordable list reads top-down", () => {
    const rows = reachEntries({
      origin: earth,
      poses: reachPoses,
      bodies: [
        ...reachBodies,
        mkBody({
          index: 4,
          name: "Halfsynced",
          referenceBody: "Sun",
          semiMajorAxis: 3e11,
          period: 900 * DAY,
        }),
      ],
      parkingRadius: R_LEO,
      nowUt: 0,
    });
    expect(rows[rows.length - 1].body.name).toBe("Halfsynced");
  });
});

describe("reachVerdict: the band, not a boolean", () => {
  const cost = { ejectionDeltaV: 1000, captureDeltaV: 500, totalDeltaV: 1500 };

  it("affords the whole trip: GO", () => {
    expect(reachVerdict(cost, 2000, 0)).toBe("go");
  });

  it("affords departure but not capture: a different answer from unreachable", () => {
    expect(reachVerdict(cost, 1200, 0)).toBe("one-way");
  });

  it("cannot afford departure: no", () => {
    expect(reachVerdict(cost, 500, 0)).toBe("no");
  });

  // The model is coplanar, so within 10% of the ejection threshold reads MARGINAL rather than a crisp answer.
  it("reads marginal within a tenth of the ejection threshold, either side", () => {
    expect(reachVerdict(cost, 1000 * 1.05, 0)).toBe("marginal");
    expect(reachVerdict(cost, 1000 * 0.95, 0)).toBe("marginal");
  });

  it("spends the reserve before the verdict, so a held-back budget cannot be promised", () => {
    expect(reachVerdict(cost, 2000, 0)).toBe("go");
    expect(reachVerdict(cost, 2000, 600)).toBe("one-way");
  });

  it("has no verdict at all without a budget or without a cost", () => {
    expect(reachVerdict(cost, null, 0)).toBeNull();
    expect(reachVerdict({ ...cost, totalDeltaV: null }, 2000, 0)).toBeNull();
  });
});

describe("porkchop grid quantisation: why it scales with the chart", () => {
  const T_EARTH_MARS = 258.9 * DAY;

  it("rounds a frame-rate sequence of UTs onto one value", () => {
    const q = porkchopGridQuantum(T_EARTH_MARS);
    const base = 1_000_000;
    // Sixty frames of a 1x clock: about 16.7ms of game time each.
    const buckets = new Set(
      Array.from({ length: 60 }, (_, f) =>
        quantiseGridUt(base + f * 0.0167, q),
      ),
    );
    expect(buckets.size).toBe(1);
  });

  // At 100,000x warp a frame advances UT by ~1,670 seconds, so a fixed 60-second bucket changes every frame.
  it("still holds at 100,000x warp, where a fixed 60-second bucket would not", () => {
    const q = porkchopGridQuantum(T_EARTH_MARS);
    const base = 1_000_000;
    const utPerFrame = 0.0167 * 100_000; // ~1,670 UT-seconds per frame

    const scaled = new Set(
      Array.from({ length: 60 }, (_, f) =>
        quantiseGridUt(base + f * utPerFrame, q),
      ),
    );
    const fixed60 = new Set(
      Array.from(
        { length: 60 },
        (_, f) => Math.floor((base + f * utPerFrame) / 60) * 60,
      ),
    );

    // The scaled quantum collapses a second of frames into a handful of rebuilds; the fixed one collapses nothing.
    expect(fixed60.size).toBe(60);
    expect(scaled.size).toBeLessThan(5);
  });

  it("is far below one departure sample, so the chart cannot show the rounding", () => {
    const q = porkchopGridQuantum(T_EARTH_MARS) as number;
    // The departure axis spans 0.8·T across 32 samples.
    const oneSample = (0.8 * T_EARTH_MARS) / 31;
    expect(q).toBeLessThan(oneSample / 10);
  });

  it("declines rather than dividing by zero when there is no transfer time", () => {
    expect(porkchopGridQuantum(0)).toBeNull();
    expect(porkchopGridQuantum(Number.NaN)).toBeNull();
    // A null quantum must pass the UT through, never zero it.
    expect(quantiseGridUt(12_345, null)).toBe(12_345);
  });
});

describe("reach list recompute quantum: derived from what the column can show", () => {
  // The widget's one-Kerbin-day `reachRecomputeUt`, kept literal so a change to the widget's constant fails this.
  const KERBIN_DAY = 21_600;

  it("holds under warp, where the old 60-second bucket did not", () => {
    const base = 1_000_000;
    // 100,000x: a frame advances UT by ~1,670 seconds.
    const utPerFrame = 0.0167 * 100_000;
    const bucket = (ut: number, q: number) => Math.floor(ut / q) * q;

    const day = new Set(
      Array.from({ length: 60 }, (_, f) =>
        bucket(base + f * utPerFrame, KERBIN_DAY),
      ),
    );
    const sixtySeconds = new Set(
      Array.from({ length: 60 }, (_, f) => bucket(base + f * utPerFrame, 60)),
    );

    // A 60-second bucket changes on every frame at this warp.
    expect(sixtySeconds.size).toBe(60);
    expect(day.size).toBeLessThanOrEqual(5);
  });

  it("does not move the delta-v columns at all, which is why coarsening it is safe", () => {
    // The costs are functions of radii and μ alone.
    const mk = (nowUt: number) =>
      reachEntries({
        origin: earth,
        bodies,
        poses,
        parkingRadius: 6.571e6,
        nowUt,
      });
    const early = mk(0).find((r) => r.body.name === "Mars");
    const late = mk(500 * DAY).find((r) => r.body.name === "Mars");
    expect(early?.totalDeltaV).toBeCloseTo(late?.totalDeltaV as number, 6);
  });
});

describe("nextGridWindow", () => {
  const solution = {
    transferTimeSec: 1000,
    departureUt: 5000,
  } as TransferSolution;

  it("leaves the present out while the departure axis starts after it", () => {
    expect(nextGridWindow(solution, 100)).toEqual({
      nowUt: 0,
      centerDepUt: 5000,
    });
    expect(nextGridWindow(solution, 4000)).toEqual(
      nextGridWindow(solution, 100),
    );
  });

  it("bounds the grid at the present once that cuts into the departure axis", () => {
    expect(nextGridWindow(solution, 4800).nowUt).toBe(4800);
  });
});

describe("porkchopAxes departure span", () => {
  it("stays within one synodic period, so a window's grid never holds its neighbour's optimum", () => {
    const sun = mkBody({ index: 0, name: "Sun", gravParameter: MU_SUN });
    const inner = mkBody({
      index: 1,
      name: "Inner",
      referenceBody: "Sun",
      semiMajorAxis: 1.5e11,
    });
    const far = mkBody({
      index: 2,
      name: "Far",
      referenceBody: "Sun",
      semiMajorAxis: 1.4e12,
    });
    const period = (sma: number) => 2 * Math.PI * Math.sqrt(sma ** 3 / MU_SUN);
    const synodicPeriodSec = 1 / (1 / period(1.5e11) - 1 / period(1.4e12));
    const axes = porkchopAxes({
      origin: inner,
      dest: far,
      bodies: [sun, inner, far],
      nowUt: 0,
      centerDepUt: 5000 * 86400,
    });
    const uts = axes?.departureUts ?? [];
    expect(uts[uts.length - 1] - uts[0]).toBeCloseTo(synodicPeriodSec, 3);
  });
});
