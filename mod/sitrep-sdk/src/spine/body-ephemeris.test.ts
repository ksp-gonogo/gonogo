import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  PropagationHorizonKind,
  TrajectoryKind,
} from "../__generated__/contract";
import { PerfBudget } from "../perf/PerfBudget";
import { standInFor } from "../testing/body-ephemeris-stand-in";
import { stockBodies } from "./__fixtures__/stock-catalogue";
import {
  deriveTrueAnomalyDeg,
  trueAnomalyOfStateDeg,
} from "./body-derivations";
import {
  BODY_EPHEMERIS,
  type BodyEphemeris,
  type BodyEphemerisDemand,
  createBodyEphemeris,
  ephemerisGrid,
} from "./body-ephemeris";
import { bodyOrbitCurveFrom } from "./body-orbit-curve";
import { systemPosesAt, systemPosesFrom } from "./body-pose";
import { elementsOf, parentOf } from "./catalogue-elements";
import { type CelestialFacts, deriveCelestialFacts } from "./celestial-facts";
import { solve } from "./kepler";
import {
  type BodyAnswer,
  type BodyAsk,
  getPathSource,
  type PathSource,
  setPathSource,
} from "./path-source";
import { systemInstantAt, systemInstantOf } from "./reference-frame";

const facts = deriveCelestialFacts(stockBodies());
const UT = 315_000;

function named(name: string) {
  const body = facts.bodies.find((b) => b.name === name);
  if (!body) throw new Error(`no ${name}`);
  const parent = parentOf(facts, body);
  if (!parent) throw new Error(`${name} has no parent`);
  return { body, parent };
}

/** A source that answers only when the test says, the way the game does. */
function heldSource(ephemeris: BodyEphemeris) {
  const asked: BodyEphemerisDemand[] = [];
  ephemeris.setSource({ ask: (demands) => asked.push(...demands) });
  const answerAll = () => {
    for (const demand of asked.splice(0)) {
      const elements = elementsOf(demand.body, demand.parent);
      if (!elements) throw new Error("no elements");
      const uts = ephemerisGrid(demand.body, demand.parent, demand.ut);
      ephemeris.answer(
        demand,
        uts,
        uts.map((ut) => solve(elements, ut)),
      );
    }
  };
  return { asked, answerAll };
}

const flush = () => new Promise<void>((resolve) => queueMicrotask(resolve));

describe("BodyEphemeris", () => {
  it("has no state for a body nobody has answered for, and places nothing", () => {
    const ephemeris = createBodyEphemeris();
    const { body, parent } = named("Kerbin");
    expect(ephemeris.read(body, parent, UT)).toBeNull();
    const poses = systemPosesFrom(facts, ephemeris, UT, null);
    expect(poses.poseByIndex[body.index].currency).toBe("withdrawn");
    expect(poses.poseByIndex[body.index].position).toBeNull();
  });

  it("asks once per body on a microtask, and reads the answer once it lands", async () => {
    const ephemeris = createBodyEphemeris();
    const { asked, answerAll } = heldSource(ephemeris);
    const { body, parent } = named("Mun");
    expect(ephemeris.read(body, parent, UT)).toBeNull();
    expect(ephemeris.read(body, parent, UT + 1)).toBeNull();
    expect(asked).toHaveLength(0);
    await flush();
    expect(asked).toHaveLength(1);
    answerAll();
    const read = ephemeris.read(body, parent, UT + 1);
    const elements = elementsOf(body, parent);
    if (!read || !elements) throw new Error("unanswered");
    const exact = solve(elements, UT + 1).position;
    expect(read.position[0]).toBeCloseTo(exact[0], 0);
    expect(read.position[1]).toBeCloseTo(exact[1], 0);
  });

  it("does not ask again while an ask is out, nor while what it holds is well inside the answer", async () => {
    const ephemeris = createBodyEphemeris();
    const { asked, answerAll } = heldSource(ephemeris);
    const { body, parent } = named("Duna");
    ephemeris.read(body, parent, UT);
    await flush();
    answerAll();
    for (let i = 0; i < 100; i++) ephemeris.read(body, parent, UT + i);
    await flush();
    expect(asked).toHaveLength(0);
  });

  it("asks for the next stretch before a moving read runs off the end of what it holds", async () => {
    const ephemeris = createBodyEphemeris();
    const { answerAll } = heldSource(ephemeris);
    const { body, parent } = named("Ike");
    ephemeris.read(body, parent, UT);
    await flush();
    answerAll();
    const period = body.period as number;
    let ut = UT;
    for (let lap = 0; lap < 1024; lap++) {
      ut += period / 512;
      expect(ephemeris.read(body, parent, ut)).not.toBeNull();
      await flush();
      answerAll();
    }
  });

  it("never reads across a gap between two separate answers", async () => {
    const ephemeris = createBodyEphemeris();
    const { answerAll } = heldSource(ephemeris);
    const { body, parent } = named("Eve");
    const period = body.period as number;
    ephemeris.read(body, parent, UT);
    await flush();
    answerAll();
    ephemeris.read(body, parent, UT + period);
    await flush();
    answerAll();
    expect(ephemeris.read(body, parent, UT + period / 2)).toBeNull();
  });

  it("does not ask again for instants the provider refused, and says nothing there", async () => {
    const ephemeris = createBodyEphemeris();
    const asked: BodyEphemerisDemand[] = [];
    ephemeris.setSource({
      answersInline: true,
      ask: (demands) => {
        for (const demand of demands) {
          asked.push(demand);
          ephemeris.refuse(
            demand,
            ephemerisGrid(demand.body, demand.parent, demand.ut),
            "No provider is elected.",
            null,
          );
        }
      },
    });
    const { body, parent } = named("Jool");
    for (let i = 0; i < 50; i++)
      expect(ephemeris.read(body, parent, UT + i)).toBeNull();
    expect(asked).toHaveLength(1);
  });

  describe("a provider still working", () => {
    beforeEach(() => vi.useFakeTimers({ toFake: ["performance"] }));
    afterEach(() => vi.useRealTimers());

    it("is asked again once the retry has passed, and not before", () => {
      const ephemeris = createBodyEphemeris();
      let asks = 0;
      ephemeris.setSource({
        answersInline: true,
        ask: (demands) => {
          for (const demand of demands) {
            asks++;
            ephemeris.refuse(
              demand,
              ephemerisGrid(demand.body, demand.parent, demand.ut),
              "Still integrating.",
              1000,
            );
          }
        },
      });
      const { body, parent } = named("Laythe");
      ephemeris.read(body, parent, UT);
      ephemeris.read(body, parent, UT);
      expect(asks).toBe(1);
      vi.advanceTimersByTime(1001);
      ephemeris.read(body, parent, UT);
      expect(asks).toBe(2);
    });

    it("is asked the same instants again, whichever of them is read first", () => {
      const ephemeris = createBodyEphemeris();
      const grids: number[][] = [];
      ephemeris.setSource({
        answersInline: true,
        ask: (demands) => {
          for (const demand of demands) {
            const uts = ephemerisGrid(demand.body, demand.parent, demand.ut);
            grids.push(uts);
            ephemeris.refuse(demand, uts, "Still integrating.", 1000);
          }
        },
      });
      const { body, parent } = named("Duna");
      ephemeris.read(body, parent, UT);
      const [first] = grids;
      /* A screen drawing the body reads it at many instants, the earliest first. */
      for (let retry = 0; retry < 5; retry++) {
        vi.advanceTimersByTime(1001);
        for (const ut of grids[grids.length - 1])
          ephemeris.read(body, parent, ut);
      }
      expect(grids).toHaveLength(6);
      for (const grid of grids) expect(grid).toEqual(first);
    });
  });

  it("asks a modelled body for the same instants while its fitted period moves", () => {
    const { body, parent } = named("Duna");
    /* The shortest period of Duna's system as two catalogues a second apart gave it on a cold load: 256 steps of 289.7548864194889 s and of 289.75472996991857 s. */
    const fitted = (step: number) => ({
      ...body,
      deterministic: false,
      systemPeriod: step * 256,
    });
    const before = ephemerisGrid(fitted(289.7548864194889), parent, 400);
    const after = ephemerisGrid(fitted(289.75472996991857), parent, 400);
    expect(before.length).toBeGreaterThan(60);
    expect(after).toEqual(before);
    expect(before[1] - before[0]).toBeLessThanOrEqual(289.75472996991857);
  });

  it("holds a body on a fixed orbit at its horizon without asking again and again", () => {
    const capped: CelestialFacts = {
      ...facts,
      bodies: facts.bodies.map((b) =>
        b.name === "Kerbin"
          ? {
              ...b,
              deterministic: true,
              horizon: { ...b.horizon, kind: 2, untilUt: UT + 10 },
            }
          : b,
      ),
    };
    const ephemeris = createBodyEphemeris();
    let asks = 0;
    ephemeris.setSource({
      answersInline: true,
      ask: (demands) => {
        for (const demand of demands) {
          asks++;
          const elements = elementsOf(demand.body, demand.parent);
          if (!elements) throw new Error("no elements");
          const uts = ephemerisGrid(demand.body, demand.parent, demand.ut);
          ephemeris.answer(
            demand,
            uts,
            uts.map((ut) => solve(elements, ut)),
          );
        }
      },
    });
    const kerbin = capped.bodies.find((b) => b.name === "Kerbin");
    for (let i = 0; i < 20; i++) {
      const poses = systemPosesFrom(capped, ephemeris, UT + 100 + i, null);
      const pose = poses.poseByIndex[kerbin?.index ?? -1];
      expect(pose.currency).toBe("held");
      expect(pose.atUt).toBe(UT + 10);
      expect(pose.position).not.toBeNull();
    }
    expect(asks).toBeLessThanOrEqual(facts.bodies.length);
  });

  it("keeps two catalogues on one page apart", () => {
    const ephemeris = createBodyEphemeris();
    standInFor(ephemeris);
    const mun = named("Mun");
    const body = { ...mun.body, deterministic: true };
    const parent = mun.parent;
    const wider = { ...body, semiMajorAxis: (body.semiMajorAxis ?? 0) * 2 };
    const near = ephemeris.read(body, parent, UT);
    const far = ephemeris.read(wider, parent, UT);
    const nearAgain = ephemeris.read(body, parent, UT);
    if (!near || !far || !nearAgain) throw new Error("unanswered");
    expect(Math.hypot(...far.position)).toBeGreaterThan(
      1.5 * Math.hypot(...near.position),
    );
    expect(nearAgain.position).toEqual(near.position);
  });
});

describe("poses and frames from the ephemeris", () => {
  it("place every stock body where the catalogue's own conic does, to within a kilometre", () => {
    const ephemeris = createBodyEphemeris();
    standInFor(ephemeris);
    const fromProvider = systemPosesFrom(facts, ephemeris, UT + 1234.5, null);
    const fromCatalogue = systemPosesAt(facts, UT + 1234.5, null);
    for (const body of facts.bodies) {
      const a = fromProvider.poseByIndex[body.index];
      const b = fromCatalogue.poseByIndex[body.index];
      expect(a.currency).toBe(b.currency);
      if (!a.position || !b.position) throw new Error(`${body.name} unplaced`);
      expect(
        Math.hypot(
          a.position[0] - b.position[0],
          a.position[1] - b.position[1],
          a.position[2] - b.position[2],
        ),
      ).toBeLessThan(1_000);
      if (b.trueAnomaly === null) expect(a.trueAnomaly).toBeNull();
      else expect(a.trueAnomaly).toBeCloseTo(b.trueAnomaly, 3);
    }
  });

  it("build the same frame instant as the catalogue's own", () => {
    const ephemeris = createBodyEphemeris();
    standInFor(ephemeris);
    const ut = UT + 99;
    const ofPoses = systemInstantOf(
      facts,
      systemPosesFrom(facts, ephemeris, ut, null),
    );
    const at = systemInstantAt(facts, ut);
    expect([...ofPoses.positionByIndex.keys()].sort()).toEqual(
      [...at.positionByIndex.keys()].sort(),
    );
    expect(ofPoses.muByIndex).toEqual(at.muByIndex);
    expect(ofPoses.withdrawnByIndex.size).toBe(0);
  });

  it("leave a held body out of the instant, naming the body whose horizon ran out", () => {
    const capped: CelestialFacts = {
      ...facts,
      bodies: facts.bodies.map((b) =>
        b.name === "Kerbin"
          ? {
              ...b,
              deterministic: true,
              horizon: { ...b.horizon, kind: 2, untilUt: UT },
            }
          : b,
      ),
    };
    const ephemeris = createBodyEphemeris();
    standInFor(ephemeris);
    const instant = systemInstantOf(
      capped,
      systemPosesFrom(capped, ephemeris, UT + 50, null),
    );
    const kerbin = named("Kerbin").body.index;
    const mun = named("Mun").body.index;
    expect(instant.positionByIndex.has(kerbin)).toBe(false);
    expect(instant.positionByIndex.has(mun)).toBe(false);
    expect(instant.withdrawnByIndex.get(mun)).toEqual({
      bodyIndex: kerbin,
      untilUt: UT,
    });
  });
});

describe("trueAnomalyOfStateDeg", () => {
  it("agrees with the anomaly solved from the elements, circular orbits included", () => {
    const orbits = [
      { sma: 7e5, ecc: 0, inc: 0, lan: 0, argPe: 0, m0: 0.3 },
      { sma: 7e5, ecc: 0, inc: 28, lan: 40, argPe: 90, m0: 2 },
      { sma: 1.2e7, ecc: 0.3, inc: 6, lan: 78, argPe: 15, m0: 1.1 },
      { sma: 9e6, ecc: 0.9, inc: 120, lan: 300, argPe: 270, m0: 5.9 },
    ];
    for (const o of orbits) {
      const elements = {
        sma: o.sma,
        ecc: o.ecc,
        inc: (o.inc * Math.PI) / 180,
        lan: (o.lan * Math.PI) / 180,
        argPe: (o.argPe * Math.PI) / 180,
        meanAnomalyAtEpoch: o.m0,
        epoch: 0,
        mu: 3.5316e12,
      };
      for (const ut of [0, 500, 3333]) {
        const fromState = trueAnomalyOfStateDeg(solve(elements, ut).position, {
          inc: o.inc,
          lan: o.lan,
          argPe: o.argPe,
        });
        const fromElements = deriveTrueAnomalyDeg({
          semiMajorAxis: o.sma,
          eccentricity: o.ecc,
          meanAnomalyAtEpoch: o.m0,
          epoch: 0,
          parentGravParameter: 3.5316e12,
          ut,
        });
        if (fromState === null || fromElements === null)
          throw new Error("no anomaly");
        const gap = Math.abs(((fromState - fromElements + 540) % 360) - 180);
        expect(gap).toBeLessThan(1e-6);
      }
    }
  });
});

describe("bodyOrbitCurveFrom", () => {
  const integrating = (name: string) => {
    const { body, parent } = named(name);
    return {
      parent,
      body: {
        ...body,
        deterministic: false,
        horizon: {
          ...body.horizon,
          kind: PropagationHorizonKind.Until,
          trajectoryKind: TrajectoryKind.Integrated,
          untilUt: UT + 20_000,
        },
      },
    };
  };

  it("waits for the provider before it draws an integrating body's arc", async () => {
    const ephemeris = createBodyEphemeris();
    const { answerAll } = heldSource(ephemeris);
    const { body, parent } = integrating("Mun");
    const waiting = bodyOrbitCurveFrom(body, parent, UT, ephemeris);
    expect(waiting?.shape).toBe("withheld");
    if (waiting?.shape === "withheld") {
      expect(waiting.declined.resolvesByWaiting).toBe(true);
    }
    await flush();
    answerAll();
    expect(bodyOrbitCurveFrom(body, parent, UT, ephemeris)?.shape).toBe("arc");
  });

  it("draws the arc where the provider places the body, to its horizon", () => {
    const ephemeris = createBodyEphemeris();
    standInFor(ephemeris);
    const { body, parent } = integrating("Mun");
    const curve = bodyOrbitCurveFrom(body, parent, UT, ephemeris);
    if (curve?.shape !== "arc") throw new Error("no arc");
    expect(curve.farEnd).toBe("horizon");
    expect(curve.toUt).toBe(UT + 20_000);
    const elements = elementsOf(body, parent);
    if (!elements) throw new Error("no elements");
    for (const p of curve.points) {
      const exact = solve(elements, p.ut).position;
      expect(
        Math.hypot(p.x - exact[0], p.y - exact[1], p.z - exact[2]),
      ).toBeLessThan(1_000);
    }
  });

  it("draws a body on a fixed orbit as its conic, asking nothing", () => {
    const ephemeris = createBodyEphemeris();
    const { asked } = heldSource(ephemeris);
    const mun = named("Mun");
    const body = {
      ...mun.body,
      deterministic: true,
      horizon: {
        ...mun.body.horizon,
        kind: PropagationHorizonKind.Unbounded,
        trajectoryKind: TrajectoryKind.Analytic,
      },
    };
    expect(bodyOrbitCurveFrom(body, mun.parent, UT, ephemeris)?.shape).toBe(
      "conic",
    );
    expect(asked).toHaveLength(0);
  });
});

describe("a provider that says where it holds a body from", () => {
  const moving = () => {
    const { body, parent } = named("Mun");
    return { body: { ...body, deterministic: false }, parent };
  };

  it("starts the grid at that instant, with nothing before it", () => {
    const { body, parent } = moving();
    const step =
      ephemerisGrid(body, parent, 100)[1] - ephemerisGrid(body, parent, 100)[0];
    const grid = ephemerisGrid(body, parent, 100, 40);
    expect(grid[0]).toBe(40);
    expect(grid[1]).toBe(step);
    expect(grid.every((ut, i) => i === 0 || ut > grid[i - 1])).toBe(true);
    expect(ephemerisGrid(body, parent, 100)[0]).toBeLessThan(0);
  });

  it("leaves a grid that starts after that instant as it was", () => {
    const { body, parent } = moving();
    expect(ephemerisGrid(body, parent, UT, 40)).toEqual(
      ephemerisGrid(body, parent, UT),
    );
  });

  it("asks again at once from that instant, and reads the body once answered", async () => {
    const ephemeris = createBodyEphemeris();
    const asked: BodyEphemerisDemand[] = [];
    ephemeris.setSource({ ask: (demands) => asked.push(...demands) });
    const { body, parent } = moving();
    expect(ephemeris.read(body, parent, 100)).toBeNull();
    await flush();
    expect(asked).toHaveLength(1);
    const first = asked[0];
    ephemeris.refuse(
      first,
      ephemerisGrid(body, parent, 100),
      "Nothing is held that early.",
      null,
      0,
    );

    expect(ephemeris.read(body, parent, 100)).toBeNull();
    await flush();
    expect(asked).toHaveLength(2);
    expect(asked[1].knownFromUt).toBe(0);
    const uts = ephemerisGrid(body, parent, 100, 0);
    expect(uts[0]).toBe(0);
    ephemeris.answer(
      asked[1],
      uts,
      uts.map(() => ({ position: [1, 2, 3], velocity: [0, 0, 0] })),
    );
    expect(ephemeris.read(body, parent, 100)).not.toBeNull();
    await flush();
    expect(asked).toHaveLength(2);
  });

  it("asks nothing for an instant before it", async () => {
    const ephemeris = createBodyEphemeris();
    const asked: BodyEphemerisDemand[] = [];
    ephemeris.setSource({ ask: (demands) => asked.push(...demands) });
    const { body, parent } = moving();
    ephemeris.read(body, parent, 100);
    await flush();
    ephemeris.refuse(
      asked[0],
      ephemerisGrid(body, parent, 100),
      "No.",
      null,
      500,
    );
    expect(ephemeris.read(body, parent, 100)).toBeNull();
    await flush();
    expect(asked).toHaveLength(1);
  });

  it("takes a refusal of a grid already starting there as a refusal", async () => {
    const ephemeris = createBodyEphemeris();
    const asked: BodyEphemerisDemand[] = [];
    ephemeris.setSource({ ask: (demands) => asked.push(...demands) });
    const { body, parent } = moving();
    ephemeris.read(body, parent, 100);
    await flush();
    ephemeris.refuse(
      asked[0],
      ephemerisGrid(body, parent, 100),
      "No.",
      null,
      0,
    );
    ephemeris.read(body, parent, 100);
    await flush();
    ephemeris.refuse(
      asked[1],
      ephemerisGrid(body, parent, 100, 0),
      "No.",
      null,
      0,
    );
    ephemeris.read(body, parent, 100);
    await flush();
    expect(asked).toHaveLength(2);
  });
});

describe("a hard refusal", () => {
  it("is asked again once the body's catalogue entry changes its horizon kind", async () => {
    const ephemeris = createBodyEphemeris();
    const asked: BodyEphemerisDemand[] = [];
    ephemeris.setSource({ ask: (demands) => asked.push(...demands) });
    const { body, parent } = named("Mun");
    const before = {
      ...body,
      deterministic: false,
      horizon: {
        kind: PropagationHorizonKind.Unbounded,
        trajectoryKind: TrajectoryKind.Integrated,
        untilUt: null,
      },
    };
    ephemeris.read(before, parent, UT);
    await flush();
    ephemeris.refuse(asked[0], ephemerisGrid(before, parent, UT), "No.", null);
    ephemeris.read(before, parent, UT);
    await flush();
    expect(asked).toHaveLength(1);

    const after = {
      ...before,
      horizon: { ...before.horizon, kind: PropagationHorizonKind.Unspecified },
    };
    ephemeris.read(after, parent, UT);
    await flush();
    expect(asked).toHaveLength(2);
  });
});

describe("the page's path source as the ephemeris's source", () => {
  let before: PathSource | undefined;
  beforeEach(() => {
    before = getPathSource();
  });
  afterEach(() => {
    setPathSource(before);
  });

  /** A path source that records each body ask and answers it as `reply` says. */
  function recording(reply: (ask: BodyAsk) => BodyAnswer) {
    const asks: BodyAsk[] = [];
    setPathSource({
      paths: () => Promise.resolve([]),
      bodies: (ask) => {
        asks.push(ask);
        return Promise.resolve(reply(ask));
      },
    });
    return asks;
  }

  const settle = async () => {
    await flush();
    await flush();
    await flush();
  };

  const placed = (ask: BodyAsk): BodyAnswer => ({
    kind: "states",
    states: ask.uts.map((ut) => ({ ut, pos: [1, 2, 3], vel: [0, 0, 0] })),
  });

  it("asks the analytic answer for a body on rails", async () => {
    const asks = recording(placed);
    const { body, parent } = named("Mun");
    BODY_EPHEMERIS.read({ ...body, deterministic: true }, parent, UT);
    await settle();
    expect(asks.map((a) => a.answer)).toEqual(["analytic"]);
  });

  it("asks the accurate answer for a body that is not on rails", async () => {
    const asks = recording(placed);
    const { body, parent } = named("Mun");
    const moving = { ...body, deterministic: false };
    BODY_EPHEMERIS.read(moving, parent, UT);
    await settle();
    expect(asks.map((a) => a.answer)).toEqual(["accurate"]);
    expect(BODY_EPHEMERIS.read(moving, parent, UT)?.position).toEqual([
      1, 2, 3,
    ]);
  });

  it("has no state for such a body while the provider is still working, and asks for no analytic answer in its place", async () => {
    const asks = recording(() => ({
      kind: "refused",
      refusal: "The provider is still working out where the bodies are.",
      stillWorking: true,
    }));
    const { body, parent } = named("Mun");
    const moving = { ...body, deterministic: false };
    expect(BODY_EPHEMERIS.read(moving, parent, UT)).toBeNull();
    await settle();
    expect(BODY_EPHEMERIS.read(moving, parent, UT)).toBeNull();
    expect(asks.map((a) => a.answer)).toEqual(["accurate"]);
  });
});

describe("a reader that needs more instants than the table holds", () => {
  /** An inline source that counts its asks, as the stand-in the test harness installs does. */
  function countingSource(ephemeris: BodyEphemeris) {
    const asks = { count: 0 };
    ephemeris.setSource({
      answersInline: true,
      ask: (demands) => {
        for (const demand of demands) {
          asks.count++;
          const elements = elementsOf(demand.body, demand.parent);
          if (!elements) throw new Error("no elements");
          const uts = ephemerisGrid(demand.body, demand.parent, demand.ut);
          ephemeris.answer(
            demand,
            uts,
            uts.map((ut) => solve(elements, ut)),
          );
        }
      },
    });
    return asks;
  }

  /** The spacing of the instants the table asks for a body. */
  const gridStepOf = (
    body: ReturnType<typeof named>["body"],
    parent: ReturnType<typeof named>["parent"],
  ) => {
    const [first, second] = ephemerisGrid(body, parent, UT);
    return second - first;
  };

  /** One render's reads: `steps` instants a whole grid step apart, as a rotating-frame arc reads a planet. */
  function readArc(
    ephemeris: BodyEphemeris,
    steps: number,
  ): { answered: number } {
    const { body, parent } = named("Ike");
    const step = gridStepOf(body, parent);
    let answered = 0;
    for (let i = 0; i < steps; i++)
      if (ephemeris.read(body, parent, UT + i * step) !== null) answered++;
    return { answered };
  }

  it("holds a whole arc that fits, and reads it again with no ask", () => {
    const ephemeris = createBodyEphemeris();
    const asks = countingSource(ephemeris);
    expect(readArc(ephemeris, 3000).answered).toBe(3000);
    asks.count = 0;
    const before = ephemeris.revision();
    expect(readArc(ephemeris, 3000).answered).toBe(3000);
    expect(asks.count).toBe(0);
    expect(ephemeris.revision()).toBe(before);
  });

  afterEach(() => {
    for (const budget of PerfBudget.getAll()) budget.reset();
  });

  it("answers the part that fits and settles, never asking again and again for the rest", () => {
    const ephemeris = createBodyEphemeris();
    const asks = countingSource(ephemeris);
    let revisions = 0;
    let asked = 0;
    let last = { answered: 0 };
    for (let render = 0; render < 20; render++) {
      const revision = ephemeris.revision();
      const count = asks.count;
      last = readArc(ephemeris, 9000);
      revisions += ephemeris.revision() - revision;
      asked += asks.count - count;
      if (render >= 2) {
        expect(asks.count - count).toBe(0);
        expect(ephemeris.revision()).toBe(revision);
      }
    }
    expect(last.answered).toBeGreaterThan(0);
    expect(last.answered).toBeLessThan(9000);
    expect(asked).toBeLessThan(400);
    expect(revisions).toBeLessThan(400);
  });

  it("makes room for a window it has not read lately, so a reader that moves on is answered", () => {
    vi.useFakeTimers({ toFake: ["performance"] });
    try {
      const ephemeris = createBodyEphemeris();
      countingSource(ephemeris);
      readArc(ephemeris, 9000);
      vi.advanceTimersByTime(10_000);
      const { body, parent } = named("Ike");
      const step = gridStepOf(body, parent);
      const later = UT + 20_000 * step;
      expect(ephemeris.read(body, parent, later)).not.toBeNull();
    } finally {
      vi.useRealTimers();
    }
  });
});
